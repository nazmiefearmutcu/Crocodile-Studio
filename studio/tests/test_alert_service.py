"""Regressions around closure and SQLite alert checkpoints."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import AsyncMock, patch

import pytest
from studio.alert_service import AlertMonitor, AlertStore, evaluate, parse_rule
from studio.market import ApiError


def _rule(mode: str, interval: str = "1m", symbol: str = "binance:BTCUSDT") -> dict[str, Any]:
    return {
        "name": "Threshold",
        "symbol": symbol,
        "mode": mode,
        "interval": interval,
        "repeat": False,
        "match": "all",
        "conditions": [{"field": "close", "operator": "cross-up", "target": 100}],
    }


def test_live_waits_for_provider_closed_bar(tmp_path: Path) -> None:
    store = AlertStore(tmp_path / "alerts.sqlite3")
    with patch("studio.alert_service.time.time", return_value=100):
        store.insert(_rule("live"))
    row = store.work()[0]
    bars: list[dict[str, Any]] = [
        {"time": 0, "close": 99, "closed": True},
        {"time": 60, "close": 101, "closed": False},
    ]
    page: dict[str, Any] = {"symbol": "binance:BTCUSDT", "source": "binance", "bars": bars}
    assert evaluate(row, json.loads(row["definition"]), page, 120)[2] == []

    bars[1]["closed"] = True
    rule = json.loads(row["definition"])
    cursor, matched, events, error = evaluate(row, rule, page, 121)
    assert len(events) == 1
    assert rule["enabled"] is False
    store.checkpoint(row, rule, 121, cursor, matched, error, page["source"], events)
    store.checkpoint(row, rule, 121, cursor, matched, error, page["source"], events)
    reopened = AlertStore(tmp_path / "alerts.sqlite3").snapshot()
    assert len(reopened["events"]) == 1
    assert reopened["rules"][0]["lastBarAt"] == 60


def test_lake_uses_equity_session_close_instead_of_midnight(tmp_path: Path) -> None:
    store = AlertStore(tmp_path / "alerts.sqlite3")
    start = int(datetime(2026, 11, 20, tzinfo=UTC).timestamp())
    market_close = start + 21 * 3600
    with patch("studio.alert_service.time.time", return_value=start + 10):
        store.insert(_rule("lake", "1d", "ABC@XNYS"))
    row = store.work()[0]
    bars: list[dict[str, Any]] = [
        {"time": start - 86400, "close": 99, "sampledAt": start},
        {"time": start, "close": 102, "sampledAt": market_close - 1},
    ]
    page: dict[str, Any] = {
        "symbol": "ABC@XNYS",
        "source": "yahoo_chart",
        "kind": "equity",
        "bars": bars,
    }
    assert evaluate(row, json.loads(row["definition"]), page, market_close)[2] == []
    bars[1]["sampledAt"] = market_close
    assert len(evaluate(row, json.loads(row["definition"]), page, market_close)[2]) == 1


def test_store_toggle_delete_events_prune_and_validation(tmp_path: Path) -> None:
    store = AlertStore(tmp_path / "alerts.sqlite3")
    with patch("studio.alert_service.time.time", return_value=1000):
        created = store.insert(_rule("live"))
    rule_id = created["id"]

    store.set_enabled(rule_id, False)
    assert store.snapshot()["rules"][0]["enabled"] is False
    store.set_enabled(rule_id, True)
    assert store.snapshot()["rules"][0]["enabled"] is True

    with pytest.raises(ApiError) as missing:
        store.set_enabled("00000000-0000-0000-0000-000000000000", False)
    assert missing.value.status == 404

    store.import_legacy(
        [
            {
                "id": "11111111-1111-1111-1111-111111111111",
                "symbol": "binance:ETHUSDT",
                "price": 3000,
                "direction": "down",
                "firedAt": 900,
                "triggeredPrice": 2995,
            }
        ]
    )
    snap = store.snapshot()
    assert len(snap["rules"]) == 2
    assert len(snap["events"]) == 1
    assert snap["events"][0]["close"] == 2995

    # delete() removes rule AND its associated events
    store.delete("11111111-1111-1111-1111-111111111111")
    assert len(store.snapshot()["events"]) == 0
    store.delete(rule_id)
    assert len(store.snapshot()["rules"]) == 0

    # Events table prunes to 1,000 rows after inserting > 1,000 events
    with patch("studio.alert_service.time.time", return_value=1000):
        bulk = store.insert(
            {
                "name": "Repeat",
                "symbol": "binance:BTCUSDT",
                "mode": "live",
                "interval": "1m",
                "repeat": True,
                "match": "all",
                "conditions": [{"field": "close", "operator": "gt", "target": 100}],
            }
        )
    row = store.work()[0]
    rule = json.loads(row["definition"])
    batch: list[tuple[int, dict[str, Any]]] = [
        (
            1000 + idx * 60,
            {
                "id": f"ev-{idx}",
                "ruleId": bulk["id"],
                "ruleName": "Repeat",
                "symbol": "binance:BTCUSDT",
                "mode": "live",
                "interval": "1m",
                "barTime": 1000 + idx * 60,
                "firedAt": 2000 + idx,
                "close": 105.0,
                "summary": "s",
                "source": "binance",
            },
        )
        for idx in range(1050)
    ]
    store.checkpoint(row, rule, 3000, 1000 + 1049 * 60, True, None, "binance", batch)
    assert len(store.snapshot()["events"]) <= 1000

    # parse_rule validation branches (stock interval, bond non-1d, bad match/repeat/conditions)
    with pytest.raises(ApiError):
        parse_rule("not-dict")
    with pytest.raises(ApiError):
        parse_rule({**_rule("live"), "name": ""})
    with pytest.raises(ApiError):
        parse_rule({**_rule("live"), "symbol": ""})
    with pytest.raises(ApiError):
        parse_rule(_rule("bad-mode"))
    with pytest.raises(ApiError):
        parse_rule({**_rule("live"), "repeat": "yes"})
    with pytest.raises(ApiError):
        parse_rule({**_rule("live"), "conditions": ["bad"]})
    with pytest.raises(ApiError):
        parse_rule(
            {**_rule("live"), "conditions": [{"field": "bad", "operator": "gt", "target": 1}]}
        )
    with pytest.raises(ApiError):
        parse_rule(
            {**_rule("live"), "conditions": [{"field": "close", "operator": "gt", "target": True}]}
        )
    with pytest.raises(ApiError):
        parse_rule(_rule("stock", interval="4h", symbol="NVDA"))
    with patch(
        "studio.stocks._selection",
        return_value=("US10Y", None, SimpleNamespace(info=SimpleNamespace(kind="bond"))),
    ):
        with pytest.raises(ApiError):
            parse_rule(_rule("stock", interval="1h", symbol="US10Y"))


@pytest.mark.asyncio
async def test_alert_monitor_cycle_fires_events_records_errors_and_isolates_groups(
    tmp_path: Path,
) -> None:
    store = AlertStore(tmp_path / "alerts.sqlite3")
    with patch("studio.alert_service.time.time", return_value=100):
        store.insert(_rule("live"))
    page = {
        "symbol": "binance:BTCUSDT",
        "source": "binance",
        "bars": [
            {"time": 60, "close": 95, "closed": True, "rsi14": 40, "macd": -1, "signal": 0},
            {"time": 120, "close": 105, "closed": True, "rsi14": 65, "macd": 2, "signal": 1},
        ],
    }
    market = cast(Any, SimpleNamespace(bars=AsyncMock(return_value=page)))
    monitor = AlertMonitor(store, market)
    await monitor.cycle()
    snap = store.snapshot()
    assert len(snap["events"]) == 1
    assert snap["rules"][0]["enabled"] is False

    # Error recording on ApiError + isolation when sibling group raises RuntimeError
    with patch("studio.alert_service.time.time", return_value=200):
        r2 = store.insert(_rule("live", symbol="binance:ETHUSDT"))
        r3 = store.insert(
            {
                "name": "Sibling",
                "symbol": "binance:BTCUSDT",
                "mode": "live",
                "interval": "1m",
                "repeat": False,
                "match": "any",
                "conditions": [
                    {"field": "close", "operator": "cross-down", "target": 90},
                    {"field": "rsi14", "operator": "gt", "target": 60},
                ],
            }
        )

    async def selective_bars(
        symbol: str, interval: str, limit: int, mode: str, end: object
    ) -> dict[str, Any]:
        if symbol == "binance:ETHUSDT":
            raise RuntimeError("unexpected group crash")
        return {
            "symbol": "binance:BTCUSDT",
            "source": "binance",
            "bars": [
                {"time": 240, "close": 95, "closed": True, "rsi14": 40},
                {"time": 300, "close": 105, "closed": True, "rsi14": 65},
            ],
        }

    isolated = AlertMonitor(store, cast(Any, SimpleNamespace(bars=selective_bars)))
    await isolated.cycle()
    rules = {r["id"]: r for r in store.snapshot()["rules"]}
    assert rules[r3["id"]]["enabled"] is False  # sibling still fired despite RuntimeError!
    assert rules[r2["id"]]["enabled"] is True

    failing = cast(
        Any, SimpleNamespace(bars=AsyncMock(side_effect=ApiError(502, "upstream", "down")))
    )
    await AlertMonitor(store, failing).cycle()
    rules_after = {r["id"]: r for r in store.snapshot()["rules"]}
    assert rules_after[r2["id"]]["error"] == "down"
