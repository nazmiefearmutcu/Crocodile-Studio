"""Regressions around closure and SQLite alert checkpoints."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch

from studio.alert_service import AlertStore, evaluate


def _rule(mode: str, interval: str = "1m", symbol: str = "binance:BTCUSDT") -> dict:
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
    bars = [{"time": 0, "close": 99, "closed": True}, {"time": 60, "close": 101, "closed": False}]
    page = {"symbol": "binance:BTCUSDT", "source": "binance", "bars": bars}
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
    bars = [
        {"time": start - 86400, "close": 99, "sampledAt": start},
        {"time": start, "close": 102, "sampledAt": market_close - 1},
    ]
    page = {"symbol": "ABC@XNYS", "source": "yahoo_chart", "kind": "equity", "bars": bars}
    assert evaluate(row, json.loads(row["definition"]), page, market_close)[2] == []
    bars[1]["sampledAt"] = market_close
    assert len(evaluate(row, json.loads(row["definition"]), page, market_close)[2]) == 1
