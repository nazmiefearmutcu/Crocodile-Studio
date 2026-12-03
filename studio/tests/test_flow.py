"""Tests for Studio's footprint, volume profile, and lake trade flow aggregation."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import polars as pl
import pytest
from studio import flow
from studio.market import ApiError, ResponseCache


@pytest.mark.parametrize(
    ("args", "code"),
    [
        (("bad", "binance:BTCUSDT", 0, 60, 60, 12, None), "invalid_mode"),
        (("live", "", 0, 60, 60, 12, None), "invalid_symbol"),
        (("live", "binance:BTCUSDT", 100, 100, 60, 12, None), "invalid_flow_range"),
        (("live", "binance:BTCUSDT", 0, 3601, 60, 12, None), "invalid_flow_range"),
        (("lake", "binance:BTCUSDT", 0, 7 * 86400 + 1, 60, 12, None), "invalid_flow_range"),
        (("live", "binance:BTCUSDT", 0, 60, 30, 12, None), "invalid_bar_seconds"),
        (("live", "binance:BTCUSDT", 0, 60, 60, 65, None), "invalid_levels"),
        (("live", "binance:BTCUSDT", 0, 60, 60, 12, "kraken"), "invalid_source"),
    ],
)
def test_flow_validation_rejects_invalid_inputs(args: tuple[Any, ...], code: str) -> None:
    with pytest.raises(ApiError) as caught:
        flow._validate(*args)
    assert caught.value.code == code


def test_footprint_builds_levels_delta_and_cumulative_delta() -> None:
    trades = [
        flow.FlowTrade(60 * 10**9, "1", 100.0, 2.0, "buy"),
        flow.FlowTrade(65 * 10**9, "2", 105.0, 5.0, "sell"),
        flow.FlowTrade(120 * 10**9, "3", 110.0, 3.0, "buy"),
        flow.FlowTrade(125 * 10**9, "4", 102.0, 1.0, "unknown"),
    ]
    report = flow._footprint(
        "binance:BTCUSDT", "binance", "live", 60, 180, 60, 5, trades, "provider-complete"
    )
    assert report["tradeCount"] == 4
    assert report["unknownSideCount"] == 1
    assert len(report["levels"]) == 5
    bars = report["bars"]
    assert len(bars) == 2
    assert bars[0]["delta"] == pytest.approx(-3.0)
    assert bars[0]["cumulativeDelta"] == pytest.approx(-3.0)
    assert bars[1]["buy"] == pytest.approx(3.0)
    assert bars[1]["unknown"] == pytest.approx(1.0)
    assert bars[1]["cumulativeDelta"] == pytest.approx(0.0)


@pytest.mark.asyncio
async def test_live_historical_flow_paginates_aggtrades() -> None:
    calls: list[dict[str, Any]] = []

    async def fake_get(endpoint: str, params: dict[str, Any]) -> list[dict[str, Any]]:
        assert endpoint == "aggTrades"
        calls.append(params)
        return [
            {"a": 10, "p": "100.0", "q": "1.5", "T": 60_000, "m": False},
            {"a": 11, "p": "101.0", "q": "0.5", "T": 61_000, "m": True},
        ]

    market = cast(
        Any, SimpleNamespace(_get=fake_get, cache=ResponseCache(), data_dir=Path("unused"))
    )
    result = await flow.historical_flow(
        market, "live", "binance:BTCUSDT", 60, 120, 60, 4, "binance"
    )
    assert result["coverage"] == "provider-complete"
    assert result["tradeCount"] == 2
    assert result["bars"][0]["buy"] == pytest.approx(1.5)
    assert result["bars"][0]["sell"] == pytest.approx(0.5)
    assert len(calls) == 1


async def test_lake_flow_and_latest_archive_deduplicate_revisions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    part = tmp_path / "source=binance/channel=trade/date=2026-11-20/bucket=0/part-0.parquet"
    part.parent.mkdir(parents=True)
    base_ns = 1_795_132_800 * 1_000_000_000
    df = pl.DataFrame(
        {
            "source": ["binance", "binance", "binance"],
            "symbol": ["binance:BTCUSDT", "binance:BTCUSDT", "binance:BTCUSDT"],
            "id": ["100", "100", "101"],
            "price": [90000.0, 90000.0, 90100.0],
            "amount": [1.0, 2.0, 0.5],
            "side": ["buy", "buy", "sell"],
            "source_ts": [base_ns, base_ns, base_ns + 5_000_000_000],
            "local_ts": [base_ns + 1_000, base_ns + 2_000, base_ns + 6_000_000_000],
            "prov": ["native", "native", "native"],
        }
    )
    df.write_parquet(part)

    latest = flow._latest_archive_flow(tmp_path, "binance:BTCUSDT", 4, None, 3600, 60)
    assert latest["coverage"] == "lake-recorded"
    # Trade "100" has two revisions; newest local_ts (amount=2.0) wins
    assert latest["tradeCount"] == 2
    assert latest["bars"][0]["buy"] == pytest.approx(2.0)
    assert latest["bars"][0]["sell"] == pytest.approx(0.5)

    empty = flow._latest_archive_flow(tmp_path / "missing", "binance:BTCUSDT", 4, None)
    assert empty["tradeCount"] == 0

    # Full historical_flow(mode="lake") window query + busy lock + missing asset asset fallback
    hist = await flow.historical_flow(
        cast(Any, SimpleNamespace(data_dir=tmp_path)),
        "lake",
        "binance:BTCUSDT",
        1_795_132_800,
        1_795_132_800 + 60,
        60,
        4,
        "binance",
    )
    assert hist["tradeCount"] == 2

    # Busy _LAKE_SLOTS raises 503 (BoundedSemaphore(2))
    assert flow._LAKE_SLOTS.acquire(blocking=False)
    assert flow._LAKE_SLOTS.acquire(blocking=False)
    try:
        with pytest.raises(ApiError) as busy:
            flow._latest_archive_flow(tmp_path, "binance:BTCUSDT", 4, None)
        assert busy.value.code == "busy"
        with pytest.raises(ApiError) as busy2:
            flow._lake_flow(tmp_path, "binance:BTCUSDT", 1_795_132_800, 1_795_132_860, 60, 4, None)
        assert busy2.value.code == "busy"
    finally:
        flow._LAKE_SLOTS.release()
        flow._LAKE_SLOTS.release()

    # DuckDB / OSError wraps cleanly into 500 lake_read_failed
    import duckdb

    def fail_disk(*_a: object) -> Any:
        raise duckdb.IOException("disk error")

    monkeypatch.setattr(flow, "_lake_trades", fail_disk)
    with pytest.raises(ApiError) as db_err:
        flow._lake_flow(tmp_path, "binance:BTCUSDT", 1_795_219_200, 1_795_219_260, 60, 4, "binance")
    assert db_err.value.code == "lake_read_failed"


@pytest.mark.asyncio
async def test_live_historical_flow_timeout_and_invalid_payloads() -> None:
    async def timeout_get(*_a: object) -> object:
        raise TimeoutError("timed out")

    m_to = cast(
        Any, SimpleNamespace(_get=timeout_get, cache=ResponseCache(), data_dir=Path("unused"))
    )
    with pytest.raises(ApiError) as to_err:
        await flow.historical_flow(m_to, "live", "binance:BTCUSDT", 60, 120, 60, 4, None)
    assert to_err.value.status == 504

    async def bad_get(*_a: object) -> object:
        return [{"a": "bad"}]

    m_bad = cast(Any, SimpleNamespace(_get=bad_get, cache=ResponseCache(), data_dir=Path("unused")))
    with pytest.raises(ApiError) as inv_err:
        await flow.historical_flow(m_bad, "live", "binance:BTCUSDT", 60, 120, 60, 4, None)
    assert inv_err.value.status == 502
