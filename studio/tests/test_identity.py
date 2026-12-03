"""Feed identities and timestamps survive Studio's provider projections."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import aiohttp
import pytest
from studio.equity_live import stock_event
from studio.identity import binance_spot_feed
from studio.market import MarketData, Symbol

from crocodile.core.schema.enums import AssetClass, Side
from crocodile.core.schema.records import Quote, Trade


async def test_binance_rest_bars_and_ticker_share_spot_stream_identity(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    opened_ms = 1_795_455_600_000

    async def fake_request(endpoint: str, params: dict[str, Any]) -> Any:
        if endpoint == "klines":
            return [
                [
                    opened_ms,
                    "90",
                    "110",
                    "87",
                    "101",
                    "4",
                    opened_ms + 59_999,
                    "400",
                    3,
                    "3",
                    "300",
                    "0",
                ]
            ]
        assert endpoint == "ticker/24hr"
        return [
            {
                "symbol": "BTCUSDT",
                "lastPrice": "101",
                "priceChangePercent": "1",
                "highPrice": "110",
                "lowPrice": "87",
                "volume": "4",
                "quoteVolume": "400",
                "closeTime": opened_ms + 59_999,
            }
        ]

    async def catalog() -> dict[str, Symbol]:
        return {"BTCUSDT": Symbol("binance:BTCUSDT", "BTC/USDT", "Binance", "crypto", "USDT")}

    async with aiohttp.ClientSession() as session:
        market = MarketData(session, tmp_path)
        monkeypatch.setattr(market, "_get", fake_request)
        monkeypatch.setattr(market, "_spot_catalog", catalog)
        try:
            bars = await market.bars("binance:BTCUSDT", "1m", 5, "live", None)
            ticker = (await market.overview())["rows"][0]
        finally:
            await market.close()

    assert bars["bars"][0]["sourceTimeNs"] == str(opened_ms * 1_000_000)
    assert (
        bars["feed"]
        == ticker["feed"]
        == {
            "id": "binance:spot",
            "provider": "binance",
            "scope": "spot",
            "transport": "poll",
            "session": "continuous",
            "adjustment": "raw",
        }
    )
    assert bars["feed"]["id"] == binance_spot_feed("stream")["id"]
    assert "sourceTimeNs" not in ticker  # Rolling ticker closeTime is not a trade stamp.


def test_alpaca_execution_and_quote_preserve_nanos_and_entitled_scope() -> None:
    stamp = 1_795_455_601_123_456_789
    execution = stock_event(
        Trade(
            source="alpaca",
            symbol="NVDA",
            symbol_raw="NVDA",
            source_ts=stamp,
            local_ts=stamp + 2_000_000,
            asset_class=AssetClass.EQUITY,
            id="9",
            price=101.5,
            amount=3,
            side=Side.UNKNOWN,
        ),
        "iex",
    )
    quote = stock_event(
        Quote(
            source="alpaca",
            symbol="NVDA",
            symbol_raw="NVDA",
            source_ts=stamp,
            local_ts=stamp + 2_000_000,
            asset_class=AssetClass.EQUITY,
            bid_px=101,
            bid_sz=10,
            ask_px=102,
            ask_sz=10,
        ),
        "sip",
    )

    assert execution is not None and quote is not None
    assert execution["sourceTimeNs"] == quote["sourceTimeNs"] == str(stamp)
    assert execution["time"] == quote["time"] == stamp // 1_000_000
    assert execution["feed"] == {
        "id": "alpaca:iex",
        "provider": "alpaca",
        "scope": "iex",
        "transport": "stream",
        "session": "unknown",
        "adjustment": "raw",
    }
    assert quote["feed"]["id"] == "alpaca:sip"
