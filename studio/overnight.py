"""Optional Blue Ocean ATS history for US equities and ETFs."""

from __future__ import annotations

import asyncio
import math
import os
from dataclasses import dataclass
from datetime import UTC, datetime
from http import HTTPStatus
from typing import TYPE_CHECKING, Literal
from zoneinfo import ZoneInfo

from aiohttp import ClientError, ClientSession

from crocodile.core.util.time import now_ns, rfc3339_to_ns
from crocodile.equity.providers.alpaca.connector import AlpacaProvider

if TYPE_CHECKING:
    from .equity_live import stock_ticker
    from .market import NS_PER_SECOND, JsonObject
else:
    if __package__:
        from .equity_live import stock_ticker
        from .market import NS_PER_SECOND, JsonObject
    else:
        from equity_live import stock_ticker
        from market import NS_PER_SECOND, JsonObject

_NEW_YORK = ZoneInfo("America/New_York")
_DELAY_SECONDS = 900
_INTERVALS = {
    "1m": ("1Min", 60),
    "5m": ("5Min", 300),
    "15m": ("15Min", 900),
    "30m": ("30Min", 1800),
    "1h": ("1Hour", 3600),
}


@dataclass(frozen=True, slots=True)
class OvernightBars:
    bars: list[JsonObject]
    status: Literal["available", "unavailable", "not-configured"]
    delay_seconds: int | None = None


def _parse_bar(
    item: JsonObject, start: int, end: int, available_through: int, seconds: int
) -> JsonObject | None:
    try:
        source_ns = rfc3339_to_ns(item["t"])
        time = source_ns // NS_PER_SECOND
        if not start <= time < end:
            return None
        hour = datetime.fromtimestamp(time, _NEW_YORK).hour
        if 4 <= hour < 20:
            return None
        values: list[float] = []
        for name in ("o", "h", "l", "c", "v"):
            raw = item[name]
            if isinstance(raw, bool):
                return None
            values.append(float(raw))
        opened, high, low, close, volume = values
    except (AttributeError, KeyError, TypeError, ValueError, OverflowError, OSError):
        return None
    if not (
        all(math.isfinite(value) for value in (opened, high, low, close, volume))
        and 0 < low <= min(opened, close) <= max(opened, close) <= high
        and volume >= 0
    ):
        return None
    return {
        "time": time,
        "open": opened,
        "high": high,
        "low": low,
        "close": close,
        "volume": volume,
        "closed": time + seconds <= available_through,
        "sourceTimeNs": str(source_ns),
        "session": "overnight",
        "source": "alpaca_boats",
        "feed": {
            "id": "alpaca:boats",
            "provider": "alpaca",
            "scope": "boats",
            "transport": "poll",
            "session": "overnight",
            "adjustment": "raw",
        },
    }


async def _fetch(
    session: ClientSession,
    ticker: str,
    headers: dict[str, str],
    interval: tuple[str, int],
    start: int,
    end: int,
    available_through: int,
) -> tuple[int, list[JsonObject]]:
    timeframe, seconds = interval
    params = {
        "feed": "boats",
        "adjustment": "raw",
        "asof": "-",
        "timeframe": timeframe,
        "start": datetime.fromtimestamp(start, UTC).isoformat(),
        # Alpaca's endpoint has an inclusive end.
        "end": datetime.fromtimestamp(end - 1, UTC).isoformat(),
        "limit": "10000",
    }
    rows: dict[int, JsonObject] = {}
    tokens: set[str] = set()
    url = f"{AlpacaProvider.rest_url}/v2/stocks/{ticker}/bars"
    while True:
        async with session.get(
            url, headers=headers, params=params, allow_redirects=False
        ) as response:
            if response.status != HTTPStatus.OK:
                return response.status, []
            payload = await response.json()
        if not isinstance(payload, dict) or "bars" not in payload:
            return HTTPStatus.BAD_GATEWAY, []
        bars = payload["bars"]
        if bars is not None and not isinstance(bars, list):
            return HTTPStatus.BAD_GATEWAY, []
        for item in bars or ():
            bar = _parse_bar(item, start, end, available_through, seconds)
            if bar is not None:
                rows[bar["time"]] = bar

        token = payload.get("next_page_token")
        if token is None or token == "":
            return HTTPStatus.OK, [rows[time] for time in sorted(rows)]
        if not isinstance(token, str) or token in tokens:
            return HTTPStatus.BAD_GATEWAY, []
        tokens.add(token)
        params["page_token"] = token


async def overnight_bars(
    session: ClientSession, symbol: str, interval: str, start: int, end: int
) -> OvernightBars:
    """Read BOATS bars in the requested half-open window, with entitlement fallback."""
    ticker = stock_ticker(symbol)
    native_interval = _INTERVALS.get(interval)
    if not ticker or native_interval is None or start >= end:
        return OvernightBars([], "unavailable")
    key = os.environ.get("ALPACA_API_KEY")
    secret = os.environ.get("ALPACA_API_SECRET")
    if not key or not secret:
        return OvernightBars([], "not-configured")
    headers = {"APCA-API-KEY-ID": key, "APCA-API-SECRET-KEY": secret}
    now = now_ns() // NS_PER_SECOND
    delayed_through = now - _DELAY_SECONDS
    recent = end > delayed_through
    try:
        async with asyncio.timeout(7):
            status, bars = await _fetch(session, ticker, headers, native_interval, start, end, now)
            if status == HTTPStatus.OK:
                return OvernightBars(bars, "available", 0 if recent else None)
            if status == HTTPStatus.FORBIDDEN and recent and start < delayed_through:
                status, bars = await _fetch(
                    session,
                    ticker,
                    headers,
                    native_interval,
                    start,
                    delayed_through,
                    delayed_through,
                )
                if status == HTTPStatus.OK:
                    return OvernightBars(bars, "available", _DELAY_SECONDS)
    except (ClientError, TimeoutError, ValueError, OSError):
        pass
    return OvernightBars([], "unavailable")
