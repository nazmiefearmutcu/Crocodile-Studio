"""Read stock volume delta from fully classified native archive candles."""

# ruff: noqa: RUF001
from __future__ import annotations

import asyncio
import sqlite3
from pathlib import Path
from typing import TYPE_CHECKING

import duckdb

from crocodile import Catalog

if TYPE_CHECKING:
    from .bist_tradebook import BIST_SOURCE, read_tradebook_delta
    from .market import NS_PER_SECOND, ApiError, JsonObject, MarketData
    from .stocks import LISTED_KINDS, _selection
else:
    if __package__:
        from .bist_tradebook import BIST_SOURCE, read_tradebook_delta
        from .market import NS_PER_SECOND, ApiError, JsonObject, MarketData
        from .stocks import LISTED_KINDS, _selection
    else:
        from bist_tradebook import BIST_SOURCE, read_tradebook_delta
        from market import NS_PER_SECOND, ApiError, JsonObject, MarketData
        from stocks import LISTED_KINDS, _selection


_REQUIRED_FIELDS = {
    "source",
    "symbol",
    "interval",
    "source_ts",
    "local_ts",
    "asset_class",
    "prov",
    "prov_basis",
    "volume",
    "buy_volume",
    "sell_volume",
}

# Rank revisions before validating coverage so that an invalid latest revision
# cannot resurrect older volume. Conflicting revisions with the same timestamp
# also have no verified value. Choose one provider for the entire window.
_DIRECTIONAL_VOLUMES = """
    WITH latest AS (
        SELECT source, source_ts, local_ts, asset_class, prov, prov_basis,
            try_cast(volume AS DOUBLE) AS volume,
            try_cast(buy_volume AS DOUBLE) AS buy_volume,
            try_cast(sell_volume AS DOUBLE) AS sell_volume
        FROM ohlcv
        WHERE symbol = ? AND interval = ? AND source_ts BETWEEN ? AND ?
          AND source_ts % 1000000000 = 0 AND source IS NOT NULL AND source <> ''
        QUALIFY dense_rank() OVER (
            PARTITION BY source, source_ts ORDER BY local_ts DESC NULLS FIRST
        ) = 1
    ), fully_classified AS (
        SELECT source, source_ts, min(volume) AS volume,
            min(buy_volume) AS buy_volume, min(sell_volume) AS sell_volume
        FROM latest
        GROUP BY source, source_ts
        HAVING bool_and(coalesce(
            local_ts > 0 AND asset_class = 'equity' AND prov = 'native' AND prov_basis = 'native'
            AND isfinite(volume) AND isfinite(buy_volume + sell_volume)
            AND volume >= 0 AND buy_volume >= 0 AND sell_volume >= 0
            AND abs((buy_volume + sell_volume) - volume) <= volume * 1e-12,
            false
        )) AND count(DISTINCT (volume, buy_volume, sell_volume)) = 1
    ), chosen_source AS (
        SELECT source FROM fully_classified
        GROUP BY source
        ORDER BY count(*) DESC, max(source_ts) DESC, source
        LIMIT 1
    )
    SELECT source, source_ts, volume, buy_volume, sell_volume
    FROM fully_classified JOIN chosen_source USING (source)
    ORDER BY source_ts
"""


def _archive_delta(
    data_dir: Path, symbol: str, interval: str, start: int, end: int
) -> tuple[str | None, list[JsonObject]]:
    if not data_dir.is_dir():
        return None, []
    with Catalog(data_dir) as catalog:
        columns = catalog.connection.execute("""
            SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'main' AND table_name = 'ohlcv'
        """).fetchall()
        # Legacy files with no explicit provenance cannot certify aggressor volume.
        if not _REQUIRED_FIELDS.issubset(name for (name,) in columns):
            return None, []
        rows = catalog.connection.execute(
            _DIRECTIONAL_VOLUMES, [symbol, interval, start * NS_PER_SECOND, end * NS_PER_SECOND]
        ).fetchall()
    if not rows:
        return None, []
    return rows[0][0], [
        {
            "time": stamp // NS_PER_SECOND,
            "delta": buy - sell,
            "volume": volume,
            "buyVolume": buy,
            "sellVolume": sell,
        }
        for _, stamp, volume, buy, sell in rows
    ]


async def stock_volume_delta(
    market: MarketData,
    symbol: str,
    interval: str,
    start: int,
    end: int,
    *,
    state_dir: Path | None = None,
) -> JsonObject:
    canonical, listing, known = _selection(symbol)
    response = {"symbol": canonical, "interval": interval, "method": "native_directional_volume"}

    if state_dir is not None and interval == "1d" and canonical.endswith("@XIST"):
        # Imports commit independently of the native archive cache.
        try:
            imported = await asyncio.to_thread(
                read_tradebook_delta, state_dir, canonical, start, end
            )
        except (sqlite3.Error, OSError) as exc:
            raise ApiError(
                503, "tradebook_unavailable", "BIST işlem defteri veritabanı okunamadı."
            ) from exc
        if imported:
            return {**response, "source": BIST_SOURCE, "bars": imported, "reason": None}

    async def load() -> JsonObject:
        source: str | None = None
        bars: list[JsonObject] = []
        if listing is not None and (known is None or known.info.kind in LISTED_KINDS):
            try:
                source, bars = await asyncio.to_thread(
                    _archive_delta, market.data_dir, canonical, interval, start, end
                )
            except (duckdb.Error, OSError) as exc:
                raise ApiError(
                    503, "archive_unavailable", "Arşiv deltası şu anda okunamıyor."
                ) from exc
        return {
            **response,
            "source": source,
            "bars": bars,
            "reason": None if bars else "no_coverage",
        }

    return await market.cache.get(
        ("stock-volume-delta", canonical, interval, start, end), 120, load
    )
