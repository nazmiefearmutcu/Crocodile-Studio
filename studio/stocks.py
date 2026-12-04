"""Exchange listings and selected asset boards backed by Crocodile's providers."""

# ruff: noqa: RUF001
from __future__ import annotations

import asyncio
import math
import re
from bisect import bisect_right
from collections.abc import Mapping
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, timedelta
from datetime import time as dt_time
from typing import TYPE_CHECKING, Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from aiohttp import ClientSession

from crocodile.core.markets.calendar import CalendarQuality, calendar_for
from crocodile.core.markets.currency import parse_quote_unit
from crocodile.core.markets.errors import CalendarRangeError, MarketError, UnknownCurrencyError
from crocodile.core.markets.grammar import AmbiguousSourceSymbol, UnknownSourceSymbol
from crocodile.core.schema.records import OHLCV, Record
from crocodile.core.tape import bar_prints, session_range_profile
from crocodile.core.util.time import now_ns
from crocodile.equity.providers.base import ProviderError, TransientProviderError
from crocodile.equity.universal.base import SourceUnservableError, daily_bar_ts_ns, session_date_of
from crocodile.equity.universal.live.base import hk_code, to_float
from crocodile.equity.universal.live.chains import PublishedChains
from crocodile.equity.universal.live.feed import listing_of
from crocodile.equity.universal.yahoo_chart import (
    SOURCE,
    ChartListing,
    ChartPayloadError,
    ChartRequestError,
    YahooChartClient,
    load_exchange_names,
    parse_chart,
    resolve_listing,
)

if TYPE_CHECKING:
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
    from .overnight import OvernightBars, overnight_bars
else:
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
        from .overnight import OvernightBars, overnight_bars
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
        from overnight import OvernightBars, overnight_bars

DAY_SECONDS = 86_400
WEEK_SECONDS = 7 * DAY_SECONDS
FULL_HISTORY_START = -2_208_988_800  # 1900-01-01T00:00:00Z
_EPOCH = datetime(1970, 1, 1, tzinfo=UTC)
BAR_SECONDS = {
    "1m": 60,
    "5m": 300,
    "15m": 900,
    "30m": 1800,
    "1h": 3600,
    "1d": DAY_SECONDS,
    "1w": WEEK_SECONDS,
}
STOCK_INTRADAY_SPANS = {
    "1m": timedelta(days=29),
    "5m": timedelta(days=60),
    "15m": timedelta(days=60),
    "30m": timedelta(days=60),
    "1h": timedelta(days=730),
}
STOCK_MAX_SPAN = {"1m": 7 * DAY_SECONDS}
STOCK_HISTORY_LIMIT_DAYS: dict[str, int] = {
    "1m": 30,
    "5m": 60,
    "15m": 60,
    "30m": 60,
    "1h": 730,
}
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
US_EXTENDED_VENUES = {"XNAS", "XNYS", "ARCX", "XASE", "BATS", "IEXG"}
INDEX_CALENDAR_MICS = {
    f"{RAW_PREFIX}^GSPC": "XNYS",
    f"{RAW_PREFIX}^NDX": "XNAS",
    f"{RAW_PREFIX}^DJI": "XNYS",
}
type SessionWindow = tuple[int, int, str]
# Nominal venue delay published by Yahoo Finance Help (SLN2310). The chart
# response generally does not state a delay. Leave other venues unknown here.
VENUE_DELAYS = {"XIST": 900, "XLON": 1200, "XJPX": 1200, "XETR": 900}
VENUE_LABELS = {"XIST": "BIST", "XNAS": "NASDAQ", "XNYS": "NYSE", "XLON": "LSE", "XJPX": "TSE"}
SOURCE_LABELS = {
    "cboe_bzx": "Cboe BZX",
    "cboe_europe": "Cboe Europe",
    "boerse_frankfurt": "Boerse Frankfurt (Xetra)",
    "tradegate": "Tradegate",
    "tencent": "Tencent (HKEX)",
    "twse_mis": "TWSE",
    "sse_yunhq": "SSE",
    "szse": "SZSE",
    "six": "SIX",
    "asx": "ASX",
    "sgx": "SGX",
    "b3": "B3",
    "tmx": "TMX",
    "naver": "Naver (KRX)",
    "groww": "NSE India",
    "vps": "HOSE/HNX",
    "tradingview": "TradingView",
    "yahoo_chart": "Yahoo Chart",
}


@dataclass(frozen=True, slots=True)
class Instrument:
    info: Symbol
    name: str | None = None

    @property
    def id(self) -> str:
        return str(self.info.id)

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

EXTRA_SEARCH_STOCKS = (
    # Popular US equities
    _seed("META", "META", "NASDAQ", "equity", "USD", "Meta Platforms"),
    _seed("AMD", "AMD", "NASDAQ", "equity", "USD", "Advanced Micro Devices"),
    _seed("NFLX", "NFLX", "NASDAQ", "equity", "USD", "Netflix"),
    _seed("INTC", "INTC", "NASDAQ", "equity", "USD", "Intel"),
    _seed("PLTR", "PLTR", "NASDAQ", "equity", "USD", "Palantir Technologies"),
    _seed("COIN", "COIN", "NASDAQ", "equity", "USD", "Coinbase"),
    _seed("MSTR", "MSTR", "NASDAQ", "equity", "USD", "MicroStrategy"),
    _seed("ARM", "ARM", "NASDAQ", "equity", "USD", "Arm Holdings"),
    _seed("QCOM", "QCOM", "NASDAQ", "equity", "USD", "Qualcomm"),
    _seed("AVGO", "AVGO", "NASDAQ", "equity", "USD", "Broadcom"),
    _seed("TSM", "TSM", "NYSE", "equity", "USD", "Taiwan Semiconductor"),
    _seed("BABA", "BABA", "NYSE", "equity", "USD", "Alibaba Group"),
    _seed("UBER", "UBER", "NYSE", "equity", "USD", "Uber Technologies"),
    _seed("JPM", "JPM", "NYSE", "equity", "USD", "JPMorgan Chase"),
    _seed("V", "V", "NYSE", "equity", "USD", "Visa"),
    _seed("MA", "MA", "NYSE", "equity", "USD", "Mastercard"),
    _seed("DIS", "DIS", "NYSE", "equity", "USD", "Walt Disney"),
    _seed("KO", "KO", "NYSE", "equity", "USD", "Coca-Cola"),
    _seed("PEP", "PEP", "NASDAQ", "equity", "USD", "PepsiCo"),
    _seed("WMT", "WMT", "NYSE", "equity", "USD", "Walmart"),
    _seed("COST", "COST", "NASDAQ", "equity", "USD", "Costco"),
    _seed("XOM", "XOM", "NYSE", "equity", "USD", "Exxon Mobil"),
    _seed("ORCL", "ORCL", "NYSE", "equity", "USD", "Oracle"),
    _seed("CRM", "CRM", "NYSE", "equity", "USD", "Salesforce"),
    _seed("ADBE", "ADBE", "NASDAQ", "equity", "USD", "Adobe"),
    _seed("NKE", "NKE", "NYSE", "equity", "USD", "Nike"),
    _seed("BA", "BA", "NYSE", "equity", "USD", "Boeing"),
    _seed("PYPL", "PYPL", "NASDAQ", "equity", "USD", "PayPal"),
    _seed("SHOP", "SHOP", "NYSE", "equity", "USD", "Shopify"),
    _seed("SPOT", "SPOT", "NYSE", "equity", "USD", "Spotify"),
    _seed("SNOW", "SNOW", "NYSE", "equity", "USD", "Snowflake"),
    _seed("SMCI", "SMCI", "NASDAQ", "equity", "USD", "Super Micro Computer"),
    _seed("MU", "MU", "NASDAQ", "equity", "USD", "Micron Technology"),
    _seed("SOFI", "SOFI", "NASDAQ", "equity", "USD", "SoFi Technologies"),
    _seed("HOOD", "HOOD", "NASDAQ", "equity", "USD", "Robinhood"),
    _seed("RIVN", "RIVN", "NASDAQ", "equity", "USD", "Rivian"),
    _seed("NIO", "NIO", "NYSE", "equity", "USD", "NIO"),
    # Popular US ETFs
    _seed("IWM", "IWM", "NYSE Arca", "etf", "USD", "iShares Russell 2000 ETF"),
    _seed("DIA", "DIA", "NYSE Arca", "etf", "USD", "SPDR Dow Jones Industrial ETF"),
    _seed("GLD", "GLD", "NYSE Arca", "etf", "USD", "SPDR Gold Shares"),
    _seed("SLV", "SLV", "NYSE Arca", "etf", "USD", "iShares Silver Trust"),
    _seed("TLT", "TLT", "NASDAQ", "etf", "USD", "iShares 20+ Year Treasury Bond ETF"),
    _seed("VOO", "VOO", "NYSE Arca", "etf", "USD", "Vanguard S&P 500 ETF"),
    _seed("VTI", "VTI", "NYSE Arca", "etf", "USD", "Vanguard Total Stock Market ETF"),
    _seed("SOXX", "SOXX", "NASDAQ", "etf", "USD", "iShares Semiconductor ETF"),
    _seed("SMH", "SMH", "NASDAQ", "etf", "USD", "VanEck Semiconductor ETF"),
    _seed("TQQQ", "TQQQ", "NASDAQ", "etf", "USD", "ProShares UltraPro QQQ"),
    _seed("SQQQ", "SQQQ", "NASDAQ", "etf", "USD", "ProShares UltraPro Short QQQ"),
    # Popular BIST equities (deliberately excludes SISE@XIST to keep discovery test behavior intact)
    _seed("EREGL@XIST", "EREGL", "BIST", "equity", "TRY", "Ereğli Demir Çelik"),
    _seed("KCHOL@XIST", "KCHOL", "BIST", "equity", "TRY", "Koç Holding"),
    _seed("BIMAS@XIST", "BIMAS", "BIST", "equity", "TRY", "BİM Birleşik Mağazalar"),
    _seed("YKBNK@XIST", "YKBNK", "BIST", "equity", "TRY", "Yapı ve Kredi Bankası"),
    _seed("ISCTR@XIST", "ISCTR", "BIST", "equity", "TRY", "Türkiye İş Bankası"),
    _seed("SAHOL@XIST", "SAHOL", "BIST", "equity", "TRY", "Sabancı Holding"),
    _seed("FROTO@XIST", "FROTO", "BIST", "equity", "TRY", "Ford Otosan"),
    _seed("TOASO@XIST", "TOASO", "BIST", "equity", "TRY", "Tofaş Oto Fabrika"),
    _seed("TCELL@XIST", "TCELL", "BIST", "equity", "TRY", "Turkcell"),
    _seed("PGSUS@XIST", "PGSUS", "BIST", "equity", "TRY", "Pegasus Hava Taşımacılığı"),
    _seed("SASA@XIST", "SASA", "BIST", "equity", "TRY", "SASA Polyester"),
    _seed("HEKTS@XIST", "HEKTS", "BIST", "equity", "TRY", "Hektaş"),
    _seed("EKGYO@XIST", "EKGYO", "BIST", "equity", "TRY", "Emlak Konut GYO"),
    _seed("PETKM@XIST", "PETKM", "BIST", "equity", "TRY", "Petkim"),
    _seed("KOZAL@XIST", "KOZAL", "BIST", "equity", "TRY", "Koza Altın"),
    _seed("KRDMD@XIST", "KRDMD", "BIST", "equity", "TRY", "Kardemir D"),
    _seed("ARCLK@XIST", "ARCLK", "BIST", "equity", "TRY", "Arçelik"),
    _seed("VESTL@XIST", "VESTL", "BIST", "equity", "TRY", "Vestel"),
    _seed("MGROS@XIST", "MGROS", "BIST", "equity", "TRY", "Migros Ticaret"),
    _seed("ENKAI@XIST", "ENKAI", "BIST", "equity", "TRY", "Enka İnşaat"),
    _seed("TTKOM@XIST", "TTKOM", "BIST", "equity", "TRY", "Türk Telekom"),
    _seed("HALKB@XIST", "HALKB", "BIST", "equity", "TRY", "Halkbank"),
    _seed("VAKBN@XIST", "VAKBN", "BIST", "equity", "TRY", "VakıfBank"),
    _seed("ASTOR@XIST", "ASTOR", "BIST", "equity", "TRY", "Astor Enerji"),
    _seed("KONTR@XIST", "KONTR", "BIST", "equity", "TRY", "Kontrolmatik"),
)
SEARCH_CATALOG = {**KNOWN, **{instrument.id: instrument for instrument in EXTRA_SEARCH_STOCKS}}


def _known(symbol: str) -> Instrument | None:
    raw = symbol.removeprefix(RAW_PREFIX)
    return SEARCH_CATALOG.get(raw) or SEARCH_CATALOG.get(f"{RAW_PREFIX}{raw}")


def _normalize_hk_listing(listing: ChartListing) -> ChartListing:
    if listing.calendar_mic != "XHKG":
        return listing
    yahoo = f"{hk_code(listing.local, 4)}.HK"
    if yahoo == listing.yahoo_symbol:
        return listing
    return replace(listing, yahoo_symbol=yahoo)


def _listing(symbol: str) -> ChartListing | None:
    if symbol.startswith(RAW_PREFIX):
        valid = TICKER.fullmatch(symbol.removeprefix(RAW_PREFIX))
    else:
        valid = LISTING.fullmatch(symbol)
    if valid:
        try:
            listing = _normalize_hk_listing(resolve_listing(symbol))
            # A provider segment alias is only discoverable when the corresponding
            # canonical ID can reopen the same listing without a listing master.
            if symbol.startswith(RAW_PREFIX):
                if (
                    _normalize_hk_listing(resolve_listing(listing.symbol)).yahoo_symbol
                    != listing.yahoo_symbol
                ):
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


def _utc_datetime(ts: int) -> datetime:
    return _EPOCH + timedelta(seconds=ts)


def _local_date(ts: int, tz: ZoneInfo) -> date:
    return _utc_datetime(ts).astimezone(tz).date()


def _closed_session(
    meta: Mapping[str, Any], listing: ChartListing, observed: int, delay: int | None
) -> date:
    local_day = _local_date(observed, listing.tz)
    periods = meta.get("currentTradingPeriod")
    regular = periods.get("regular") if isinstance(periods, dict) else None
    end = regular.get("end") if isinstance(regular, dict) else None
    if isinstance(end, int) and not isinstance(end, bool):
        if _local_date(end, listing.tz) == local_day:
            return local_day if end + (delay or 0) <= observed else local_day - timedelta(days=1)
    if listing.calendar_mic:
        try:
            calendar = calendar_for(listing.calendar_mic)
            completed = calendar.latest_completed_session(
                _utc_datetime(observed), timedelta(seconds=delay or 0)
            )
            if completed is not None:
                return completed
        except CalendarRangeError:
            pass
    return local_day - timedelta(days=1)


def _closed_week(
    meta: Mapping[str, Any], listing: ChartListing, observed: int, delay: int | None
) -> date:
    closed_day = _closed_session(meta, listing, observed, delay)
    local_day = _local_date(observed, listing.tz)
    current_monday = local_day - timedelta(days=local_day.weekday())
    if closed_day >= current_monday + timedelta(days=4) or local_day.weekday() >= 5:
        return current_monday
    return current_monday - timedelta(days=7)


def _future_daily_sessions(venue: str, anchor: int) -> list[int]:
    """Offer date labels on an empty chart axis without adding price bars."""
    start = _utc_datetime(anchor).date()
    try:
        calendar = calendar_for(venue)
        if calendar.quality == CalendarQuality.WEEKDAY_FALLBACK:
            return []
        days = calendar.sessions(start, start + timedelta(days=50))[:31]
        return [
            daily_bar_ts_ns(day) // NS_PER_SECOND
            for day in days
            if calendar.quality_for(day) != CalendarQuality.WEEKDAY_FALLBACK
        ]
    except (MarketError, ImportError, OSError, ValueError):
        return []


def _chart_window(
    interval: str,
    limit: int,
    before: int | None,
    requested: int,
    kind: str | None,
    *,
    full: bool = False,
) -> tuple[int, int] | None:
    floor = (
        FULL_HISTORY_START
        if interval in ("1d", "1w")
        else requested - int(STOCK_INTRADAY_SPANS[interval].total_seconds()) + 60
    )
    latest = min(requested, before - 1) if before is not None else requested
    if latest < floor:
        return None
    if full:
        if interval in ("1d", "1w"):
            return FULL_HISTORY_START, latest
        if interval in STOCK_MAX_SPAN:
            return max(floor, latest - STOCK_MAX_SPAN[interval]), latest
        return floor, latest
    # Account for overnight, weekend and holiday gaps when selecting warm-up bars.
    session_seconds = 72_000 if kind in {"forex", "future"} else 14_400
    if interval == "1d":
        days = math.ceil((limit + WARMUP) * 1.8) + 7
    elif interval == "1w":
        days = math.ceil((limit + WARMUP) * 7.5) + 14
    else:
        days = max(7, math.ceil((limit + WARMUP) * BAR_SECONDS[interval] / session_seconds * 2) + 3)
    span_seconds = days * DAY_SECONDS
    if interval in STOCK_MAX_SPAN:
        span_seconds = min(span_seconds, STOCK_MAX_SPAN[interval])
    return max(floor, latest - span_seconds), latest


async def _fetch_chart(
    client: YahooChartClient,
    raw: str,
    interval: str,
    start: int,
    end: int,
    *,
    extended: bool = False,
) -> JsonObject | None:
    padding = WEEK_SECONDS if interval == "1w" else (DAY_SECONDS if interval == "1d" else 0)
    try:
        _, payload = await client.fetch_chart(
            raw,
            interval=interval,
            period1=start - padding,
            period2=end + 1 + padding,
            include_prepost=extended,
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


def _wire_bars(records: tuple[Record, ...]) -> list[JsonObject]:
    bars = []
    for record in records:
        if not isinstance(record, OHLCV) or record.source_ts is None:
            continue
        values = (record.open, record.high, record.low, record.close, record.volume)
        if not all(map(math.isfinite, values)):
            continue
        scale = 10 ** (record.price_scale or 0)
        # The engine rebases daily/weekly bars to the exchange-local session date at UTC
        # midnight; that chart key was not a provider timestamp.
        source_stamp = (
            {"sourceTimeNs": str(record.source_ts)} if record.interval not in ("1d", "1w") else {}
        )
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
    return bars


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


def _yahoo_period_bounds(meta: Mapping[str, Any], phase: str) -> tuple[int, int] | None:
    periods = meta.get("currentTradingPeriod")
    period = periods.get(phase) if isinstance(periods, Mapping) else None
    if not isinstance(period, Mapping):
        return None
    start, end = period.get("start"), period.get("end")
    if type(start) is int and type(end) is int and 0 < start < end:
        return start, end
    return None


def _regular_bounds(meta: JsonObject) -> tuple[int, int] | None:
    return _yahoo_period_bounds(meta, "regular")


def _to_epoch(dt: datetime) -> int:
    return int((dt.astimezone(UTC) - _EPOCH).total_seconds())


def _append_session_window(windows: list[JsonObject], session: str, start: int, end: int) -> None:
    if start < end:
        windows.append({"session": session, "start": start, "end": end})


def _session_schedule(
    symbol: str,
    listing: ChartListing | None,
    meta: Mapping[str, Any],
    venue: str | None,
    observed: int,
) -> JsonObject | None:
    cal_mic = (
        (listing.calendar_mic if listing is not None and listing.calendar_mic else None)
        or INDEX_CALENDAR_MICS.get(symbol)
        or venue
    )
    calendar = None
    if cal_mic:
        try:
            candidate = calendar_for(cal_mic)
            if candidate.quality != CalendarQuality.WEEKDAY_FALLBACK:
                calendar = candidate
        except (MarketError, CalendarRangeError, ImportError, OSError, ValueError):
            calendar = None

    has_extended = listing is not None and bool(US_EXTENDED_VENUES & listing.mics)
    if calendar is not None:
        tz = calendar.tz
        local_today = _local_date(observed, tz)
        try:
            raw_days = calendar.sessions(
                local_today - timedelta(days=1), local_today + timedelta(days=16)
            )
            days = [
                day
                for day in raw_days
                if calendar.quality_for(day) != CalendarQuality.WEEKDAY_FALLBACK
            ][:6]
        except CalendarRangeError:
            days = []
        yahoo_pre = _yahoo_period_bounds(meta, "pre")
        yahoo_post = _yahoo_period_bounds(meta, "post")
        windows: list[JsonObject] = []
        for day in days:
            reg_open = _to_epoch(calendar.session_open_utc(day))
            reg_close = _to_epoch(calendar.session_close_utc(day))
            if has_extended:
                overnight_start = _to_epoch(
                    datetime.combine(day - timedelta(days=1), dt_time(20, 0), tzinfo=tz)
                )
                pre_start = _to_epoch(datetime.combine(day, dt_time(4, 0), tzinfo=tz))
                post_end = reg_close + 4 * 3600
                if (
                    yahoo_pre is not None
                    and _local_date(yahoo_pre[0], tz) == day
                    and yahoo_pre[1] == reg_open
                ):
                    pre_start = yahoo_pre[0]
                if (
                    yahoo_post is not None
                    and _local_date(yahoo_post[0], tz) == day
                    and yahoo_post[0] == reg_close
                ):
                    post_end = yahoo_post[1]
                _append_session_window(windows, "overnight", overnight_start, pre_start)
                _append_session_window(windows, "pre", pre_start, reg_open)
                _append_session_window(windows, "regular", reg_open, reg_close)
                _append_session_window(windows, "post", reg_close, post_end)
            else:
                brk = calendar.session_break_utc(day)
                if brk is not None:
                    brk_start = _to_epoch(brk[0])
                    brk_end = _to_epoch(brk[1])
                    _append_session_window(windows, "regular", reg_open, brk_start)
                    _append_session_window(windows, "break", brk_start, brk_end)
                    _append_session_window(windows, "regular", brk_end, reg_close)
                else:
                    _append_session_window(windows, "regular", reg_open, reg_close)

        active = sorted(
            (item for item in windows if int(item["end"]) > observed - 3600),
            key=lambda item: int(item["start"]),
        )[:16]
        if active:
            return {
                "timeZone": tz.key,
                "venue": venue or cal_mic,
                "hasExtended": has_extended,
                "windows": active,
            }

    bounds = _yahoo_period_bounds(meta, "regular")
    tz_name = _string(meta.get("exchangeTimezoneName"))
    if bounds is not None and tz_name is not None and bounds[1] > observed - 3600:
        return {
            "timeZone": tz_name,
            "venue": venue,
            "hasExtended": False,
            "windows": [{"session": "regular", "start": bounds[0], "end": bounds[1]}],
        }
    return None


def _yahoo_sessions(meta: JsonObject) -> list[SessionWindow]:
    periods = meta.get("tradingPeriods")
    current = meta.get("currentTradingPeriod")
    windows: dict[int, SessionWindow] = {}

    def add(phase: str, period: object) -> None:
        if not isinstance(period, dict):
            return
        start, end = period.get("start"), period.get("end")
        if type(start) is int and type(end) is int and 0 < start < end:
            windows[start] = (start, end, phase)

    for phase in ("pre", "regular", "post"):
        groups = (
            periods.get(phase)
            if isinstance(periods, dict)
            else (periods if phase == "regular" else None)
        )
        if isinstance(groups, list):
            for group in groups:
                for period in group if isinstance(group, list) else (group,):
                    add(phase, period)
        if isinstance(current, dict):
            add(phase, current.get(phase))
    return sorted(windows.values())


def _session_at(windows: list[SessionWindow], stamp: int) -> SessionWindow | None:
    previous = bisect_right(windows, stamp, key=lambda window: window[0]) - 1
    return windows[previous] if previous >= 0 and stamp < windows[previous][1] else None


def _tag_yahoo_bar(bar: JsonObject, phase: str) -> JsonObject:
    extended = phase != "regular"
    bar.update(session=phase, feed=yahoo_chart_feed(extended=extended))
    # Yahoo publishes extended-session prices without a volume measurement on some feeds.
    if extended and bar["volume"] == 0:
        bar["volume"] = None
    return bar


def _is_quote_snapshot(
    bar: JsonObject, quote_stamp: object, period: SessionWindow | None, seconds: int
) -> bool:
    return (
        bar["time"] == quote_stamp
        and bar["volume"] == 0
        and bar["open"] == bar["high"] == bar["low"] == bar["close"]
        and (period is None or (bar["time"] - period[0]) % seconds != 0)
    )


def _open_yahoo_extended_bar(
    result: JsonObject,
    windows: list[SessionWindow],
    seconds: int,
    through: int,
    price_scale: int,
) -> JsonObject | None:
    timestamps = result.get("timestamp") or []
    if not timestamps:
        return None
    columns = result["indicators"]["quote"][0]
    scale = 10**price_scale
    for index in reversed(range(len(timestamps))):
        stamp = timestamps[index]
        if type(stamp) is not int or stamp > through:
            continue
        window = _session_at(windows, stamp)
        if window is None or window[2] == "regular" or (stamp - window[0]) % seconds != 0:
            continue
        end = min(stamp + seconds, window[1])
        if end <= through:
            continue
        values = [columns[key][index] for key in ("open", "high", "low", "close", "volume")]
        if not all(type(value) in (int, float) and math.isfinite(value) for value in values):
            continue
        opened, high, low, close, volume = values
        if volume < 0 or not 0 < low <= min(opened, close) <= max(opened, close) <= high:
            continue
        return _tag_yahoo_bar(
            {
                "time": stamp,
                "startTime": stamp,
                "endTime": end,
                "sampledAt": stamp,
                "sourceTimeNs": str(stamp * NS_PER_SECOND),
                "open": opened / scale,
                "high": high / scale,
                "low": low / scale,
                "close": close / scale,
                "volume": volume,
                "closed": False,
                "buyVolume": None,
                "sellVolume": None,
                "trades": None,
            },
            window[2],
        )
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
    week_monday: date | None = None
    if interval == "1d":
        start, end = session_start, session_end
        time = daily_bar_ts_ns(session_date_of(start, listing.tz)) // NS_PER_SECOND
    elif interval == "1w":
        session_day = session_date_of(session_start, listing.tz)
        week_monday = session_day - timedelta(days=session_day.weekday())
        if _closed_week(meta, listing, observed, delay) >= week_monday:
            return None
        time = daily_bar_ts_ns(week_monday) // NS_PER_SECOND
        start = time
        end = time + WEEK_SECONDS
    else:
        duration = BAR_SECONDS[interval]
        start = session_start + (stamp - session_start) // duration * duration
        end = min(start + duration, session_end)
        time = start
    if interval != "1w" and observed - (delay or 0) >= end:
        return None

    timestamps = result.get("timestamp") or []
    columns = result["indicators"]["quote"][0]
    scale = 10**price_scale
    for index in reversed(range(len(timestamps))):
        timestamp = timestamps[index]
        if week_monday is not None:
            if type(timestamp) is not int:
                continue
            ts_day = session_date_of(timestamp, listing.tz)
            if ts_day - timedelta(days=ts_day.weekday()) != week_monday:
                continue
        # Some daily feeds (e.g. Yahoo FX) stamp the session aggregate at the last quote time.
        elif timestamp != start and not (interval == "1d" and timestamp == stamp):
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
    extended: bool = False,
    overnight_session: ClientSession | None = None,
    apply_indicators: bool = True,
    full: bool = False,
    include_schedule: bool = False,
) -> JsonObject:
    raw = listing.yahoo_symbol if listing is not None else symbol.removeprefix(RAW_PREFIX)
    kind = known.info.kind if known is not None else None
    intervals = ("1d", "1w") if kind == "bond" else tuple(BAR_SECONDS)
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
    window = _chart_window(interval, limit, before, requested, kind, full=full)
    if window is None:
        empty = _response(fallback, interval, None, [], venue, intervals)
        empty["complete"] = True
        empty["historyLimitDays"] = STOCK_HISTORY_LIMIT_DAYS.get(interval)
        return empty

    floor = (
        FULL_HISTORY_START
        if interval in ("1d", "1w")
        else requested - int(STOCK_INTRADAY_SPANS[interval].total_seconds()) + 60
    )
    span_1m = STOCK_MAX_SPAN["1m"]
    chunk_windows: list[tuple[int, int]] = []
    if interval == "1m" and full and before is None:
        end_ts = window[1]
        while end_ts >= floor and len(chunk_windows) < 5:
            start_ts = max(floor, end_ts - span_1m)
            chunk_windows.append((start_ts, end_ts))
            if start_ts <= floor:
                break
            end_ts = start_ts - 1
    else:
        chunk_windows.append(window)

    fetched_chunks = await asyncio.gather(
        *(_fetch_chart(client, raw, interval, *cw, extended=extended) for cw in chunk_windows),
        return_exceptions=True,
    )
    first_chunk = fetched_chunks[0]
    if isinstance(first_chunk, BaseException):
        raise first_chunk
    result = first_chunk
    extra_chunks = [
        (cw, res)
        for cw, res in zip(chunk_windows[1:], fetched_chunks[1:], strict=True)
        if not isinstance(res, BaseException) and res is not None
    ]
    if chunk_windows:
        window = (chunk_windows[-1][0], chunk_windows[0][1])
    observed_ns = now_ns()
    observed = observed_ns // NS_PER_SECOND
    if result is None:
        empty = _response(fallback, interval, observed, [], venue, intervals)
        empty["complete"] = True
        empty["historyLimitDays"] = STOCK_HISTORY_LIMIT_DAYS.get(interval)
        return empty

    meta, actual_kind = _stock_meta(result, raw, listing, kind)
    if actual_kind is None:
        empty = _response(fallback, interval, observed, [], venue, intervals)
        empty["complete"] = True
        empty["historyLimitDays"] = STOCK_HISTORY_LIMIT_DAYS.get(interval)
        return empty

    first_trade = meta.get("firstTradeDate")
    padding = WEEK_SECONDS if interval == "1w" else DAY_SECONDS
    if interval in ("1d", "1w") and type(first_trade) is int:
        target_start: int | None = None
        if full and first_trade < window[0]:
            target_start = first_trade - padding
        elif not full and before is not None and first_trade < window[0]:
            ts_list = result.get("timestamp") or []
            if not ts_list:
                target_start = min(FULL_HISTORY_START, first_trade - padding)
        if target_start is not None and target_start < window[0]:
            widened_window = (target_start, window[1])
            widened = await _fetch_chart(client, raw, interval, *widened_window, extended=extended)
            if widened is not None:
                result = widened
                meta, actual_kind = _stock_meta(result, raw, listing, kind)
                if actual_kind is None:
                    empty = _response(fallback, interval, observed, [], venue, intervals)
                    empty["complete"] = True
                    empty["historyLimitDays"] = STOCK_HISTORY_LIMIT_DAYS.get(interval)
                    return empty
                first_trade = meta.get("firstTradeDate")
                window = widened_window

    venue = _venue(meta, listing, symbol)
    delay = _delay(venue)
    sessions = _yahoo_sessions(meta) if extended else []
    interval_seconds = BAR_SECONDS[interval]

    def intraday_end(stamp: int) -> int:
        period = _session_at(sessions, stamp)
        end = stamp + interval_seconds
        return end if period is None else min(end, period[1])

    try:
        chart_listing = listing or _raw_listing(symbol, raw, meta)
        closed_day = (
            _closed_session(meta, chart_listing, observed, delay)
            if interval == "1d"
            else (_closed_week(meta, chart_listing, observed, delay) if interval == "1w" else None)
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
            intraday_end=intraday_end if sessions else None,
        )
        open_bar = (
            _open_stock_bar(
                result, chart_listing, interval, observed, delay, parsed.quote_unit.price_scale
            )
            if include_open and before is None
            else None
        )
        if open_bar is not None and sessions:
            _tag_yahoo_bar(open_bar, "regular")
        if sessions and include_open and before is None:
            extended_open = _open_yahoo_extended_bar(
                result,
                sessions,
                interval_seconds,
                observed - (delay or 0),
                parsed.quote_unit.price_scale,
            )
            if extended_open is not None and (
                open_bar is None or extended_open["time"] > open_bar["time"]
            ):
                open_bar = extended_open
        bars = _wire_bars(parsed.records)
        if extra_chunks:
            merged_by_time: dict[int, JsonObject] = {bar["time"]: bar for bar in bars}
            for cw, extra_result in extra_chunks:
                extra_meta, extra_kind = _stock_meta(extra_result, raw, listing, kind)
                if extra_kind is None:
                    continue
                extra_sessions = _yahoo_sessions(extra_meta) if extended else []

                def _extra_end(stamp: int, s: list[SessionWindow] = extra_sessions) -> int:
                    period = _session_at(s, stamp)
                    end = stamp + interval_seconds
                    return end if period is None else min(end, period[1])

                if interval == "1h" and extra_meta.get("dataGranularity") == "1h":
                    extra_result = {
                        **extra_result,
                        "meta": {**extra_meta, "dataGranularity": "60m"},
                    }
                try:
                    extra_parsed = parse_chart(
                        {"chart": {"result": [extra_result]}},
                        chart_listing,
                        interval=interval,
                        captured_at_ns=observed_ns - (delay or 0) * NS_PER_SECOND,
                        through_session=closed_day,
                        window=(cw[0] * NS_PER_SECOND, cw[1] * NS_PER_SECOND),
                        intraday_end=_extra_end if extra_sessions else None,
                    )
                except (ProviderError, MarketError, KeyError, IndexError, ValueError, TypeError):
                    continue
                for extra_bar in _wire_bars(extra_parsed.records):
                    if extended:
                        phase = _session_at(extra_sessions, extra_bar["time"])
                        if _is_quote_snapshot(
                            extra_bar, extra_meta.get("regularMarketTime"), phase, interval_seconds
                        ):
                            continue
                        if phase is not None:
                            _tag_yahoo_bar(extra_bar, phase[2])
                    merged_by_time.setdefault(extra_bar["time"], extra_bar)
            bars = [merged_by_time[t] for t in sorted(merged_by_time)]
    except (
        ProviderError,
        MarketError,
        ZoneInfoNotFoundError,
        KeyError,
        IndexError,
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
    coverage: JsonObject | None = None
    if extended:
        yahoo_bars = []
        for bar in bars:
            phase = _session_at(sessions, bar["time"])
            if _is_quote_snapshot(bar, meta.get("regularMarketTime"), phase, interval_seconds):
                continue
            yahoo_bars.append(_tag_yahoo_bar(bar, phase[2]) if phase is not None else bar)

        night = OvernightBars([], "not-configured")
        if overnight_session is not None:
            night = await overnight_bars(
                overnight_session,
                symbol,
                interval,
                window[0],
                window[1] + 1,
            )
        coverage = {
            "extended": any(session[2] != "regular" for session in sessions),
            "overnight": night.status,
            "timeZone": chart_listing.tz.key,
        }
        if night.delay_seconds is not None:
            coverage["overnightDelaySeconds"] = night.delay_seconds
        by_time = {bar["time"]: bar for bar in yahoo_bars}
        for bar in night.bars:
            stamp = bar["time"]
            if stamp in by_time or _session_at(sessions, stamp) is not None:
                continue
            if bar["closed"]:
                by_time[stamp] = bar
            elif include_open and before is None and (open_bar is None or stamp > open_bar["time"]):
                open_bar = {
                    **bar,
                    "startTime": stamp,
                    "endTime": stamp + interval_seconds,
                    "sampledAt": stamp,
                }
        bars = [by_time[stamp] for stamp in sorted(by_time)]

    if not extended and before is None and open_bar is None and bars and interval != "1w":
        reg_price_raw = to_float(meta.get("regularMarketPrice"))
        reg_time = meta.get("regularMarketTime")
        periods_map = meta.get("currentTradingPeriod")
        reg_period = periods_map.get("regular") if isinstance(periods_map, Mapping) else None
        if (
            reg_price_raw is not None
            and math.isfinite(reg_price_raw)
            and reg_price_raw > 0
            and type(reg_time) is int
            and isinstance(reg_period, Mapping)
        ):
            reg_start = reg_period.get("start")
            reg_end = reg_period.get("end")
            if type(reg_start) is int and type(reg_end) is int:
                session_closed = observed >= reg_end + (delay or 0) or reg_time < reg_start
                if session_closed:
                    try:
                        reg_session = session_date_of(reg_time, chart_listing.tz)
                        same_session_bar = (
                            bars[-1]["time"] == daily_bar_ts_ns(reg_session) // NS_PER_SECOND
                            if interval == "1d"
                            else session_date_of(bars[-1]["time"], chart_listing.tz) == reg_session
                            and bars[-1]["time"] <= reg_time + interval_seconds
                            and reg_time - bars[-1]["time"] <= max(interval_seconds, 1800)
                        )
                    except (ValueError, OverflowError):
                        same_session_bar = False
                    if same_session_bar:
                        reg_price = reg_price_raw / (10**parsed.quote_unit.price_scale)
                        if math.isfinite(reg_price) and reg_price > 0:
                            last = dict(bars[-1])
                            last["close"] = reg_price
                            last["high"] = max(last["high"], reg_price)
                            last["low"] = min(last["low"], reg_price)
                            bars = [*bars[:-1], last]

    if apply_indicators:
        bars = _indicators(bars, len(bars) if full else limit)
    response = _response(instrument, interval, observed, bars, venue, intervals)
    if interval in ("1d", "1w"):
        response["feed"] = yahoo_chart_feed(
            "split_adjusted" if actual_kind in LISTED_KINDS else "unknown"
        )
    else:
        response["feed"] = yahoo_chart_feed(
            extended=bool((extended and before is not None) or (coverage and coverage["extended"]))
        )
    floor = (
        FULL_HISTORY_START
        if interval in ("1d", "1w")
        else requested - int(STOCK_INTRADAY_SPANS[interval].total_seconds()) + 60
    )
    reached_floor = window[0] <= floor
    if interval in ("1d", "1w"):
        if full:
            complete = True
        elif type(first_trade) is int:
            first_day = session_date_of(first_trade, chart_listing.tz)
            if interval == "1w":
                first_day = first_day - timedelta(days=first_day.weekday())
            first_bar_ts = daily_bar_ts_ns(first_day) // NS_PER_SECOND
            complete = reached_floor or (bool(bars) and bars[0]["time"] <= first_bar_ts)
        else:
            complete = reached_floor
    else:
        complete = reached_floor
    response["complete"] = complete
    response["historyLimitDays"] = STOCK_HISTORY_LIMIT_DAYS.get(interval)
    if coverage is not None:
        response["sessionCoverage"] = coverage
    if open_bar is not None and (not bars or bars[-1]["time"] < open_bar["time"]):
        response["openBar"] = open_bar
    if include_schedule and before is None:
        schedule = await asyncio.to_thread(
            _session_schedule, symbol, listing, meta, venue, observed
        )
        if schedule is not None:
            response["sessionSchedule"] = schedule
    return response


def _merge_extended_daily(
    page: JsonObject,
    ext_page: JsonObject | None,
    listing: ChartListing,
    limit: int,
    *,
    full: bool = False,
) -> JsonObject:
    bars = list(page.get("bars") or [])
    target_limit = len(bars) if full else limit
    if not ext_page:
        page["bars"] = _indicators(bars, target_limit)
        return page
    ext_bars = list(ext_page.get("bars") or [])
    ext_open = ext_page.get("openBar")
    if isinstance(ext_open, dict) and (not ext_bars or ext_open["time"] > ext_bars[-1]["time"]):
        ext_bars.append(ext_open)
    if not ext_bars:
        page["bars"] = _indicators(bars, target_limit)
        return page

    latest_ext = ext_bars[-1]
    latest_phase = latest_ext.get("session")
    if latest_phase not in ("pre", "post", "overnight"):
        page["bars"] = _indicators(bars, target_limit)
        return page

    latest_day = session_date_of(latest_ext["time"], listing.tz)
    day_ts = daily_bar_ts_ns(latest_day) // NS_PER_SECOND
    day_bars = [b for b in ext_bars if session_date_of(b["time"], listing.tz) == latest_day]
    if not day_bars:
        page["bars"] = _indicators(bars, target_limit)
        return page

    day_open = day_bars[0]["open"]
    day_high = max(b["high"] for b in day_bars)
    day_low = min(b["low"] for b in day_bars)
    day_close = latest_ext["close"]
    day_sampled = latest_ext.get("sampledAt") or latest_ext["time"]
    vol_sum = sum(b["volume"] for b in day_bars if b.get("volume") is not None)
    day_vol = vol_sum if vol_sum > 0 else None

    if bars and day_ts == bars[-1]["time"]:
        last = dict(bars[-1])
        last["close"] = day_close
        last["high"] = max(last["high"], day_high)
        last["low"] = min(last["low"], day_low)
        if day_vol is not None:
            last["volume"] = max(last["volume"] or 0.0, day_vol)
        last["session"] = latest_phase
        last["sampledAt"] = day_sampled
        last["feed"] = yahoo_chart_feed(extended=True)
        page["bars"] = _indicators([*bars[:-1], last], target_limit)
    elif not bars or day_ts > bars[-1]["time"]:
        page["bars"] = _indicators(bars, target_limit)
        existing_open = page.get("openBar")
        if isinstance(existing_open, dict) and existing_open.get("time") == day_ts:
            merged_open = dict(existing_open)
            merged_open["high"] = max(merged_open["high"], day_high)
            merged_open["low"] = min(merged_open["low"], day_low)
            merged_open["close"] = day_close
            if day_vol is not None:
                merged_open["volume"] = max(merged_open.get("volume") or 0.0, day_vol)
            merged_open["session"] = latest_phase
            merged_open["sampledAt"] = day_sampled
            merged_open["sourceTimeNs"] = str(latest_ext["time"] * NS_PER_SECOND)
            merged_open["feed"] = yahoo_chart_feed(extended=True)
            page["openBar"] = merged_open
        else:
            page["openBar"] = {
                "time": day_ts,
                "startTime": day_bars[0]["time"],
                "endTime": day_bars[0]["time"] + DAY_SECONDS,
                "sampledAt": day_sampled,
                "sourceTimeNs": str(latest_ext["time"] * NS_PER_SECOND),
                "feed": yahoo_chart_feed(extended=True),
                "session": latest_phase,
                "open": day_open,
                "high": day_high,
                "low": day_low,
                "close": day_close,
                "volume": day_vol,
                "closed": False,
                "buyVolume": None,
                "sellVolume": None,
                "trades": None,
            }
    else:
        page["bars"] = _indicators(bars, target_limit)

    if ext_page.get("sessionCoverage") is not None:
        page["sessionCoverage"] = ext_page["sessionCoverage"]
    return page


async def stock_bars(
    market: MarketData,
    symbol: str,
    interval: str,
    limit: int,
    before: int | None,
    *,
    include_open: bool = False,
    extended: bool = False,
    full: bool = False,
) -> JsonObject:
    if interval not in BAR_SECONDS:
        raise ApiError(
            400, "invalid_interval", "Hisseler için desteklenen bir zaman aralığı seçin."
        )
    if not 1 <= limit <= PAGE_SIZE:
        raise ApiError(400, "invalid_limit", "Geçerli bir mum sayısı seçin.")
    selection = _selection(symbol)
    listing = selection[1]
    include_open = include_open and before is None
    full = full and before is None
    is_us_extended = listing is not None and bool(US_EXTENDED_VENUES & listing.mics)
    extended_daily = extended and interval == "1d" and before is None and is_us_extended
    extended_intraday = extended and interval not in ("1d", "1w") and is_us_extended

    async def load() -> JsonObject:
        if extended_daily and listing is not None:
            base_task = _load_bars(
                market.stock_chart,
                *selection,
                "1d",
                limit,
                None,
                include_open=include_open,
                extended=False,
                overnight_session=None,
                apply_indicators=False,
                full=full,
                include_schedule=True,
            )
            ext_task = stock_bars(
                market,
                selection[0],
                "1m",
                PAGE_SIZE,
                None,
                include_open=True,
                extended=True,
            )
            base_res, ext_res = await asyncio.gather(base_task, ext_task, return_exceptions=True)
            if isinstance(base_res, BaseException):
                raise base_res
            page: JsonObject = {**base_res, "bars": list(base_res["bars"])}
            if isinstance(ext_res, dict):
                _merge_extended_daily(page, ext_res, listing, limit, full=full)
            elif isinstance(ext_res, BaseException) and not isinstance(ext_res, ApiError):
                raise ext_res
            else:
                _merge_extended_daily(page, None, listing, limit, full=full)
            if page["venue"]:
                bars = page["bars"]
                latest = page.get("openBar") or (bars[-1] if bars else None)
                if latest is not None:
                    dates = await asyncio.to_thread(
                        _future_daily_sessions, page["venue"], latest["time"]
                    )
                    if dates:
                        page["futureSessions"] = dates
            return page

        page = await _load_bars(
            market.stock_chart,
            *selection,
            interval,
            limit,
            before,
            include_open=include_open,
            extended=extended_intraday,
            overnight_session=getattr(market, "session", None) if extended_intraday else None,
            apply_indicators=True,
            full=full,
            include_schedule=before is None,
        )
        if interval == "1d" and before is None and listing is not None and page["venue"]:
            bars = page["bars"]
            latest = page.get("openBar") or (bars[-1] if bars else None)
            if latest is not None:
                dates = await asyncio.to_thread(
                    _future_daily_sessions, page["venue"], latest["time"]
                )
                if dates:
                    page["futureSessions"] = dates
        return page

    ttl = (
        300
        if before is not None
        else (15 if extended_daily else 45 if interval not in ("1d", "1w") else 180)
    )
    if before is None and limit <= 10:
        if include_open:
            ttl = 8
        elif interval == "1m":
            ttl = 12
    return await market.cache.get(
        (
            "stock-bars",
            selection[0],
            interval,
            limit,
            before,
            include_open,
            extended_intraday or extended_daily,
            full,
        ),
        ttl,
        load,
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
        schedule = await asyncio.to_thread(
            _session_schedule, canonical, listing, meta, venue, observed
        )
        if schedule is not None:
            quote["sessionSchedule"] = schedule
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
        for instrument in SEARCH_CATALOG.values()
        if _matches(instrument, query)
    }
    symbol = query.upper().removeprefix(RAW_PREFIX.upper())
    has_direct_match = any(
        item["id"].upper() == symbol
        or item["label"].upper() == symbol
        or (item.get("name") or "").casefold().startswith(query)
        or item["label"].casefold().startswith(query)
        for item in matched.values()
    )
    if (
        not LISTING.fullmatch(symbol)
        or _known(symbol) is not None
        or (matched and (len(symbol) > 5 or has_direct_match))
    ):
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
            client = market.stock_chart
            timed_out = False
            results: list[JsonObject | BaseException] = []
            try:
                results = await asyncio.wait_for(
                    asyncio.gather(
                        *(
                            _load_bars(client, listing.symbol, listing, None, "1d", 1, None)
                            for listing in selections.values()
                        ),
                        return_exceptions=True,
                    ),
                    timeout=4.5,
                )
            except TimeoutError:
                timed_out = True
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
            if timed_out and not matched:
                # Raising prevents ResponseCache from pinning transient timeouts for 600s.
                raise ApiError(504, "upstream_timeout", "Sembol araması zamanında yanıt vermedi.")
            if not matched and results and all(isinstance(result, ApiError) for result in results):
                first_err = results[0]
                assert isinstance(first_err, ApiError)
                raise first_err
        return {"symbols": list(matched.values())}

    return await market.cache.get(("stock-symbols", query), 600, discover)


async def _daily_board(client: YahooChartClient, asset: str) -> JsonObject:
    results = await asyncio.gather(
        *(
            _load_bars(client, *_selection(instrument.id), "1d", 2, None)
            for instrument in BOARDS[asset]
        ),
        return_exceptions=True,
    )
    rows = []
    samples = []
    errors = []
    for result in results:
        if isinstance(result, ApiError):
            errors.append(result)
            continue
        if isinstance(result, BaseException):
            raise result
        if (obs := result.get("observedAt")) is not None:
            samples.append(obs)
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
                "volume": last["volume"],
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
            and math.isfinite(item.record.mark_price)
            and math.isfinite(item.record.strike)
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
            "bid": row.bid_px if row.bid_px is not None and math.isfinite(row.bid_px) else None,
            "ask": row.ask_px if row.ask_px is not None and math.isfinite(row.ask_px) else None,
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
    return await market.cache.get(
        ("asset-board", asset), 180, lambda: _daily_board(market.stock_chart, asset)
    )


@dataclass(frozen=True, slots=True)
class _TapeBar:
    ts_ns: int
    close: float
    volume: float


async def stock_depth(market: MarketData, symbol: str) -> JsonObject:
    """Poll the deepest available live book or last price for a listing."""
    canonical, listing, known = _selection(symbol)
    observed = now_ns() // NS_PER_SECOND
    if listing is None:
        return {
            "symbol": canonical,
            "source": SOURCE,
            "sourceLabel": SOURCE_LABELS.get(SOURCE, SOURCE),
            "observedAt": observed,
            "bids": [],
            "asks": [],
            "last": None,
            "prevClose": None,
            "lastKnown": None,
            "volume": None,
            "currency": known.info.currency if known else None,
            "tier": "last",
            "closed": True,
            "note": "Bu enstrüman için emir defteri yayınlanmıyor.",
        }

    async def load() -> JsonObject:
        live_listing = listing_of(canonical)
        try:
            live_listing = await asyncio.wait_for(
                market.live_feed.identify(live_listing), timeout=4.0
            )
        except (TimeoutError, ProviderError, MarketError, OSError):
            pass
        snapshot = None
        try:
            snapshot = await asyncio.wait_for(market.live_feed.poll(live_listing), timeout=8.0)
        except (TimeoutError, ProviderError, MarketError, OSError):
            snapshot = None

        if snapshot is None:
            fallback_currency = known.info.currency if known else None
            last_price = None
            prev_close = None
            stamp = now_ns() // NS_PER_SECOND
            try:
                quote = await stock_quote(market, canonical)
                q_price = quote.get("price")
                if isinstance(q_price, (int, float)) and math.isfinite(q_price) and q_price > 0:
                    last_price = q_price
                    q_chg = quote.get("change")
                    if (
                        isinstance(q_chg, (int, float))
                        and math.isfinite(q_chg)
                        and q_chg != -100
                        and quote.get("changeUnit", "%") == "%"
                    ):
                        prev_close = round(last_price / (1 + q_chg / 100), 6)
                fallback_currency = quote.get("currency") or fallback_currency
                stamp = quote.get("observedAt") or stamp
            except ApiError:
                pass
            return {
                "symbol": canonical,
                "source": SOURCE,
                "sourceLabel": SOURCE_LABELS.get(SOURCE, SOURCE),
                "observedAt": stamp,
                "bids": [],
                "asks": [],
                "last": last_price,
                "prevClose": prev_close,
                "lastKnown": last_price,
                "volume": None,
                "currency": fallback_currency,
                "tier": "last",
                "delaySeconds": None,
                "closed": True,
                "note": "Emir defteri şu anda yanıt vermedi.",
            }

        scale = 10 ** (snapshot.price_scale or 0)
        bids = [
            [round(level.price / scale, 6), level.size]
            for level in snapshot.bids
            if math.isfinite(level.price)
            and level.price > 0
            and level.size is not None
            and math.isfinite(level.size)
            and level.size > 0
        ]
        asks = [
            [round(level.price / scale, 6), level.size]
            for level in snapshot.asks
            if math.isfinite(level.price)
            and level.price > 0
            and level.size is not None
            and math.isfinite(level.size)
            and level.size > 0
        ]
        last = snapshot.last / scale if snapshot.last is not None else None
        if last is not None and not math.isfinite(last):
            last = None
        prev_close = snapshot.prev_close / scale if snapshot.prev_close is not None else None
        if prev_close is not None and not math.isfinite(prev_close):
            prev_close = None
        last_known = snapshot.last_known / scale if snapshot.last_known is not None else None
        if last_known is not None and not math.isfinite(last_known):
            last_known = None
        volume = (
            snapshot.volume
            if snapshot.volume is not None and math.isfinite(snapshot.volume)
            else None
        )
        closed = not bids and not asks
        note = "Seans dışı veya bu kaynakta aktif emir defteri yok." if closed else None
        return {
            "symbol": canonical,
            "source": snapshot.source,
            "sourceLabel": SOURCE_LABELS.get(snapshot.source, snapshot.source),
            "observedAt": snapshot.captured_ns // NS_PER_SECOND,
            "bids": bids,
            "asks": asks,
            "last": last,
            "prevClose": prev_close,
            "lastKnown": last_known,
            "volume": volume,
            "currency": snapshot.currency,
            "tier": snapshot.tier.value,
            "delaySeconds": snapshot.delay_s,
            "closed": closed,
            **({"note": note} if note else {}),
        }

    return await market.cache.get(("stock-depth", canonical), 10, load)


async def stock_orderflow(
    market: MarketData, symbol: str, *, interval: str = "1m", full: bool = False
) -> JsonObject:
    """Derive directional flow (tick-rule prints + cumulative delta) across intervals/history."""
    if interval not in BAR_SECONDS:
        raise ApiError(400, "invalid_interval", "Desteklenen bir zaman aralığı seçin.")
    canonical, _, known = _selection(symbol)

    async def load() -> JsonObject:
        currency = known.info.currency if known else None
        raw_bars: list[dict[str, Any]] = []
        try:
            page = await stock_bars(
                market,
                canonical,
                interval,
                PAGE_SIZE if full else 390,
                None,
                include_open=True,
                extended=False,
                full=full,
            )
            currency = page.get("currency") or currency
            raw_bars = list(page.get("bars") or [])
            open_bar = page.get("openBar")
            if isinstance(open_bar, dict) and (
                not raw_bars or open_bar["time"] > raw_bars[-1]["time"]
            ):
                raw_bars.append(open_bar)
        except ApiError as exc:
            if exc.code not in ("invalid_interval", "unsupported_symbol", "upstream_unavailable"):
                raise

        tape_bars: list[_TapeBar] = []
        prev_close: float | None = None
        delta_bars: list[JsonObject] = []
        if raw_bars:
            split_at = 0
            if not full and interval == "1m":
                for idx in range(1, len(raw_bars)):
                    if raw_bars[idx]["time"] - raw_bars[idx - 1]["time"] > 6 * 3600:
                        split_at = idx
                if split_at > 0:
                    prior_close = to_float(raw_bars[split_at - 1].get("close"))
                    if prior_close is not None and math.isfinite(prior_close) and prior_close > 0:
                        prev_close = prior_close
            raw_by_time: dict[int, JsonObject] = {}
            for item in raw_bars[split_at:]:
                close = to_float(item.get("close"))
                volume = to_float(item.get("volume"))
                stamp = item.get("time")
                if (
                    close is None
                    or not math.isfinite(close)
                    or close <= 0
                    or not isinstance(stamp, int)
                    or isinstance(stamp, bool)
                ):
                    continue
                vol = (
                    volume if volume is not None and math.isfinite(volume) and volume >= 0 else 0.0
                )
                raw_by_time[stamp] = item
                tape_bars.append(_TapeBar(ts_ns=stamp * NS_PER_SECOND, close=close, volume=vol))

            prints = bar_prints(tape_bars, prev_close=prev_close)
            cumulative = 0.0
            for bar_print in prints:
                bar_time = bar_print.ts_ns // NS_PER_SECOND
                raw_item = raw_by_time.get(bar_time) or {}
                buy_v = bar_print.size if bar_print.side.value == "buy" else 0.0
                sell_v = bar_print.size if bar_print.side.value == "sell" else 0.0
                unk_v = bar_print.size if bar_print.side.value not in ("buy", "sell") else 0.0
                delta_v = buy_v - sell_v
                cumulative += delta_v
                delta_bars.append(
                    {
                        "time": bar_time,
                        "open": to_float(raw_item.get("open")) or bar_print.price,
                        "high": to_float(raw_item.get("high")) or bar_print.price,
                        "low": to_float(raw_item.get("low")) or bar_print.price,
                        "close": bar_print.price,
                        "buy": buy_v,
                        "sell": sell_v,
                        "unknown": unk_v,
                        "delta": delta_v,
                        "volume": bar_print.size,
                        "cumulativeDelta": cumulative,
                    }
                )
        else:
            prints = []

        trades = [
            {
                "id": f"bar-{item.ts_ns}",
                "time": item.ts_ns / NS_PER_SECOND,
                "sourceTimeNs": str(item.ts_ns),
                "price": item.price,
                "amount": item.size,
                "side": item.side.value,
            }
            for item in (prints[-8000:] if len(prints) > 8000 else prints)
        ]

        range_profile: list[list[float]] = []
        if not trades:
            try:
                daily = await stock_bars(market, canonical, "1d", 2, None)
                currency = daily.get("currency") or currency
                daily_bars = daily.get("bars") or []
                latest = daily_bars[-1] if daily_bars else None
                if isinstance(latest, dict):
                    hi = to_float(latest.get("high"))
                    lo = to_float(latest.get("low"))
                    cl = to_float(latest.get("close"))
                    daily_vol = to_float(latest.get("volume"))
                    if (
                        hi is not None
                        and lo is not None
                        and cl is not None
                        and daily_vol is not None
                        and min(hi, lo, cl, daily_vol) > 0
                    ):
                        is_forex = known is not None and known.info.kind == "forex"
                        min_tick = 1e-4 if is_forex else 0.01
                        tick = max((hi - lo) / 24.0, min_tick) if hi > lo else min_tick
                        range_profile = [
                            [p, v]
                            for p, v in session_range_profile(
                                high=hi, low=lo, close=cl, volume=daily_vol, tick=tick
                            )
                        ]
            except ApiError:
                pass

        basis = "minute_bar_print" if trades else "session_range_profile"
        interval_tag = "1 dk" if interval == "1m" else interval
        source_label = (
            f"Türetilmiş akış · {interval_tag} bar (tick kuralı)"
            if trades
            else "Seans aralığı profili (tahmini)"
        )
        return {
            "symbol": canonical,
            "source": SOURCE,
            "sourceLabel": source_label,
            "basis": basis,
            "interval": interval,
            "barSeconds": BAR_SECONDS[interval],
            "full": full,
            "derived": True,
            "currency": currency,
            "observedAt": now_ns() // NS_PER_SECOND,
            "firstAt": delta_bars[0]["time"] if delta_bars else None,
            "lastAt": delta_bars[-1]["time"] if delta_bars else None,
            "trades": trades,
            "deltaBars": delta_bars,
            "rangeProfile": range_profile,
        }

    ttl = 90 if interval in ("1d", "1w") else 20
    return await market.cache.get(("stock-orderflow", canonical, interval, full), ttl, load)
