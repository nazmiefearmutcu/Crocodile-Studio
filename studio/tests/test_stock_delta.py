"""Verify that the stock delta uses only complete native directional volume."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import polars as pl
from studio.market import NS_PER_SECOND, ResponseCache
from studio.stock_delta import stock_volume_delta

from crocodile.core.schema.enums import AssetClass
from crocodile.core.schema.provenance import Provenance
from crocodile.core.schema.records import OHLCV
from crocodile.core.store.parquet_sink import ParquetSink

SYMBOL = "THYAO@XIST"
MONDAY = int(datetime(2026, 11, 23, tzinfo=UTC).timestamp())
DAY = 86_400


def _bar(time: int, **overrides: Any) -> OHLCV:
    values: dict[str, Any] = {
        "source": "bist_archive",
        "symbol": SYMBOL,
        "symbol_raw": "THYAO",
        "source_ts": time * NS_PER_SECOND,
        "local_ts": (time + DAY) * NS_PER_SECOND,
        "asset_class": AssetClass.EQUITY,
        "interval": "1d",
        "open": 100,
        "high": 108,
        "low": 96,
        "close": 106,
        "volume": 100,
        "buy_volume": 36,
        "sell_volume": 64,
    }
    return OHLCV(**(values | overrides))


async def _archive(data_dir: Path, *bars: OHLCV) -> Any:
    sink = ParquetSink(data_dir)
    for bar in bars:
        await sink.put(bar)
    await sink.flush()
    return cast(Any, SimpleNamespace(data_dir=data_dir, cache=ResponseCache()))


async def test_missing_thyao_archive_returns_no_coverage_without_a_price_provider(
    tmp_path: Path,
) -> None:
    market = cast(Any, SimpleNamespace(data_dir=tmp_path / "absent", cache=ResponseCache()))
    response = await stock_volume_delta(market, SYMBOL, "1d", MONDAY, MONDAY + DAY)
    assert response == {
        "symbol": SYMBOL,
        "interval": "1d",
        "method": "native_directional_volume",
        "source": None,
        "bars": [],
        "reason": "no_coverage",
    }


async def test_stock_delta_keeps_exact_listing_interval_time_window_and_one_source(
    tmp_path: Path,
) -> None:
    market = await _archive(
        tmp_path,
        _bar(MONDAY - DAY),
        _bar(MONDAY),
        _bar(MONDAY + DAY, source="other_archive"),
        _bar(MONDAY + 2 * DAY, buy_volume=100, sell_volume=0),
        _bar(MONDAY + 3 * DAY),
        _bar(MONDAY + DAY, symbol="THYAO"),
        _bar(MONDAY + DAY, symbol="THYAO@XLON"),
        _bar(MONDAY + DAY, interval="1h"),
        _bar(MONDAY + DAY, asset_class=AssetClass.CRYPTO),
    )
    response = await stock_volume_delta(market, SYMBOL, "1d", MONDAY, MONDAY + 2 * DAY)
    assert response["source"] == "bist_archive"
    assert response["method"] == "native_directional_volume"
    assert response["reason"] is None
    assert response["bars"] == [
        {"time": MONDAY, "delta": -28, "volume": 100, "buyVolume": 36, "sellVolume": 64},
        {
            "time": MONDAY + 2 * DAY,
            "delta": 100,
            "volume": 100,
            "buyVolume": 100,
            "sellVolume": 0,
        },
    ]


async def test_unclassified_invalid_and_non_native_rows_are_withheld(tmp_path: Path) -> None:
    bad_rows: tuple[dict[str, Any], ...] = (
        {"buy_volume": None},
        {"buy_volume": 10},
        {"buy_volume": 50},
        {"buy_volume": -1, "sell_volume": 101},
        {"sell_volume": float("inf")},
        {"prov": Provenance.SYNTHETIC, "prov_basis": "yahoo_1m_vap"},
        {"prov_basis": "yahoo_1m_vap"},
    )
    market = await _archive(
        tmp_path, *(_bar(MONDAY + index * DAY, **row) for index, row in enumerate(bad_rows))
    )
    response = await stock_volume_delta(market, SYMBOL, "1d", MONDAY, MONDAY + 8 * DAY)
    assert response["source"] is None
    assert response["bars"] == []
    assert response["reason"] == "no_coverage"


async def test_latest_unclassified_revision_does_not_resurrect_stale_volume(
    tmp_path: Path,
) -> None:
    market = await _archive(
        tmp_path,
        _bar(MONDAY),
        _bar(MONDAY + DAY),
        _bar(MONDAY, local_ts=(MONDAY + 2 * DAY) * NS_PER_SECOND, buy_volume=None),
    )
    response = await stock_volume_delta(market, SYMBOL, "1d", MONDAY, MONDAY + DAY)
    assert response["reason"] is None
    assert [bar["time"] for bar in response["bars"]] == [MONDAY + DAY]


async def test_conflicting_revisions_at_the_same_observation_time_are_withheld(
    tmp_path: Path,
) -> None:
    market = await _archive(
        tmp_path,
        _bar(MONDAY),
        _bar(MONDAY, buy_volume=20, sell_volume=80),
        _bar(MONDAY + DAY),
        _bar(MONDAY + DAY),
    )
    response = await stock_volume_delta(market, SYMBOL, "1d", MONDAY, MONDAY + DAY)
    assert response["reason"] is None
    assert [bar["time"] for bar in response["bars"]] == [MONDAY + DAY]


async def test_legacy_side_fields_without_native_provenance_are_withheld(
    tmp_path: Path,
) -> None:
    partition = tmp_path / "source=legacy_archive" / "channel=ohlcv" / "date=2026-11-23"
    partition.mkdir(parents=True)
    pl.DataFrame(
        {
            "symbol": [SYMBOL],
            "asset_class": ["equity"],
            "interval": ["1d"],
            "source_ts": [MONDAY * NS_PER_SECOND],
            "local_ts": [(MONDAY + DAY) * NS_PER_SECOND],
            "volume": [100.0],
            "buy_volume": [60.0],
            "sell_volume": [40.0],
        }
    ).write_parquet(partition / "part-0.parquet")
    market = await _archive(tmp_path)
    response = await stock_volume_delta(market, SYMBOL, "1d", MONDAY, MONDAY)
    assert response["source"] is None
    assert response["bars"] == []
    assert response["reason"] == "no_coverage"
