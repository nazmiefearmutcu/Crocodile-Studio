"""History-window regressions for Strategy Studio."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock

import duckdb
import pytest
from studio.alert_service import _lake_bounds
from studio.backtest import BacktestSettings, parse_settings
from studio.market import ApiError, _lake_page
from studio.strategy_data import TestWindow as StrategyWindow
from studio.strategy_data import _evaluate, _parse_window, _spot_history, run_strategy


def _settings() -> BacktestSettings:
    return parse_settings(
        {
            "initialCapital": 10000,
            "allocationPct": 100,
            "feePct": 0,
            "slippagePct": 0,
            "stopPct": 0,
            "takePct": 0,
            "maxBars": 0,
            "closeAtEnd": True,
            "entry": {
                "match": "all",
                "conditions": [{"field": "close", "operator": "gt", "target": 0}],
            },
            "exit": {
                "match": "all",
                "conditions": [{"field": "close", "operator": "lt", "target": 0}],
            },
        }
    )


def _bar(timestamp: int, observed: int) -> dict[str, Any]:
    return {
        "time": timestamp,
        "open": 100.0,
        "high": 101.0,
        "low": 98.0,
        "close": 99.5,
        "volume": 20.0,
        "sampledAt": observed,
    }


@pytest.mark.asyncio
async def test_short_spot_page_keeps_the_previous_cursor() -> None:
    fake = cast(
        Any,
        SimpleNamespace(
            bars=AsyncMock(
                side_effect=[
                    {"source": "binance", "bars": [_bar(320000, 330000), _bar(320060, 330000)]},
                    {"source": "binance", "bars": [_bar(290000, 330000)]},
                ]
            )
        ),
    )
    window = StrategyWindow("live", "binance:BTCUSDT", "1m", 300000, 350000, None)
    result = await _spot_history(fake, window)
    assert [bar["time"] for bar in result["bars"]] == [290000, 320000, 320060]
    assert fake.bars.await_args_list[1].args[-1] == 320000


def test_daily_equity_uses_actual_open_for_membership_and_execution() -> None:
    midnight = int(datetime(2026, 11, 10, tzinfo=UTC).timestamp())
    window = StrategyWindow("lake", "AAPL@XNAS", "1d", midnight + 36000, midnight + 2 * 86400, None)
    page: dict[str, Any] = {
        "source": "yahoo_chart",
        "currency": "USD",
        "kind": "equity",
        "symbol": "AAPL@XNAS",
        "bars": [
            _bar(midnight - 86400, midnight),
            _bar(midnight, midnight + 86000),
            _bar(midnight + 86400, midnight + 2 * 86400),
        ],
    }
    result = _evaluate(page, window, _settings(), midnight + 2 * 86400)
    run = result["runs"][0]
    assert run["bars"] == 2
    assert run["firstAt"] == midnight + 52200
    trade = run["result"]["trades"][0]
    assert trade["entrySignalTime"] == midnight + 52200
    assert trade["entryTime"] == midnight + 86400 + 52200


def test_archive_overlap_is_rejected_before_any_simulation() -> None:
    window = StrategyWindow("lake", "deribit:BTC", "1m", 60, 300, None)
    page: dict[str, Any] = {
        "source": "deribit",
        "currency": None,
        "kind": "crypto",
        "symbol": "deribit:BTC",
        "bars": [_bar(60, 300), _bar(90, 300), _bar(150, 300)],
    }
    with pytest.raises(ApiError) as failure:
        _evaluate(page, window, _settings(), 300)
    assert failure.value.code == "overlapping_bars"


def test_strategy_source_is_chosen_at_requested_end() -> None:
    connection = duckdb.connect()
    catalog: Any = SimpleNamespace(connection=connection)
    relation = """
        SELECT source, 'M' AS symbol, '1m' AS interval, 'M' AS symbol_raw, 'equity' AS asset_class,
               'USD' AS currency, bar_ns, 600000000000 AS local_ts, 0 AS price_scale,
               1.0 AS open, 1.0 AS high, 1.0 AS low, 1.0 AS close, 0.0 AS volume,
               NULL::DOUBLE AS buy_volume, NULL::DOUBLE AS sell_volume, NULL::INTEGER AS trades
        FROM (VALUES ('a', 180000000000), ('a', 120000000000),
                     ('z', 0), ('z', 60000000000)) t(source, bar_ns)
    """
    try:
        anchored = _lake_page(
            catalog,
            relation,
            "M",
            "1m",
            10,
            150,
            source_eligible=lambda bar, _: bar["time"] + 60 <= min(150, bar["sampledAt"]),
        )
        assert [row["time"] for row in anchored] == [60, 0]
        assert {row["source"] for row in anchored} == {"z"}
        chart = _lake_page(catalog, relation, "M", "1m", 10, 150)
        assert chart[0]["source"] == "a"
        assert chart[0]["time"] == 120
    finally:
        connection.close()


def test_parse_window_validation_and_bounds() -> None:
    valid = _parse_window(
        {"mode": "live", "symbol": "binance:BTCUSDT", "interval": "1w", "start": 0, "end": 604800},
        1_000_000,
    )
    assert valid.interval == "1w"
    for payload, code in [
        ("not-dict", "invalid_test"),
        (
            {"mode": "bad", "symbol": "BTC", "interval": "1m", "start": 0, "end": 120},
            "invalid_symbol",
        ),
        (
            {"mode": "stock", "symbol": "\x00BAD", "interval": "1m", "start": 0, "end": 120},
            "invalid_symbol",
        ),
        (
            {"mode": "stock", "symbol": "AAPL", "interval": "bad", "start": 0, "end": 120},
            "invalid_interval",
        ),
        (
            {"mode": "stock", "symbol": "AAPL", "interval": "1m", "start": True, "end": 120},
            "invalid_window",
        ),
        (
            {
                "mode": "stock",
                "symbol": "AAPL",
                "interval": "1m",
                "start": 0,
                "end": 120,
                "splitAt": 120,
            },
            "invalid_split",
        ),
        (
            {
                "mode": "live",
                "symbol": "binance:BTCUSDT",
                "interval": "1m",
                "start": 0,
                "end": 1_000_000,
            },
            "test_too_large",
        ),
    ]:
        with pytest.raises(ApiError) as err:
            _parse_window(payload, 2_000_000)
        assert err.value.code == code


@pytest.mark.asyncio
async def test_spot_history_stock_warmup_across_gaps_and_error_guards() -> None:
    # Stock 1m across weekend gap needs >= 160 actual prior bars, not calendar-time cutoff
    prior_batch_recent = [_bar(500_000 - (i + 1) * 60, 600_000) for i in reversed(range(90))]
    prior_batch_older = [_bar(200_000 - (i + 1) * 60, 600_000) for i in reversed(range(80))]
    in_window = [_bar(500_000, 600_000), _bar(500_060, 600_000)]
    fake = cast(
        Any,
        SimpleNamespace(
            bars=AsyncMock(
                side_effect=[
                    {"source": "yahoo", "bars": prior_batch_recent + in_window},
                    {"source": "yahoo", "bars": prior_batch_older},
                ]
            )
        ),
    )
    window = StrategyWindow("stock", "AAPL", "1m", 500_000, 500_120, None)
    res = await _spot_history(fake, window)
    assert len([b for b in res["bars"] if b["time"] < 500_000]) == 170
    assert fake.bars.await_count == 2

    # source_changed -> 409
    changed = cast(
        Any,
        SimpleNamespace(
            bars=AsyncMock(
                side_effect=[
                    {"source": "a", "bars": [_bar(200, 300)]},
                    {"source": "b", "bars": [_bar(100, 300)]},
                ]
            )
        ),
    )
    with pytest.raises(ApiError) as e1:
        await _spot_history(
            changed, StrategyWindow("live", "binance:BTCUSDT", "1m", 150, 260, None)
        )
    assert e1.value.code == "source_changed"

    # invalid_history (cursor does not advance)
    stalled = cast(
        Any, SimpleNamespace(bars=AsyncMock(return_value={"source": "a", "bars": [_bar(300, 300)]}))
    )
    with pytest.raises(ApiError) as e2:
        await _spot_history(
            stalled, StrategyWindow("live", "binance:BTCUSDT", "1m", 100, 260, None)
        )
    assert e2.value.code == "invalid_history"

    # empty batch exits cleanly; > MAX_PAGES raises incomplete_history
    empty_provider = cast(
        Any, SimpleNamespace(bars=AsyncMock(return_value={"source": "a", "bars": []}))
    )
    empty_res = await _spot_history(
        empty_provider, StrategyWindow("stock", "AAPL", "1m", 100, 260, None)
    )
    assert empty_res["bars"] == []

    async def endless_pages(
        sym: str, interval: str, size: int, mode: str, before: int
    ) -> dict[str, Any]:
        return {"source": "yahoo", "bars": [_bar(before - 60, before + 60)]}

    with pytest.raises(ApiError) as e3:
        await _spot_history(
            cast(Any, SimpleNamespace(bars=endless_pages)),
            StrategyWindow("stock", "AAPL", "1m", 1_000_000, 1_000_120, None),
        )
    assert e3.value.code == "incomplete_history"


def test_split_execution_fx_annualization_and_dotted_etf_lake_bounds() -> None:
    # SPY (kind='etf') and BRK.B (dotted USD ticker) resolve NYSE session close
    midnight = int(datetime(2026, 11, 20, tzinfo=UTC).timestamp())
    for sym, kind in [("SPY", "etf"), ("BRK.B", "equity")]:
        opened, closed = _lake_bounds(
            {"time": midnight}, {"symbol": sym, "currency": "USD", "kind": kind}, 86400
        )
        assert closed - opened < 86400

    # Split research/validation + FX (24h, not 6.5h equity) + invalid OHLC rejection counting
    bars = [
        {**_bar(0, 100000), "closed": True},
        {**_bar(3600, 100000), "closed": True},
        {**_bar(7200, 100000), "open": -1.0, "closed": True},
        {**_bar(10800, 100000), "closed": True},
        {**_bar(14400, 100000), "closed": True},
        {**_bar(18000, 100000), "closed": True},
        {**_bar(21600, 100000), "closed": True},
    ]
    page = {"source": "yahoo", "currency": "USD", "kind": "fx", "symbol": "EURUSD=X", "bars": bars}
    window = StrategyWindow("stock", "EURUSD=X", "1h", 0, 7 * 3600, 3 * 3600)
    out = _evaluate(page, window, _settings(), 100_000)
    assert [r["label"] for r in out["runs"]] == ["research", "validation"]
    assert out["scope"]["rejectedBars"] == 1
    assert out["scope"]["dataSha256"]

    # 1w live run covers Thursday-anchored _market_slots and no_test_history (< 2 bars)
    thu_bars = [{**_bar(4 * 86400 + i * 604800, 1_000_000), "closed": True} for i in range(3)]
    w_res = _evaluate(
        {
            "source": "binance",
            "currency": "USDT",
            "kind": "crypto",
            "symbol": "binance:BTCUSDT",
            "bars": thu_bars,
        },
        StrategyWindow("live", "binance:BTCUSDT", "1w", 4 * 86400, 4 * 86400 + 3 * 604800, None),
        _settings(),
        3_000_000,
    )
    assert w_res["runs"][0]["missingBars"] == 0

    with pytest.raises(ApiError) as no_hist:
        _evaluate(
            {
                "source": "binance",
                "currency": "USDT",
                "kind": "crypto",
                "symbol": "binance:BTCUSDT",
                "bars": thu_bars[:1],
            },
            StrategyWindow(
                "live", "binance:BTCUSDT", "1w", 4 * 86400, 4 * 86400 + 3 * 604800, None
            ),
            _settings(),
            3_000_000,
        )
    assert no_hist.value.code == "no_test_history"

    # insufficient_split when validation gets < 2 bars
    with pytest.raises(ApiError) as split_err:
        _evaluate(
            page,
            StrategyWindow("stock", "EURUSD=X", "1h", 0, 10 * 3600, 9 * 3600),
            _settings(),
            100_000,
        )
    assert split_err.value.code == "insufficient_split"


@pytest.mark.asyncio
async def test_run_strategy_live_lake_error_and_timeout(tmp_path: Path) -> None:
    base_body: dict[str, Any] = {
        "mode": "live",
        "symbol": "binance:BTCUSDT",
        "interval": "1h",
        "start": 3600,
        "end": 14400,
        "splitAt": None,
        "settings": {
            "initialCapital": 1000,
            "allocationPct": 100,
            "feePct": 0,
            "slippagePct": 0,
            "stopPct": 0,
            "takePct": 0,
            "maxBars": 0,
            "closeAtEnd": True,
            "entry": {
                "match": "all",
                "conditions": [{"field": "close", "operator": "gt", "target": 0}],
            },
            "exit": {
                "match": "all",
                "conditions": [{"field": "close", "operator": "lt", "target": 0}],
            },
        },
    }
    bars = [{**_bar(t, 100_000), "closed": True} for t in (0, 3600, 7200, 10800)]
    market = cast(
        Any,
        SimpleNamespace(
            data_dir=tmp_path,
            bars=AsyncMock(
                return_value={
                    "source": "binance",
                    "currency": "USDT",
                    "kind": "crypto",
                    "bars": bars,
                }
            ),
        ),
    )
    report = await run_strategy(market, base_body)
    assert report["scope"]["bars"] == 3
    assert report["runs"][0]["label"] == "single"

    # Lake mode DuckDB failure wraps cleanly into ApiError 503
    from unittest.mock import patch

    with patch("studio.strategy_data.lake_bars", side_effect=duckdb.IOException("corrupt parquet")):
        with pytest.raises(ApiError) as db_err:
            await run_strategy(market, {**base_body, "mode": "lake"})
        assert db_err.value.status == 503

    # Timeout maps to 504 test_timeout
    async def slow_bars(*args: object, **kwargs: object) -> None:
        await __import__("asyncio").sleep(0.1)

    with patch("studio.strategy_data.asyncio.timeout", side_effect=TimeoutError):
        with pytest.raises(ApiError) as to_err:
            await run_strategy(
                cast(Any, SimpleNamespace(data_dir=tmp_path, bars=slow_bars)), base_body
            )
        assert to_err.value.status == 504
