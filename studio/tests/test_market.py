"""Unit and DuckDB archive tests for Studio's MarketData client and ResponseCache."""

from __future__ import annotations

import asyncio
import logging
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock

import aiohttp
import polars as pl
import pytest
from aiohttp import web
from studio import market as market_mod
from studio.market import (
    ApiError,
    MarketData,
    ResponseCache,
    has_lake_bars,
    lake_bars,
    lake_symbols,
)


def _write_ohlcv_part(root: Path, rows: dict[str, list[Any]], part: str = "part-0.parquet") -> None:
    target = root / "source=binance" / "channel=ohlcv" / "date=2026-11-20" / "bucket=0" / part
    target.parent.mkdir(parents=True, exist_ok=True)
    pl.DataFrame(rows).write_parquet(target)


@pytest.mark.asyncio
async def test_response_cache_ttl_lru_busy_close_and_logging(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    now = 100.0
    monkeypatch.setattr(market_mod, "monotonic", lambda: now)
    cache = ResponseCache()
    calls = 0

    async def loader() -> int:
        nonlocal calls
        calls += 1
        return calls

    assert await cache.get(("k1",), 10, loader) == 1
    assert await cache.get(("k1",), 10, loader) == 1  # cache hit
    now = 111.0
    assert await cache.get(("k1",), 10, loader) == 2  # expired

    # Fill > 128 entries to trigger LRU eviction
    for idx in range(130):
        await cache.get(("evict", idx), 60, loader)
    assert len(cache._values) == 128

    # Pending cap >= 32 raises 503 busy; close() cancels pending tasks
    gate = asyncio.Event()

    async def slow() -> int:
        await gate.wait()
        return 99

    pending_tasks = [asyncio.create_task(cache.get(("slow", i), 5, slow)) for i in range(32)]
    await asyncio.sleep(0)
    with pytest.raises(ApiError) as busy_err:
        await cache.get(("slow", 99), 5, slow)
    assert busy_err.value.code == "busy"
    await cache.close()
    await asyncio.gather(*pending_tasks, return_exceptions=True)

    # _consume_exception logs unexpected non-ApiError exceptions
    async def boom() -> int:
        raise RuntimeError("boom")

    with caplog.at_level(logging.WARNING, logger="studio.market"):
        with pytest.raises(RuntimeError):
            await cache.get(("boom",), 5, boom)
    assert any("Cached Studio request failed" in rec.message for rec in caplog.records)


@pytest.mark.asyncio
async def test_market_get_handles_rate_limits_errors_and_server_date(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    mode = "ok"
    retry_after = "500"
    server_dt = (datetime.now(UTC) - timedelta(seconds=10)).strftime("%a, %d %b %Y %H:%M:%S GMT")

    async def handler(request: web.Request) -> web.Response:
        if mode == "429_num":
            return web.Response(status=429, headers={"Retry-After": retry_after}, text="limit")
        if mode == "418_date":
            future = (datetime.now(UTC) + timedelta(days=5)).strftime("%a, %d %b %Y %H:%M:%S GMT")
            return web.Response(status=418, headers={"Retry-After": future}, text="ban")
        if mode == "400_unknown":
            return web.json_response({"code": -1121, "msg": "Invalid symbol"}, status=400)
        if mode == "500":
            return web.Response(status=500, text="err")
        if mode == "timeout":
            await asyncio.sleep(0.2)
            return web.json_response([])
        return web.json_response([1, 2], headers={"Date": server_dt})

    app = web.Application()
    app.router.add_get("/{tail:.*}", handler)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    monkeypatch.setattr(market_mod, "BINANCE", f"http://127.0.0.1:{runner.addresses[0][1]}")
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=0.1)) as session:
            m = MarketData(session, tmp_path)
            try:
                assert await m._get("klines", {}) == [1, 2]
                assert m._last_server_ms is not None

                mode = "429_num"
                with pytest.raises(ApiError) as r429:
                    await m._get("klines", {})
                assert r429.value.status == 429
                # Clamped from 500 -> 300 max
                assert r429.value.retry_after == 300

                # Cooldown short-circuit raises immediately
                with pytest.raises(ApiError) as short_err:
                    await m._get("klines", {})
                assert short_err.value.code == "rate_limit"

                m._spot_cooldown = 0.0
                mode = "418_date"
                with pytest.raises(ApiError) as r418:
                    await m._get("klines", {})
                assert r418.value.retry_after == 300

                m._spot_cooldown = 0.0
                mode = "400_unknown"
                with pytest.raises(ApiError) as r404:
                    await m._get("klines", {})
                assert r404.value.status == 404

                mode = "500"
                with pytest.raises(ApiError) as r502:
                    await m._get("klines", {})
                assert r502.value.status == 502

                mode = "timeout"
                with pytest.raises(ApiError) as r504:
                    await m._get("klines", {})
                assert r504.value.status == 504
            finally:
                await m.close()
    finally:
        await runner.cleanup()


@pytest.mark.asyncio
async def test_spot_catalog_symbols_depth_orderflow_and_spot_bars(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with aiohttp.ClientSession() as session:
        m = MarketData(session, tmp_path)
        try:
            # Default empty live search returns WATCHLIST
            empty_live = await m.symbols("live", "")
            assert len(empty_live["symbols"]) == len(market_mod.WATCHLIST)

            async def fake_get(endpoint: str, params: dict[str, Any]) -> Any:
                if endpoint == "exchangeInfo":
                    return {
                        "symbols": [
                            {
                                "symbol": "SOLUSDT",
                                "baseAsset": "SOL",
                                "quoteAsset": "USDT",
                                "status": "TRADING",
                                "isSpotTradingAllowed": True,
                            },
                            {
                                "symbol": "BADBTC",
                                "baseAsset": "BAD",
                                "quoteAsset": "BTC",
                                "status": "TRADING",
                                "isSpotTradingAllowed": True,
                            },
                        ]
                    }
                if endpoint == "depth":
                    return {
                        "lastUpdateId": 10,
                        "bids": [["100.0", "2.0"], ["0", "5.0"], ["99.0", "1.0"]],
                        "asks": [["101.0", "3.0"], ["102.0", "nan"]],
                    }
                if endpoint == "aggTrades":
                    return [
                        {"a": 2, "p": "101.0", "q": "0.5", "T": 1_700_000_002_000, "m": True},
                        {"a": 1, "p": "100.0", "q": "1.5", "T": 1_700_000_001_000, "m": False},
                    ]
                if endpoint == "klines":
                    # Row 0 valid; Row 1 non-positive low filtered by OHLC invariant
                    return [
                        [
                            1_700_000_000_000,
                            "100",
                            "105",
                            "99",
                            "104",
                            "10",
                            1_700_000_059_999,
                            "0",
                            5,
                            "6",
                        ],
                        [
                            1_700_000_060_000,
                            "100",
                            "105",
                            "0",
                            "104",
                            "10",
                            1_700_000_119_999,
                            "0",
                            5,
                            "6",
                        ],
                    ]
                if endpoint == "ticker/24hr":
                    return [
                        {
                            "symbol": "SOLUSDT",
                            "lastPrice": "150",
                            "priceChangePercent": "2.5",
                            "highPrice": "155",
                            "lowPrice": "140",
                            "volume": "1000",
                            "quoteVolume": "150000",
                        }
                    ]
                raise AssertionError(endpoint)

            monkeypatch.setattr(m, "_get", fake_get)
            # Server time 1_700_000_010_000 is before first bar end -> closed=False
            monkeypatch.setattr(
                market_mod,
                "now_ns",
                lambda: 1_700_000_070 * market_mod.NS_PER_SECOND,
            )

            live_search = await m.symbols("live", "sol")
            assert [s["id"] for s in live_search["symbols"]] == ["binance:SOLUSDT"]

            depth = await m.depth("binance:SOLUSDT")
            assert depth["bids"] == [(100.0, 2.0), (99.0, 1.0)]
            assert depth["asks"] == [(101.0, 3.0)]

            flow = await m.orderflow("binance:SOLUSDT")
            assert flow["firstAt"] == 1_700_000_001.0
            assert flow["lastAt"] == 1_700_000_002.0
            assert len(flow["trades"]) == 2

            ov = await m.overview()
            assert [r["id"] for r in ov["rows"]] == ["binance:SOLUSDT"]

            bars_rec = await m.bars("binance:SOLUSDT", "1m", 10, "live", None, reconcile=True)
            assert len(bars_rec["bars"]) == 1

            # Catalog failure triggers cooldown and falls back to WATCHLIST
            m.cache._values.clear()
            monkeypatch.setattr(
                m, "_get", AsyncMock(side_effect=ApiError(502, "upstream_error", "down"))
            )
            fallback = await m.symbols("live", "btc")
            assert any(s["id"] == "binance:BTCUSDT" for s in fallback["symbols"])
            assert m._catalog_cooldown > 0

            # Invalid responses -> 502
            monkeypatch.setattr(m, "_get", AsyncMock(return_value={"bad": True}))
            m.cache._values.clear()
            with pytest.raises(ApiError) as bad_d:
                await m.depth("binance:SOLUSDT")
            assert bad_d.value.code == "invalid_upstream"
            with pytest.raises(ApiError) as bad_f:
                await m.orderflow("binance:SOLUSDT")
            assert bad_f.value.code == "invalid_upstream"
            with pytest.raises(ApiError) as bad_k:
                await m._spot_bars("SOLUSDT", "1m", 10, None)
            assert bad_k.value.code == "invalid_upstream"
        finally:
            await m.close()


def test_duckdb_lake_bars_symbols_and_post_scale_overflow_filtering(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert has_lake_bars(tmp_path / "missing") is False
    assert lake_symbols(tmp_path / "missing", "") == []
    assert lake_bars(tmp_path, "binance:BTCUSDT", "1h", 10, None)["bars"] == []

    base_ns = 1_795_132_800 * market_mod.NS_PER_SECOND
    _write_ohlcv_part(
        tmp_path,
        {
            "source": ["binance", "binance"],
            "symbol": ["binance:BTCUSDT", "binance:OVERFLOWUSDT"],
            "symbol_raw": ["BTCUSDT", "OVERFLOWUSDT"],
            "interval": ["1h", "1h"],
            "asset_class": ["crypto", "crypto"],
            "currency": ["USDT", "USDT"],
            "source_ts": [base_ns, base_ns],
            "local_ts": [base_ns + 1_000, base_ns + 1_000],
            "price_scale": [0, -18],
            "open": [90000.0, 1e300],
            "high": [90500.0, 1e300],
            "low": [89900.0, 1e300],
            "close": [90200.0, 1e300],
            "volume": [12.0, 1.0],
            "buy_volume": [0.0, 1.0],
            "sell_volume": [0.0, 0.0],
            "trades": [5, 1],
            "prov": ["native", "native"],
            "is_synthetic": [False, False],
        },
    )
    assert has_lake_bars(tmp_path) is True
    syms = lake_symbols(tmp_path, "")
    # Overflow row (1e300 / 10^-18 -> inf) must be filtered out post-division
    assert [s["id"] for s in syms] == ["binance:BTCUSDT"]

    page = lake_bars(tmp_path, "binance:BTCUSDT", "1h", 10, None)
    assert len(page["bars"]) == 1
    bar = page["bars"][0]
    assert bar["close"] == 90200.0
    # Zero buy/sell side-split coerced to None
    assert bar["buyVolume"] is None
    assert bar["sellVolume"] is None

    # DuckDB error wrapping on lake helpers
    import duckdb

    def fail_catalog(*_a: object, **_kw: object) -> object:
        raise duckdb.IOException("db err")

    monkeypatch.setattr("studio.market.Catalog", fail_catalog)
    assert has_lake_bars(tmp_path) is False
    with pytest.raises(ApiError) as sym_err:
        lake_symbols(tmp_path, "")
    assert sym_err.value.status == 503
    with pytest.raises(ApiError) as db_err:
        lake_bars(tmp_path, "binance:BTCUSDT", "1h", 10, None)
    assert db_err.value.status == 503


@pytest.mark.asyncio
async def test_binance_and_lake_full_history_pagination(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(market_mod, "PAGE_SIZE", 2)
    t0 = 1_700_000_000_000
    day_ms = 86_400_000

    def kline(ts_ms: int, close: float) -> list[Any]:
        return [ts_ms, "100", "105", "99", str(close), "10", ts_ms + day_ms - 1, "0", 2, "5"]

    calls: list[dict[str, Any]] = []

    async def fake_get(endpoint: str, params: dict[str, Any]) -> Any:
        assert endpoint == "klines"
        calls.append(dict(params))
        if "endTime" not in params:
            return [kline(t0 + 2 * day_ms, 102.0), kline(t0 + 3 * day_ms, 103.0)]
        return [kline(t0 + day_ms, 101.0)]

    async with aiohttp.ClientSession() as session:
        m = MarketData(session, tmp_path)
        monkeypatch.setattr(m, "_get", fake_get)
        monkeypatch.setattr(market_mod, "now_ns", lambda: (t0 // 1000 + 5 * 86400) * 1_000_000_000)
        try:
            full_1d = await m.bars("binance:BTCUSDT", "1d", 10, "live", None, full=True)
            assert len(calls) == 2
            assert [b["time"] for b in full_1d["bars"]] == [
                t0 // 1000 + 86400,
                t0 // 1000 + 2 * 86400,
                t0 // 1000 + 3 * 86400,
            ]
            assert full_1d["complete"] is True
            assert full_1d["feed"]["id"] == "binance:spot"

            # Reconcile bypasses full cache cleanly
            rec = await m.bars("binance:BTCUSDT", "1d", 10, "live", None, reconcile=True, full=True)
            assert len(rec["bars"]) == 3

            # Regular non-full 1h path sets complete=True when fewer rows than requested return
            calls.clear()
            short_1h = await m.bars("binance:BTCUSDT", "1h", 10, "live", None, full=False)
            assert short_1h["complete"] is False  # len(data) == 2 == min(PAGE_SIZE=2, 10+160)
        finally:
            await m.close()

    # Lake full=True returns all rows when <= MAX_FULL_BARS and caps with complete=False above it
    monkeypatch.setattr(market_mod, "MAX_FULL_BARS", 3)
    base_ns = 1_795_132_800 * market_mod.NS_PER_SECOND
    lake_dir = tmp_path / "lake_full"
    _write_ohlcv_part(
        lake_dir,
        {
            "source": ["binance"] * 4,
            "symbol": ["binance:BTCUSDT"] * 4,
            "symbol_raw": ["BTCUSDT"] * 4,
            "interval": ["1d"] * 4,
            "asset_class": ["crypto"] * 4,
            "currency": ["USDT"] * 4,
            "source_ts": [base_ns + i * 86400 * market_mod.NS_PER_SECOND for i in range(4)],
            "local_ts": [base_ns + (i * 86400 + 5) * market_mod.NS_PER_SECOND for i in range(4)],
            "price_scale": [0] * 4,
            "open": [100.0] * 4,
            "high": [105.0] * 4,
            "low": [99.0] * 4,
            "close": [101.0 + i for i in range(4)],
            "volume": [10.0] * 4,
            "buy_volume": [6.0] * 4,
            "sell_volume": [4.0] * 4,
            "trades": [5] * 4,
            "prov": ["native"] * 4,
            "is_synthetic": [False] * 4,
        },
    )
    capped = lake_bars(lake_dir, "binance:BTCUSDT", "1d", 2, None, full=True)
    assert len(capped["bars"]) == 3
    assert capped["complete"] is False

    monkeypatch.setattr(market_mod, "MAX_FULL_BARS", 10)
    uncapped = lake_bars(lake_dir, "binance:BTCUSDT", "1d", 2, None, full=True)
    assert len(uncapped["bars"]) == 4
    assert uncapped["complete"] is True

    # Spot 1d parallel backwards wave when PAGE_SIZE >= 100 merges and deduplicates ascending bars
    monkeypatch.setattr(market_mod, "PAGE_SIZE", 100)
    end_day_s = 1_800_000_000
    async with aiohttp.ClientSession() as session:
        wave_calls: list[dict[str, Any]] = []

        async def wave_get(url: str, params: dict[str, Any] | None = None) -> list[list[Any]]:
            assert params is not None
            wave_calls.append(dict(params))
            end_raw = params.get("endTime")
            end_s = int(end_raw) // 1000 if end_raw is not None else end_day_s
            if end_s >= end_day_s - 5 * 86400:
                start_idx = -100
                count = 100
            elif end_s >= end_day_s - 205 * 86400:
                start_idx = -200
                count = 100
            elif end_s >= end_day_s - 405 * 86400:
                start_idx = -215
                count = 15
            else:
                return []
            return [
                kline((end_day_s + (start_idx + i) * 86400) * 1000, 102.0) for i in range(count)
            ]

        m_wave = MarketData(session, tmp_path)
        monkeypatch.setattr(m_wave, "_get", wave_get)
        monkeypatch.setattr(market_mod, "now_ns", lambda: (end_day_s + 86400) * 1_000_000_000)
        try:
            wave_res = await m_wave.bars("binance:BTCUSDT", "1d", 10, "live", None, full=True)
            assert len(wave_res["bars"]) >= 200
            assert wave_res["complete"] is True
            assert len(wave_calls) >= 4
        finally:
            await m_wave.close()
