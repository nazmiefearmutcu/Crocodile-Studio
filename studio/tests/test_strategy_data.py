"""History-window regressions for Strategy Studio."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock

import duckdb
import pytest
from studio.backtest import parse_settings
from studio.market import ApiError, _lake_page
from studio.strategy_data import TestWindow as StrategyWindow
from studio.strategy_data import _evaluate, _spot_history


def _settings():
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


def _bar(timestamp: int, observed: int) -> dict:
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
async def test_short_spot_page_keeps_the_previous_cursor():
    fake = SimpleNamespace(
        bars=AsyncMock(
            side_effect=[
                {"source": "binance", "bars": [_bar(320000, 330000), _bar(320060, 330000)]},
                {"source": "binance", "bars": [_bar(290000, 330000)]},
            ]
        )
    )
    window = StrategyWindow("live", "binance:BTCUSDT", "1m", 300000, 350000, None)
    result = await _spot_history(fake, window)
    assert [bar["time"] for bar in result["bars"]] == [290000, 320000, 320060]
    assert fake.bars.await_args_list[1].args[-1] == 320000


def test_daily_equity_uses_actual_open_for_membership_and_execution():
    midnight = int(datetime(2026, 11, 10, tzinfo=UTC).timestamp())
    window = StrategyWindow("lake", "AAPL@XNAS", "1d", midnight + 36000, midnight + 2 * 86400, None)
    page = {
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


def test_archive_overlap_is_rejected_before_any_simulation():
    window = StrategyWindow("lake", "deribit:BTC", "1m", 60, 300, None)
    page = {
        "source": "deribit",
        "currency": None,
        "kind": "crypto",
        "symbol": "deribit:BTC",
        "bars": [_bar(60, 300), _bar(90, 300), _bar(150, 300)],
    }
    with pytest.raises(ApiError) as failure:
        _evaluate(page, window, _settings(), 300)
    assert failure.value.code == "overlapping_bars"


def test_strategy_source_is_chosen_at_requested_end():
    connection = duckdb.connect()
    catalog = SimpleNamespace(connection=connection)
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
