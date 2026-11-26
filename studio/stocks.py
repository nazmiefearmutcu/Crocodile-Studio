"""Exchange listings and selected asset boards backed by Crocodile's providers."""

# ruff: noqa: RUF001
from __future__ import annotations

import asyncio
import math
import re
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from crocodile.core.markets.calendar import calendar_for
from crocodile.core.markets.currency import parse_quote_unit
from crocodile.core.markets.errors import CalendarRangeError, MarketError, UnknownCurrencyError
from crocodile.core.markets.grammar import AmbiguousSourceSymbol, UnknownSourceSymbol
from crocodile.core.schema.records import OHLCV, Record
from crocodile.core.util.time import now_ns
from crocodile.equity.providers.base import ProviderError, TransientProviderError
from crocodile.equity.universal.base import SourceUnservableError, daily_bar_ts_ns, session_date_of
from crocodile.equity.universal.live.base import to_float
from crocodile.equity.universal.live.chains import PublishedChains
from crocodile.equity.universal.yahoo_chart import (
    FULL_HISTORY,
    INTRADAY_WINDOWS,
    SOURCE,
    ChartListing,
    ChartPayloadError,
    ChartRequestError,
    YahooChartClient,
    load_exchange_names,
    parse_chart,
    resolve_listing,
)

if __package__:
    from .identity import yahoo_chart_feed
    from .market import (
        NS_PER_SECOND,
        PAGE_SIZE,
        WARMUP,
        ApiError,
        JsonObject,
        MarketData,
        Symbol,
        _bars_response,
        _indicators,
    )
else:
    from identity import yahoo_chart_feed
    from market import (
        NS_PER_SECOND,
        PAGE_SIZE,
        WARMUP,
        ApiError,
        JsonObject,
        MarketData,
        Symbol,
        _bars_response,
        _indicators,
    )

DAY_SECONDS = 86_400
BAR_SECONDS = {"1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "1d": DAY_SECONDS}
TICKER = re.compile(r"[A-Z0-9][A-Z0-9.-]{0,19}")
LISTING = re.compile(r"[A-Z0-9][A-Z0-9.-]{0,19}(?:@[A-Z0-9]{4})?")
TYPES = {
    "EQUITY": "equity",
    "ETF": "etf",
    "INDEX": "index",
    "CURRENCY": "forex",
    "FUTURE": "future",
}
RAW_PREFIX = f"{SOURCE}:"
LISTED_KINDS = {"equity", "etf"}
# Nominal venue delay published by Yahoo Finance Help (SLN2310). The chart
# response generally does not state a delay. Leave other venues unknown here.
VENUE_DELAYS = {"XIST": 900, "XLON": 1200, "XJPX": 1200, "XETR": 900}
VENUE_LABELS = {"XIST": "BIST", "XNAS": "NASDAQ", "XNYS": "NYSE", "XLON": "LSE", "XJPX": "TSE"}


@dataclass(frozen=True, slots=True)
class Instrument:
    info: Symbol
    name: str | None = None

    @property
    def id(self) -> str:
        return self.info.id

    def wire(self) -> JsonObject:
        return {**self.info.wire(), **({"name": self.name} if self.name else {})}


def _seed(
    id_: str, label: str, exchange: str, kind: str, currency: str | None, name: str
) -> Instrument:
    return Instrument(Symbol(id_, label, exchange, kind, currency), name)


STOCKS = (
    _seed("THYAO@XIST", "THYAO", "BIST", "equity", "TRY", "Türk Hava Yolları"),
    _seed("AAPL", "AAPL", "NASDAQ", "equity", "USD", "Apple"),
    _seed("ASELS@XIST", "ASELS", "BIST", "equity", "TRY", "Aselsan"),
    _seed("NVDA", "NVDA", "NASDAQ", "equity", "USD", "NVIDIA"),
    _seed("TUPRS@XIST", "TUPRS", "BIST", "equity", "TRY", "Tüpraş"),
    _seed("MSFT", "MSFT", "NASDAQ", "equity", "USD", "Microsoft"),
    _seed("GARAN@XIST", "GARAN", "BIST", "equity", "TRY", "Garanti BBVA"),
    _seed("AKBNK@XIST", "AKBNK", "BIST", "equity", "TRY", "Akbank"),
    _seed("TSLA", "TSLA", "NASDAQ", "equity", "USD", "Tesla"),
    _seed("AMZN", "AMZN", "NASDAQ", "equity", "USD", "Amazon"),
    _seed("GOOGL", "GOOGL", "NASDAQ", "equity", "USD", "Alphabet"),
    _seed("BRK.B", "BRK.B", "NYSE", "equity", "USD", "Berkshire Hathaway"),
    _seed("VOD@XLON", "VOD", "LSE", "equity", "GBP", "Vodafone"),
    _seed("7203@XJPX", "7203", "TSE", "equity", "JPY", "Toyota"),
    _seed("SAP@XETR", "SAP", "Xetra", "equity", "EUR", "SAP"),
)
BOARDS = {
    "stock": STOCKS,
    "etf": (
        _seed("SPY", "SPY", "NYSE Arca", "etf", "USD", "SPDR S&P 500 ETF"),
        _seed("QQQ", "QQQ", "NASDAQ", "etf", "USD", "Invesco QQQ"),
    ),
    "index": (
        _seed(f"{RAW_PREFIX}XU100.IS", "XU100", "BIST", "index", "TRY", "BIST 100"),
        _seed(f"{RAW_PREFIX}^GSPC", "SPX", "S&P", "index", "USD", "S&P 500"),
        _seed(f"{RAW_PREFIX}^NDX", "NDX", "NASDAQ", "index", "USD", "Nasdaq 100"),
        _seed(f"{RAW_PREFIX}^DJI", "DJI", "S&P DJI", "index", "USD", "Dow Jones Industrial"),
    ),
    "forex": (
        _seed(f"{RAW_PREFIX}EURUSD=X", "EUR/USD", "FX", "forex", "USD", "Euro / US Dollar"),
        _seed(f"{RAW_PREFIX}USDTRY=X", "USD/TRY", "FX", "forex", "TRY", "US Dollar / Turkish Lira"),
    ),
    "futures": (
        _seed(f"{RAW_PREFIX}ES=F", "ES", "CME", "future", "USD", "E-mini S&P 500"),
        _seed(f"{RAW_PREFIX}CL=F", "CL", "NYMEX", "future", "USD", "WTI Crude Oil"),
        _seed(f"{RAW_PREFIX}GC=F", "GC", "COMEX", "future", "USD", "Gold"),
        _seed(f"{RAW_PREFIX}SI=F", "SI", "COMEX", "future", "USD", "Silver"),
    ),
    "bonds": (
        _seed(f"{RAW_PREFIX}^IRX", "US 13W", "US Treasury", "bond", None, "13-week yield"),
        _seed(f"{RAW_PREFIX}^FVX", "US 5Y", "US Treasury", "bond", None, "5-year yield"),
        _seed(f"{RAW_PREFIX}^TNX", "US 10Y", "US Treasury", "bond", None, "10-year yield"),
        _seed(f"{RAW_PREFIX}^TYX", "US 30Y", "US Treasury", "bond", None, "30-year yield"),
    ),
}
KNOWN = {instrument.id: instrument for instrument in STOCKS}
KNOWN.update((instrument.id, instrument) for board in BOARDS.values() for instrument in board)


def _known(symbol: str) -> Instrument | None:
    raw = symbol.removeprefix(RAW_PREFIX)
    return KNOWN.get(raw) or KNOWN.get(f"{RAW_PREFIX}{raw}")


def _listing(symbol: str) -> ChartListing | None:
    if symbol.startswith(RAW_PREFIX):
        valid = TICKER.fullmatch(symbol.removeprefix(RAW_PREFIX))
    else:
        valid = LISTING.fullmatch(symbol)
    if valid:
        try:
            listing = resolve_listing(symbol)
            # A provider segment alias is only discoverable when the corresponding
            # canonical ID can reopen the same listing without a listing master.
            if symbol.startswith(RAW_PREFIX):
                if resolve_listing(listing.symbol).yahoo_symbol != listing.yahoo_symbol:
                    return None
            return listing
        except (MarketError, AmbiguousSourceSymbol, UnknownSourceSymbol):
            pass
    return None


def _selection(symbol: str) -> tuple[str, ChartListing | None, Instrument | None]:
    known = _known(symbol)
    if known is not None and known.id.startswith(RAW_PREFIX):
        return known.id, None, known
    if (listing := _listing(symbol)) is not None:
        return listing.symbol, listing, known or KNOWN.get(listing.symbol)
    raise ApiError(400, "unsupported_symbol", "Desteklenen bir piyasa sembolü seçin.")


def _result(payload: Mapping[str, Any] | None) -> JsonObject | None:
    if payload is None:
        return None
    chart = payload.get("chart")
    if not isinstance(chart, dict) or "result" not in chart:
        raise ChartPayloadError("missing chart result")
    results = chart["result"]
    if not results:
        error = chart.get("error")
        if error is None or (isinstance(error, dict) and error.get("code") == "Not Found"):
            return None
    if not isinstance(results, list) or not results or not isinstance(results[0], dict):
        raise ChartPayloadError("invalid chart result")
    return results[0]


def _string(value: object) -> str | None:
    return value if isinstance(value, str) and value else None


def _venue(meta: Mapping[str, Any], listing: ChartListing | None, symbol: str) -> str | None:
    exchange = _string(meta.get("exchangeName"))
    if listing is not None:
        if len(listing.mics) == 1:
            return listing.calendar_mic
        matches = listing.mics & load_exchange_names().get(exchange or "", frozenset())
        if len(matches) == 1:
            return next(iter(matches))
        if exchange == "NYQ":
            return "XNYS"
        if exchange == "PCX":
            return "ARCX"
    if symbol == f"{RAW_PREFIX}XU100.IS" and exchange in {None, "IST"}:
        return "XIST"
    return exchange


def _delay(venue: str | None) -> int | None:
    return VENUE_DELAYS.get(venue or "")


def _closed_session(
    meta: Mapping[str, Any], listing: ChartListing, observed: int, delay: int | None
) -> date:
    local_day = datetime.fromtimestamp(observed, listing.tz).date()
    periods = meta.get("currentTradingPeriod")
    regular = periods.get("regular") if isinstance(periods, dict) else None
    end = regular.get("end") if isinstance(regular, dict) else None
    if isinstance(end, int) and not isinstance(end, bool):
        if datetime.fromtimestamp(end, listing.tz).date() == local_day:
            return local_day if end + (delay or 0) <= observed else local_day - timedelta(days=1)
    if listing.calendar_mic:
        try:
            calendar = calendar_for(listing.calendar_mic)
            completed = calendar.latest_completed_session(
                datetime.fromtimestamp(observed, UTC), timedelta(seconds=delay or 0)
            )
            if completed is not None:
                return completed
        except CalendarRangeError:
            pass
    return local_day - timedelta(days=1)


def _chart_window(
    interval: str, limit: int, before: int | None, requested: int, kind: str | None
) -> tuple[int, int] | None:
    span = INTRADAY_WINDOWS.get(interval, FULL_HISTORY)
    floor = requested - int(span.total_seconds()) + 60
    latest = min(requested, before - 1) if before is not None else requested
    if latest < floor:
        return None
    # Account for overnight, weekend and holiday gaps when selecting warm-up bars.
    session_seconds = 72_000 if kind in {"forex", "future"} else 14_400
    if interval == "1d":
        days = math.ceil((limit + WARMUP) * 1.8) + 7
    else:
        days = max(7, math.ceil((limit + WARMUP) * BAR_SECONDS[interval] / session_seconds * 2) + 3)
    return max(floor, latest - days * DAY_SECONDS), latest


async def _fetch_chart(
    client: YahooChartClient, raw: str, interval: str, start: int, end: int
) -> JsonObject | None:
    padding = DAY_SECONDS if interval == "1d" else 0
    try:
        _, payload = await client.fetch_chart(
            raw, interval=interval, period1=start - padding, period2=end + 1 + padding
        )
        return _result(payload)
    except ChartRequestError as exc:
        if "data doesn't exist for startdate" in str(exc).casefold():
            return None
        raise ApiError(502, "invalid_upstream", "Yahoo Chart geçmiş isteğini işleyemedi.") from exc
    except TransientProviderError as exc:
        if "rate-limited (429)" in str(exc):
            raise ApiError(
                429, "rate_limit", "Yahoo Chart istek sınırına ulaşıldı.", retry_after=5
            ) from exc
        raise ApiError(
            502, "upstream_unavailable", "Yahoo Chart geçici olarak kullanılamıyor."
        ) from exc
    except SourceUnservableError as exc:
        raise ApiError(
            502, "upstream_unavailable", "Yahoo Chart verisine şu anda erişilemiyor."
        ) from exc
    except ProviderError as exc:
        raise ApiError(502, "invalid_upstream", "Yahoo Chart beklenmeyen veri döndürdü.") from exc


def _raw_listing(symbol: str, raw: str, meta: Mapping[str, Any]) -> ChartListing:
    zone = _string(meta.get("exchangeTimezoneName"))
    if zone is None:
        raise ChartPayloadError("missing timezone")
    # The provider parser verifies known exchange codes against the supplied MICs.
    # Yahoo-native pairs, indices and contracts have no listing MIC of their own.
    mics = load_exchange_names().get(_string(meta.get("exchangeName")) or "", frozenset())
    mic = next(iter(mics)) if len(mics) == 1 else ""
    return ChartListing(symbol, raw, mics, raw, ZoneInfo(zone), mic)


def _wire_bars(records: tuple[Record, ...], limit: int) -> list[JsonObject]:
    bars = []
    for record in records:
        if not isinstance(record, OHLCV) or record.source_ts is None:
            continue
        values = (record.open, record.high, record.low, record.close, record.volume)
        if not all(map(math.isfinite, values)):
            continue
        scale = 10 ** (record.price_scale or 0)
        # The engine rebases daily bars to the exchange-local session date at UTC
        # midnight; that chart key was not a provider timestamp.
        source_stamp = {"sourceTimeNs": str(record.source_ts)} if record.interval != "1d" else {}
        bars.append(
            {
                "time": record.source_ts // NS_PER_SECOND,
                **source_stamp,
                "open": record.open / scale,
                "high": record.high / scale,
                "low": record.low / scale,
                "close": record.close / scale,
                "volume": record.volume,
                "closed": True,
                "buyVolume": None,
                "sellVolume": None,
                "trades": None,
            }
        )
    return _indicators(bars, limit)


def _response(
    instrument: Instrument,
    interval: str,
    observed: int | None,
    bars: list[JsonObject],
    venue: str | None,
    intervals: tuple[str, ...],
) -> JsonObject:
    return {
        **_bars_response(instrument.info, SOURCE, "stock", interval, observed, bars),
        "exchange": instrument.info.exchange,
        "name": instrument.name,
        "venue": venue,
        "delaySeconds": _delay(venue),
        "supportedIntervals": list(intervals),
        "unit": "%" if instrument.info.kind == "bond" else None,
    }


def _stock_meta(
    result: JsonObject, raw: str, listing: ChartListing | None, kind: str | None
) -> tuple[JsonObject, str | None]:
    meta = result.get("meta")
    if not isinstance(meta, dict) or meta.get("symbol") != raw:
        raise ApiError(502, "invalid_upstream", "Yahoo Chart farklı veya eksik sembol döndürdü.")
    actual = TYPES.get(_string(meta.get("instrumentType")) or "")
    if kind == "bond" and actual == "index":
        actual = "bond"
    if (listing is not None and actual not in LISTED_KINDS) or (listing is None and actual != kind):
        actual = None
    return meta, actual


def _regular_bounds(meta: JsonObject) -> tuple[int, int] | None:
    periods = meta.get("currentTradingPeriod")
    regular = periods.get("regular") if isinstance(periods, dict) else None
    if not isinstance(regular, dict):
        return None
    start, end = regular.get("start"), regular.get("end")
    if type(start) is int and type(end) is int and 0 < start < end:
        return start, end
    return None


def _open_stock_bar(
    result: JsonObject,
    listing: ChartListing,
    interval: str,
    observed: int,
    delay: int | None,
    price_scale: int,
) -> JsonObject | None:
    """Extract the current native row using the exchange session's bucket boundaries."""
    meta = result["meta"]
    bounds = _regular_bounds(meta)
    stamp = meta.get("regularMarketTime")
    if bounds is None or type(stamp) is not int:
        return None
    session_start, session_end = bounds
    if not session_start <= stamp < session_end or stamp > observed + 60:
        return None
    if interval == "1d":
        start, end = session_start, session_end
        time = daily_bar_ts_ns(session_date_of(start, listing.tz)) // NS_PER_SECOND
    else:
        duration = BAR_SECONDS[interval]
        start = session_start + (stamp - session_start) // duration * duration
        end = min(start + duration, session_end)
        time = start
    if observed - (delay or 0) >= end:
        return None

    timestamps = result.get("timestamp") or []
    columns = result["indicators"]["quote"][0]
    scale = 10**price_scale
    for index in reversed(range(len(timestamps))):
        timestamp = timestamps[index]
        # Some daily feeds (e.g. Yahoo FX) stamp the session aggregate at the last quote time.
        if timestamp != start and not (interval == "1d" and timestamp == stamp):
            continue
        values = [columns[key][index] for key in ("open", "high", "low", "close", "volume")]
        if not all(type(value) in (int, float) and math.isfinite(value) for value in values):
            continue
        opened, high, low, close, volume = values
        if volume < 0 or low > min(opened, close) or high < max(opened, close):
            continue
        # Yahoo appends a flat, zero-volume last-trade snapshot at regularMarketTime.
        if timestamp == stamp and volume == 0 and opened == high == low == close:
            continue
        return {
            "time": time,
            "startTime": start,
            "endTime": end,
            "sampledAt": stamp,
            "sourceTimeNs": str(timestamp * NS_PER_SECOND),
            # The active session has no later split applied to its prices yet.
            "feed": yahoo_chart_feed(),
            "open": opened / scale,
            "high": high / scale,
            "low": low / scale,
            "close": close / scale,
            "volume": volume,
            "closed": False,
            "buyVolume": None,
            "sellVolume": None,
            "trades": None,
        }
    return None


async def _load_bars(
    client: YahooChartClient,
    symbol: str,
    listing: ChartListing | None,
    known: Instrument | None,
    interval: str,
    limit: int,
    before: int | None,
    *,
    include_open: bool = False,
) -> JsonObject:
    raw = listing.yahoo_symbol if listing is not None else symbol.removeprefix(RAW_PREFIX)
    kind = known.info.kind if known is not None else None
    intervals = ("1d",) if kind == "bond" else tuple(BAR_SECONDS)
    if interval not in intervals:
        raise ApiError(
            400, "invalid_interval", "Bu piyasa sembolü için desteklenen bir zaman aralığı seçin."
        )
    venue = _venue({}, listing, symbol)
    fallback = known or Instrument(
        Symbol(
            symbol,
            listing.local if listing else raw,
            VENUE_LABELS.get(venue or "", ""),
            "equity",
            None,
        )
    )
    requested = now_ns() // NS_PER_SECOND
    window = _chart_window(interval, limit, before, requested, kind)
    if window is None:
        return _response(fallback, interval, None, [], venue, intervals)

    result = await _fetch_chart(client, raw, interval, *window)
    observed_ns = now_ns()
    observed = observed_ns // NS_PER_SECOND
    if result is None:
        return _response(fallback, interval, observed, [], venue, intervals)

    meta, actual_kind = _stock_meta(result, raw, listing, kind)
    if actual_kind is None:
        return _response(fallback, interval, observed, [], venue, intervals)

    venue = _venue(meta, listing, symbol)
    delay = _delay(venue)
    try:
        chart_listing = listing or _raw_listing(symbol, raw, meta)
        closed_day = (
            _closed_session(meta, chart_listing, observed, delay) if interval == "1d" else None
        )
        # Yahoo answers a request for 60m using either equivalent metadata spelling.
        if interval == "1h" and meta.get("dataGranularity") == "1h":
            result = {**result, "meta": {**meta, "dataGranularity": "60m"}}
        parsed = parse_chart(
            {"chart": {"result": [result]}},
            chart_listing,
            interval=interval,
            captured_at_ns=observed_ns - (delay or 0) * NS_PER_SECOND,
            through_session=closed_day,
            window=(window[0] * NS_PER_SECOND, window[1] * NS_PER_SECOND),
        )
        open_bar = (
            _open_stock_bar(
                result, chart_listing, interval, observed, delay, parsed.quote_unit.price_scale
            )
            if include_open and before is None
            else None
        )
    except (
        ProviderError,
        MarketError,
        ZoneInfoNotFoundError,
        ValueError,
        OverflowError,
        OSError,
        TypeError,
        AttributeError,
    ) as exc:
        raise ApiError(
            502, "invalid_upstream", "Yahoo Chart beklenmeyen mum verisi döndürdü."
        ) from exc
    exchange = fallback.info.exchange or (
        VENUE_LABELS.get(venue or "") or _string(meta.get("fullExchangeName")) or venue or ""
    )
    name = fallback.name or _string(meta.get("shortName")) or _string(meta.get("longName"))
    currency = None if actual_kind == "bond" else parsed.quote_unit.currency
    instrument = Instrument(
        Symbol(symbol, fallback.info.label, exchange, actual_kind, currency), name
    )
    bars = _wire_bars(parsed.records, limit)
    response = _response(instrument, interval, observed, bars, venue, intervals)
    if interval == "1d":
        response["feed"] = yahoo_chart_feed(
            "split_adjusted" if actual_kind in LISTED_KINDS else "unknown"
        )
    else:
        response["feed"] = yahoo_chart_feed()
    if open_bar is not None and (not bars or bars[-1]["time"] < open_bar["time"]):
        response["openBar"] = open_bar
    return response


async def stock_bars(
    market: MarketData,
    symbol: str,
    interval: str,
    limit: int,
    before: int | None,
    *,
    include_open: bool = False,
) -> JsonObject:
    if interval not in BAR_SECONDS:
        raise ApiError(
            400, "invalid_interval", "Hisseler için desteklenen bir zaman aralığı seçin."
        )
    if not 1 <= limit <= PAGE_SIZE:
        raise ApiError(400, "invalid_limit", "Geçerli bir mum sayısı seçin.")
    selection = _selection(symbol)
    include_open = include_open and before is None

    async def load() -> JsonObject:
        return await _load_bars(
            market.stock_chart, *selection, interval, limit, before, include_open=include_open
        )

    ttl = 300 if before is not None else (45 if interval != "1d" else 180)
    if before is None and limit <= 10:
        if include_open:
            ttl = 8
        elif interval == "1m":
            ttl = 12
    return await market.cache.get(
        ("stock-bars", selection[0], interval, limit, before, include_open), ttl, load
    )


async def stock_quote(market: MarketData, symbol: str) -> JsonObject:
    """Last regular-market observation, independent of the selected chart interval."""
    canonical, listing, known = _selection(symbol)
    raw = listing.yahoo_symbol if listing is not None else canonical.removeprefix(RAW_PREFIX)

    async def load() -> JsonObject:
        requested = now_ns() // NS_PER_SECOND
        # A small fixed window is valid for daily-only assets and includes recent non-trading days.
        result = await _fetch_chart(
            market.stock_chart, raw, "1d", requested - 7 * DAY_SECONDS, requested
        )
        if result is None:
            raise ApiError(404, "quote_unavailable", "Bu sembol için son fiyat alınamadı.")
        observed = now_ns() // NS_PER_SECOND
        meta, actual = _stock_meta(result, raw, listing, known.info.kind if known else None)
        value = to_float(meta.get("regularMarketPrice"))
        stamp = meta.get("regularMarketTime")
        if (
            actual is None
            or value is None
            or not isinstance(stamp, int)
            or isinstance(stamp, bool)
            or not 0 < stamp <= observed + 60
            or (actual not in {"bond", "future"} and value <= 0)
        ):
            raise ApiError(404, "quote_unavailable", "Bu sembol için son fiyat alınamadı.")

        exchange = _string(meta.get("exchangeName"))
        mics = load_exchange_names().get(exchange or "") if listing else None
        if listing is not None and mics and listing.mics.isdisjoint(mics):
            raise ApiError(502, "invalid_upstream", "Yahoo Chart farklı bir piyasa döndürdü.")

        currency = None
        if actual != "bond":
            try:
                unit = parse_quote_unit(_string(meta.get("currency")) or "")
                currency = unit.currency
                value /= 10**unit.price_scale
            except UnknownCurrencyError as exc:
                raise ApiError(
                    502, "invalid_upstream", "Yahoo Chart fiyat birimini bildirmedi."
                ) from exc

        bounds = _regular_bounds(meta)
        venue = _venue(meta, listing, canonical)
        quote = {
            "symbol": canonical,
            "source": SOURCE,
            "feed": yahoo_chart_feed(),
            "price": value,
            "time": stamp,
            "sourceTimeNs": str(stamp * NS_PER_SECOND),
            "observedAt": observed,
            "delaySeconds": _delay(venue),
            "currency": currency,
            "change": to_float(meta.get("regularMarketChangePercent"))
            if actual != "bond"
            else None,
        }
        if bounds is not None:
            quote.update(sessionStart=bounds[0], sessionEnd=bounds[1])
        return quote

    return await market.cache.get(("stock-quote", canonical), 2, load)


def _matches(instrument: Instrument, query: str) -> bool:
    names = (instrument.id, instrument.info.label, instrument.info.exchange, instrument.name or "")
    return any(query in value.casefold() for value in names)


async def stock_symbols(market: MarketData, query: str) -> JsonObject:
    query = query.strip().casefold()
    if not query:
        return {"symbols": [instrument.wire() for instrument in KNOWN.values()]}
    matched = {
        instrument.id: instrument.wire()
        for instrument in KNOWN.values()
        if _matches(instrument, query)
    }
    symbol = query.upper().removeprefix(RAW_PREFIX.upper())
    if not LISTING.fullmatch(symbol) or _known(symbol) is not None:
        return {"symbols": list(matched.values())}

    async def discover() -> JsonObject:
        candidates = [symbol]
        if "@" not in symbol:
            if "." in symbol:
                candidates.insert(0, f"{RAW_PREFIX}{symbol}")
            candidates.append(f"{symbol}@XIST")
        selections = {}
        for candidate in candidates:
            if (listing := _listing(candidate)) is not None and listing.symbol not in matched:
                selections[listing.symbol] = listing
        if selections:
            client = YahooChartClient()
            try:
                results = await asyncio.gather(
                    *(
                        _load_bars(client, listing.symbol, listing, None, "1d", 1, None)
                        for listing in selections.values()
                    ),
                    return_exceptions=True,
                )
            finally:
                await client.close()
            for result in results:
                if isinstance(result, BaseException) and not isinstance(result, ApiError):
                    raise result
                if isinstance(result, dict) and result["bars"]:
                    matched[result["symbol"]] = {
                        "id": result["symbol"],
                        "label": result["label"],
                        "exchange": result["exchange"],
                        "kind": result["kind"],
                        "currency": result["currency"],
                        "name": result["name"],
                    }
            if not matched and results and all(isinstance(result, ApiError) for result in results):
                raise results[0]
        return {"symbols": list(matched.values())}

    return await market.cache.get(("stock-symbols", query), 600, discover)


async def _daily_board(asset: str) -> JsonObject:
    client = YahooChartClient()
    try:
        results = await asyncio.gather(
            *(
                _load_bars(client, *_selection(instrument.id), "1d", 2, None)
                for instrument in BOARDS[asset]
            ),
            return_exceptions=True,
        )
    finally:
        await client.close()
    rows = []
    samples = []
    errors = []
    for result in results:
        if isinstance(result, ApiError):
            errors.append(result)
            continue
        if isinstance(result, BaseException):
            raise result
        samples.append(result["observedAt"])
        bars = result["bars"]
        if not bars:
            continue
        last = bars[-1]
        before = bars[-2]["close"] if len(bars) == 2 else None
        is_yield = result["kind"] == "bond"
        change = None
        if before is not None:
            change = (
                last["close"] - before
                if is_yield
                else ((last["close"] - before) * 100 / abs(before) if before else None)
            )
        rows.append(
            {
                "id": result["symbol"],
                "label": result["label"],
                "name": result["name"],
                "exchange": result["exchange"],
                "currency": result["currency"],
                "kind": result["kind"],
                "price": last["close"],
                "change": change,
                "changeUnit": "pp" if is_yield else "%",
                "unit": result["unit"],
                "asOf": last["time"],
                "delaySeconds": result["delaySeconds"],
                "source": SOURCE,
                "chartSymbol": result["symbol"],
            }
        )
    if not rows and errors:
        raise errors[0]
    return {
        "rows": rows,
        "observedAt": max(samples, default=None),
        "source": SOURCE,
        "asset": asset,
    }


async def _options_board() -> JsonObject:
    client = PublishedChains()
    try:
        chain = await client.deribit("BTC")
    except ProviderError as exc:
        raise ApiError(
            502, "upstream_unavailable", "Deribit opsiyon verisine şu anda erişilemiyor."
        ) from exc
    finally:
        await client.close()
    records = [
        item.record
        for item in chain.contracts
        if (
            item.record.mark_price is not None
            and item.record.expiry + DAY_SECONDS * NS_PER_SECOND > chain.captured_ns
        )
    ]
    spot = chain.underlying_price
    records.sort(
        key=lambda row: (
            row.expiry,
            abs(row.strike - spot) if spot else row.strike,
            row.symbol,
        )
    )
    rows = [
        {
            "id": f"{chain.source}:{row.symbol}",
            "label": row.symbol,
            "exchange": "Deribit",
            "currency": chain.premium_unit,
            "kind": "option",
            "price": row.mark_price,
            "priceType": "mark",
            "change": None,
            "delaySeconds": chain.delay_s,
            "source": chain.source,
            "asOf": row.source_ts // NS_PER_SECOND if row.source_ts else None,
            "underlying": chain.underlying,
            "strike": row.strike,
            "expiry": row.expiry // NS_PER_SECOND,
            "optionType": row.opt_type.value,
            "bid": row.bid_px,
            "ask": row.ask_px,
        }
        for row in records[:36]
    ]
    return {
        "rows": rows,
        "observedAt": chain.captured_ns // NS_PER_SECOND,
        "source": chain.source,
        "asset": "options",
    }


async def asset_board(market: MarketData, asset: str) -> JsonObject:
    if asset == "options":
        return await market.cache.get(("asset-board", asset), 40, _options_board)
    if asset not in BOARDS:
        raise ApiError(400, "invalid_asset", "Desteklenen bir piyasa kategorisi seçin.")
    return await market.cache.get(("asset-board", asset), 180, lambda: _daily_board(asset))
