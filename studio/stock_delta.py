"""Estimate stock volume delta using the provider's smaller OHLCV candles."""

# ruff: noqa: RUF001
from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import date, datetime

from crocodile.core.markets.calendar import ExchangeCalendar, calendar_for
from crocodile.core.markets.errors import MarketError
from crocodile.core.schema.records import OHLCV, Record
from crocodile.core.util.time import now_ns
from crocodile.equity.providers.base import ProviderError
from crocodile.equity.universal.base import daily_bar_ts_ns
from crocodile.equity.universal.yahoo_chart import INTRADAY_WINDOWS, SOURCE, parse_chart

if __package__:
    from .market import NS_PER_SECOND, ApiError, JsonObject, MarketData
    from .stocks import BAR_SECONDS, _delay, _fetch_chart, _selection, _stock_meta, _venue
else:
    from market import NS_PER_SECOND, ApiError, JsonObject, MarketData
    from stocks import BAR_SECONDS, _delay, _fetch_chart, _selection, _stock_meta, _venue

LOWER_INTERVALS = {"5m": "1m", "15m": "5m", "30m": "5m", "1h": "5m", "1d": "5m"}


@dataclass(slots=True)
class _Delta:
    delta: float = 0.0
    volume: float = 0.0
    samples: int = 0
    sampled_through: int = 0
    end: int = 0
    continuous: bool = True


def _session(day: date, calendar: ExchangeCalendar) -> tuple[int, int] | None:
    try:
        if calendar.is_session(day):
            return int(calendar.session_open_utc(day).timestamp()), int(
                calendar.session_close_utc(day).timestamp()
            )
    except MarketError:
        pass
    return None


def _provider_sessions(meta: JsonObject, calendar: ExchangeCalendar) -> dict[date, tuple[int, int]]:
    historical = meta.get("tradingPeriods")
    if isinstance(historical, dict):
        historical = historical.get("regular")
    groups = historical if isinstance(historical, list) else []
    current = meta.get("currentTradingPeriod")
    if isinstance(current, dict):
        groups = [*groups, [current.get("regular")]]
    sessions: dict[date, tuple[int, int]] = {}
    for group in groups:
        if not isinstance(group, list):
            continue
        for item in group:
            if not isinstance(item, dict):
                continue
            start, end = item.get("start"), item.get("end")
            if (
                type(start) is not int
                or type(end) is not int
                or not 0 < start < end <= 9_223_372_037
            ):
                continue
            day = datetime.fromtimestamp(start, calendar.tz).date()
            previous = sessions.get(day, (start, end))
            sessions[day] = (min(start, previous[0]), max(end, previous[1]))
    return sessions


def _estimate(
    records: tuple[Record, ...],
    interval: str,
    lower: str,
    calendar: ExchangeCalendar,
    meta: JsonObject,
    start: int,
    end: int,
    floor: int,
    as_of: int,
    require_continuity: bool = False,
) -> list[JsonObject]:
    sessions: dict[date, tuple[int, int] | None] = dict(_provider_sessions(meta, calendar))
    estimates: dict[int, _Delta] = {}
    previous_close: float | None = None
    direction = 0
    for row in records:
        if not isinstance(row, OHLCV) or row.source_ts is None:
            continue
        if row.volume < 0 or not all(map(math.isfinite, (row.open, row.close, row.volume))):
            continue
        stamp = row.source_ts // NS_PER_SECOND
        day = datetime.fromtimestamp(stamp, calendar.tz).date()
        if day not in sessions:
            sessions[day] = _session(day, calendar)
        session = sessions[day]
        if session is None or not session[0] <= stamp < session[1]:
            continue
        offset = stamp - session[0]
        # A trailing last-trade snapshot from Yahoo is not an aligned lower candle.
        if offset % BAR_SECONDS[lower]:
            continue
        if (
            row.volume == 0
            and stamp == meta.get("regularMarketTime")
            and row.open == row.high == row.low == row.close
        ):
            continue
        movement = row.close - row.open
        if movement == 0 and previous_close is not None:
            movement = row.close - previous_close
        if movement != 0:
            direction = 1 if movement > 0 else -1
        previous_close = row.close
        beginning = session[0] + (offset // BAR_SECONDS[interval]) * BAR_SECONDS[interval]
        time = daily_bar_ts_ns(day) // NS_PER_SECOND if interval == "1d" else beginning
        # The first period at the provider's retention boundary can be truncated.
        if not start <= time <= end or beginning < floor:
            continue
        period_end = min(beginning + BAR_SECONDS[interval], session[1])
        estimate = estimates.get(time)
        if estimate is None:
            estimate = estimates[time] = _Delta(sampled_through=beginning, end=period_end)
        if stamp != estimate.sampled_through:
            estimate.continuous = False
        estimate.sampled_through = min(stamp + BAR_SECONDS[lower], period_end)
        estimate.delta += direction * row.volume
        estimate.volume += row.volume
        estimate.samples += int(row.volume > 0)
    return [
        {
            "time": time,
            "delta": value.delta,
            "volume": value.volume,
            "samples": value.samples,
            "lowerInterval": lower,
            "sampledThrough": value.sampled_through,
        }
        for time, value in sorted(estimates.items())
        if value.samples
        and (
            not require_continuity
            or (value.continuous and (as_of < value.end or value.sampled_through == value.end))
        )
    ]


async def stock_volume_delta(
    market: MarketData, symbol: str, interval: str, start: int, end: int, *, tail: bool = False
) -> JsonObject:
    canonical, listing, known = _selection(symbol)
    lower = LOWER_INTERVALS.get(interval)
    if tail and lower is not None:
        lower = "1m"
    response = {
        "symbol": canonical,
        "source": SOURCE,
        "method": "estimated",
        "interval": interval,
        "lowerInterval": lower,
        "lowerIntervals": [],
    }
    if lower is None:
        return {**response, "bars": [], "reason": "unsupported_interval"}
    if listing is None or not listing.calendar_mic:
        return {**response, "bars": [], "reason": "no_coverage"}

    requested = now_ns() // NS_PER_SECOND
    retention = int(INTRADAY_WINDOWS[lower].total_seconds())
    floor = requested - retention + 60
    width = BAR_SECONDS[interval]
    range_start = max(start, end if interval == "1d" else end - width) if tail else start
    last = min(requested, end + width - 1)
    if last < max(range_start, floor):
        return {**response, "bars": [], "reason": "no_coverage"}
    first = max(
        floor, range_start - (width if not tail or interval == "1d" else BAR_SECONDS[lower])
    )

    async def load() -> JsonObject:
        result = await _fetch_chart(market.stock_chart, listing.yahoo_symbol, lower, first, last)
        if result is None:
            return {**response, "bars": [], "reason": "no_coverage"}
        meta, kind = _stock_meta(
            result, listing.yahoo_symbol, listing, known.info.kind if known else None
        )
        if kind not in {"equity", "etf"}:
            return {**response, "bars": [], "reason": "no_coverage"}
        delay = _delay(_venue(meta, listing, canonical)) or 0
        try:
            observed = now_ns() // NS_PER_SECOND
            as_of = observed - delay
            captured = as_of
            quote_time = meta.get("regularMarketTime")
            if tail and type(quote_time) is int and 0 < quote_time <= observed + 60:
                captured = min(captured, quote_time)
            chart = parse_chart(
                {"chart": {"result": [result]}},
                listing,
                interval=lower,
                captured_at_ns=captured * NS_PER_SECOND,
                window=(first * NS_PER_SECOND, last * NS_PER_SECOND),
            )
            calendar = calendar_for(listing.calendar_mic)
            bars = _estimate(
                chart.records,
                interval,
                lower,
                calendar,
                meta,
                range_start,
                end,
                floor,
                as_of,
                require_continuity=tail,
            )
        except (MarketError, ProviderError, ValueError, OverflowError, OSError) as exc:
            raise ApiError(502, "invalid_upstream", "Alt zaman dilimi verisi okunamadı.") from exc
        return {
            **response,
            "bars": bars,
            "lowerIntervals": [lower] if bars else [],
            "reason": None if bars else "no_coverage",
        }

    key = ("stock-volume-delta", canonical, interval, range_start, end, tail)
    return await market.cache.get(key, 8 if tail else 120, load)
