"""Historical footprints built from observed trades."""

# ruff: noqa: RUF001
from __future__ import annotations

import asyncio
import math
from bisect import bisect_right
from dataclasses import dataclass
from itertools import groupby, pairwise
from pathlib import Path
from threading import BoundedSemaphore
from typing import TYPE_CHECKING, NamedTuple

import duckdb

from crocodile import Catalog
from crocodile.core.schema.enums import Side
from crocodile.core.util.time import now_ns
from crocodile.crypto.exchanges.binance.backfill import parse_aggtrades_page

if TYPE_CHECKING:
    from .market import (
        NS_PER_SECOND,
        PAGE_SIZE,
        ApiError,
        JsonObject,
        MarketData,
        _bad_response,
        _spot_pair,
    )
else:
    if __package__:
        from .market import (
            NS_PER_SECOND,
            PAGE_SIZE,
            ApiError,
            JsonObject,
            MarketData,
            _bad_response,
            _spot_pair,
        )
    else:
        from market import (
            NS_PER_SECOND,
            PAGE_SIZE,
            ApiError,
            JsonObject,
            MarketData,
            _bad_response,
            _spot_pair,
        )


LIVE_SECONDS = 3_600
LAKE_SECONDS = 7 * 86_400
LIVE_PAGES = 10
LIVE_TIMEOUT = 15
LIVE_TTL = 30
LAKE_ROWS = 100_000
MAX_LEVELS = 64
MAX_EPOCH = (2**63 - 1) // NS_PER_SECOND
_LAKE_SLOTS = BoundedSemaphore(2)


class FlowTrade(NamedTuple):
    time_ns: int
    id: str | None
    price: float
    amount: float
    side: str


def _validate(
    mode: str, symbol: str, start: int, end: int, bar_seconds: int, levels: int, source: str | None
) -> None:
    if mode not in ("lake", "live"):
        raise ApiError(400, "invalid_mode", "Geçerli bir veri modu seçin.")
    if not symbol or len(symbol) > 120 or not symbol.isprintable():
        raise ApiError(400, "invalid_symbol", "Geçerli bir sembol seçin.")
    if (
        type(start) is not int
        or type(end) is not int
        or not -MAX_EPOCH <= start < end <= MAX_EPOCH
        or (mode == "live" and start < 0)
    ):
        raise ApiError(
            400, "invalid_flow_range", "Başlangıç ve bitiş için geçerli bir aralık seçin."
        )
    if mode == "live" and end - start > LIVE_SECONDS:
        raise ApiError(400, "invalid_flow_range", "Binance Spot için en fazla bir saat seçin.")
    if mode == "lake" and end - start > LAKE_SECONDS:
        raise ApiError(400, "invalid_flow_range", "Yerel kayıtlar için en fazla yedi gün seçin.")
    if type(bar_seconds) is not int or not 60 <= bar_seconds <= 86_400:
        raise ApiError(
            400, "invalid_bar_seconds", "Bar süresi 60 ile 86400 saniye arasında olmalı."
        )
    if type(levels) is not int or not 1 <= levels <= MAX_LEVELS:
        raise ApiError(
            400, "invalid_levels", f"Fiyat seviyesi sayısı 1 ile {MAX_LEVELS} arasında olmalı."
        )
    if source is not None and (
        not source
        or len(source) > 120
        or not source.isprintable()
        or (mode == "live" and source != "binance")
    ):
        raise ApiError(400, "invalid_source", "Veri modu için geçerli bir kaynak seçin.")


async def historical_flow(
    market: MarketData,
    mode: str,
    symbol: str,
    start: int,
    end: int,
    bar_seconds: int,
    levels: int,
    source: str | None,
) -> JsonObject:
    """Aggregate one source's observations in the half-open UTC window [start, end)."""
    _validate(mode, symbol, start, end, bar_seconds, levels, source)
    if mode == "lake":
        return await asyncio.to_thread(
            _lake_flow, market.data_dir, symbol, start, end, bar_seconds, levels, source
        )

    raw = _spot_pair(symbol)
    trades, coverage = await market.cache.get(
        ("historical-aggtrades", raw, start, end),
        LIVE_TTL,
        lambda: _spot_trades(market, raw, start, end),
    )
    return _footprint(symbol, "binance", mode, start, end, bar_seconds, levels, trades, coverage)


async def _spot_trades(
    market: MarketData, raw: str, start: int, end: int
) -> tuple[list[FlowTrade], str]:
    start_ns, end_ns = start * NS_PER_SECOND, end * NS_PER_SECOND
    params: dict[str, str | int] = {
        "symbol": raw,
        "limit": PAGE_SIZE,
        "startTime": start * 1_000,
        "endTime": end * 1_000 - 1,
    }
    trades: list[FlowTrade] = []
    last_id, last_ns = -1, -1
    try:
        async with asyncio.timeout(LIVE_TIMEOUT):
            for _ in range(LIVE_PAGES):
                page = await market._get("aggTrades", params)
                try:
                    if (
                        not isinstance(page, list)
                        or len(page) > PAGE_SIZE
                        or any(
                            not isinstance(item, dict)
                            or type(item.get("a")) is not int
                            or type(item.get("T")) is not int
                            or not isinstance(item.get("m"), bool)
                            for item in page
                        )
                    ):
                        raise ValueError("invalid aggregate trade page")
                    records = parse_aggtrades_page(page, "binance", raw, now_ns())
                    for record in records:
                        trade_id, stamp = int(record.id), record.source_ts
                        if stamp is None or trade_id <= last_id or stamp < last_ns:
                            raise ValueError("aggregate trade cursor did not advance")
                        last_id, last_ns = trade_id, stamp
                        if start_ns <= stamp < end_ns:
                            if not _valid_measurements(record.price, record.amount):
                                raise ValueError("invalid aggregate trade price or amount")
                            trades.append(
                                FlowTrade(
                                    stamp, record.id, record.price, record.amount, record.side
                                )
                            )
                except (KeyError, TypeError, ValueError, OverflowError) as exc:
                    raise _bad_response("aggTrades") from exc

                if len(page) < PAGE_SIZE or last_ns >= end_ns:
                    return trades, "provider-complete"
                # IDs retain trades at the same millisecond on either side of a page boundary.
                params = {"symbol": raw, "limit": PAGE_SIZE, "fromId": last_id + 1}
    except TimeoutError as exc:
        if not trades:
            raise ApiError(504, "upstream_timeout", "Binance zamanında yanıt vermedi.") from exc
    return trades, "provider-truncated"


def _valid_measurements(price: float, amount: float) -> bool:
    return price > 0 and amount > 0 and math.isfinite(price) and math.isfinite(amount)


def _lake_flow(
    data_dir: Path,
    symbol: str,
    start: int,
    end: int,
    bar_seconds: int,
    levels: int,
    source: str | None,
) -> JsonObject:
    if not _LAKE_SLOTS.acquire(blocking=False):
        raise ApiError(503, "busy", "Yerel işlem akışı meşgul. Biraz sonra tekrar deneyin.")
    try:
        selected, trades = _lake_trades(data_dir, symbol, start, end, source)
        return _footprint(
            symbol, selected, "lake", start, end, bar_seconds, levels, trades, "lake-recorded"
        )
    except (duckdb.Error, OSError) as exc:
        raise ApiError(500, "lake_read_failed", "Yerel işlem kayıtları okunamadı.") from exc
    finally:
        _LAKE_SLOTS.release()


def _latest_archive_flow(
    data_dir: Path,
    symbol: str,
    levels: int,
    source: str | None,
    window_seconds: int = 21600,
    bar_seconds: int = 900,
) -> JsonObject:
    if not _LAKE_SLOTS.acquire(blocking=False):
        raise ApiError(503, "busy", "Yerel işlem akışı meşgul. Biraz sonra tekrar deneyin.")
    try:
        newest = None
        if data_dir.is_dir():
            with Catalog(data_dir) as catalog:
                connection = catalog.connection
                connection.execute("SET threads = 2")
                fields = {
                    name
                    for (name,) in connection.execute("""
                        SELECT column_name FROM information_schema.columns
                        WHERE table_schema = 'main' AND table_name = 'trade'
                    """).fetchall()
                }
                projection = _trade_projection(fields)
                if projection:
                    params = {"symbol": symbol, "start": 0, "end": 2**63 - 1}
                    predicate = ""
                    if source:
                        params["source"] = source
                        predicate = "WHERE source = $source"
                    newest_row = connection.execute(
                        f"SELECT max(time_ns) FROM ({projection}) AS eligible {predicate}", params
                    ).fetchone()
                    newest = newest_row[0] if newest_row is not None else None
        if newest is None:
            return _footprint(
                symbol, source, "lake", 0, 0, bar_seconds, levels, [], "lake-recorded"
            )
        end = min(MAX_EPOCH, newest // NS_PER_SECOND + 1)
        start = max(0, end - window_seconds)
        selected, trades = _lake_trades(data_dir, symbol, start, end, source)
        return _footprint(
            symbol, selected, "lake", start, end, bar_seconds, levels, trades, "lake-recorded"
        )
    except (duckdb.Error, OSError) as exc:
        raise ApiError(500, "lake_read_failed", "Yerel işlem kayıtları okunamadı.") from exc
    finally:
        _LAKE_SLOTS.release()


async def latest_archive_flow(
    market: MarketData,
    symbol: str,
    levels: int,
    source: str | None,
    window_seconds: int = 21600,
    bar_seconds: int = 900,
) -> JsonObject:
    key = ("flow-latest", symbol, levels, source, window_seconds, bar_seconds)
    return await market.cache.get(
        key,
        15,
        lambda: asyncio.to_thread(
            _latest_archive_flow,
            market.data_dir,
            symbol,
            levels,
            source,
            window_seconds,
            bar_seconds,
        ),
    )


def _lake_trades(
    data_dir: Path, symbol: str, start: int, end: int, source: str | None
) -> tuple[str | None, list[FlowTrade]]:
    if not data_dir.is_dir():
        return source, []
    with Catalog(data_dir) as catalog:
        connection = catalog.connection
        connection.execute("SET threads = 2")
        fields = {
            name
            for (name,) in connection.execute("""
            SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'main' AND table_name = 'trade'
        """).fetchall()
        }
        relation = _trade_projection(fields)
        if not relation:
            return source, []

        params: dict[str, str | int] = {
            "symbol": symbol,
            "start": start * NS_PER_SECOND,
            "end": end * NS_PER_SECOND,
            "limit": LAKE_ROWS + 1,
        }
        choose_source = "(SELECT source FROM matching ORDER BY time_ns DESC, source LIMIT 1)"
        if source is not None:
            params["source"] = source
            choose_source = "$source"
        rows = connection.execute(
            f"""
            WITH matching AS NOT MATERIALIZED ({relation})
            SELECT source, time_ns, id, price, amount, side, local_ts
            FROM matching WHERE source = {choose_source}
            LIMIT $limit
        """,
            params,
        ).fetchall()
    if len(rows) > LAKE_ROWS:
        raise ApiError(
            413, "flow_trade_limit", "Yerel kayıt sınırı aşıldı. Daha kısa bir aralık seçin."
        )
    if not rows:
        return source, []

    # A repeated observation of the same trade is counted once. For revisions,
    # the newest observation wins, with stable ties across Parquet read orders.
    unique: dict[tuple[int, str], tuple[int | None, FlowTrade]] = {}
    without_id: list[FlowTrade] = []
    for _, stamp, trade_id, price, amount, side, local_ts in rows:
        side = side if side in (Side.BUY.value, Side.SELL.value) else Side.UNKNOWN.value
        trade = FlowTrade(stamp, trade_id, price, amount, side)
        if not trade_id:
            without_id.append(trade)
            continue
        key = stamp, trade_id
        previous = unique.get(key)
        if previous is None or _revision_key(local_ts, trade) > _revision_key(*previous):
            unique[key] = local_ts, trade
    return rows[0][0], [*(trade for _, trade in unique.values()), *without_id]


def _trade_projection(fields: set[str]) -> str:
    if (
        not {"source", "symbol", "price"} <= fields
        or not fields.intersection({"source_ts", "exchange_ts"})
        or not fields.intersection({"amount", "size"})
    ):
        return ""

    def field(name: str, default: str = "NULL") -> str:
        return f'"{name}"' if name in fields else default

    amount = f"coalesce({field('amount')}, {field('size')})"
    scale = f"coalesce({field('price_scale')}, 0)"
    major_price = f"price / pow(10, {scale})"
    base = f"""
        FROM "trade"
        WHERE symbol = $symbol AND source IS NOT NULL AND source <> ''
          AND coalesce({field("prov")},
              CASE WHEN NOT coalesce({field("is_synthetic")}, FALSE)
                    AND coalesce({field("basis")}, 'native') = 'native'
              THEN 'native' ELSE 'derived' END) = 'native'
          AND price > 0 AND isfinite(price)
          AND {amount} > 0 AND isfinite({amount})
          AND {scale} BETWEEN -18 AND 18 AND {major_price} > 0 AND isfinite({major_price})
    """
    projections = []
    for time_field in ("source_ts", "exchange_ts"):
        if time_field not in fields:
            continue
        # Keep the range on the stored columns for Parquet predicate pushdown.
        legacy = ""
        if time_field == "exchange_ts" and "source_ts" in fields:
            legacy = 'AND "source_ts" IS NULL'
        projections.append(f"""
            SELECT source, {time_field} AS time_ns, {field("id")}::VARCHAR AS id,
                   {major_price} AS price, {amount} AS amount,
                   lower({field("side")}::VARCHAR) AS side,
                   {field("local_ts")} AS local_ts
            {base}
              AND {time_field} >= $start AND {time_field} < $end {legacy}
        """)
    return " UNION ALL ".join(projections)


def _revision_key(local_ts: int | None, trade: FlowTrade) -> tuple[bool, int, float, float, str]:
    return local_ts is not None, local_ts or 0, trade.price, trade.amount, trade.side


def _trade_order(trade: FlowTrade) -> tuple[int, tuple[bool, int, str], float, float, str]:
    trade_id = trade.id or ""
    numeric = trade_id.isascii() and trade_id.isdecimal() and len(trade_id) <= 20
    id_order = not numeric, int(trade_id) if numeric else 0, trade_id
    return trade.time_ns, id_order, trade.price, trade.amount, trade.side


@dataclass
class _FlowCell:
    amounts: dict[str, list[float]]
    trades: int = 0

    def add(self, trade: FlowTrade) -> None:
        self.amounts.setdefault(trade.side, []).append(trade.amount)
        self.trades += 1

    def wire(self, index: int) -> JsonObject:
        return {
            "index": index,
            "buy": math.fsum(self.amounts.get(Side.BUY.value, ())),
            "sell": math.fsum(self.amounts.get(Side.SELL.value, ())),
            "unknown": math.fsum(self.amounts.get(Side.UNKNOWN.value, ())),
            "trades": self.trades,
        }


def _footprint(
    symbol: str,
    source: str | None,
    mode: str,
    start: int,
    end: int,
    bar_seconds: int,
    levels: int,
    trades: list[FlowTrade],
    coverage: str,
) -> JsonObject:
    ordered = sorted(trades, key=_trade_order)
    edges: list[float] = []
    if ordered:
        low = min(trade.price for trade in ordered)
        high = max(trade.price for trade in ordered)
        edges = [low + (high - low) * (i / levels) for i in range(levels)]
        edges = list(dict.fromkeys([*edges, high]))
        if len(edges) == 1:
            edges.append(high)

    accumulated = 0.0
    unknown_count = 0
    bars = []
    bar_ns = bar_seconds * NS_PER_SECOND
    try:
        for bucket, group in groupby(ordered, lambda trade: trade.time_ns // bar_ns):
            window = list(group)
            by_level: dict[int, _FlowCell] = {}
            for trade in window:
                index = min(len(edges) - 2, bisect_right(edges, trade.price) - 1)
                if index not in by_level:
                    by_level[index] = _FlowCell({})
                by_level[index].add(trade)
                unknown_count += trade.side == Side.UNKNOWN.value
            cells = [by_level[index].wire(index) for index in sorted(by_level)]
            buy, sell, unknown = (
                math.fsum(cell[side] for cell in cells) for side in ("buy", "sell", "unknown")
            )
            delta = buy - sell if buy or sell else None
            if delta is not None:
                accumulated = math.fsum((accumulated, delta))
            bars.append(
                {
                    "time": bucket * bar_seconds,
                    "open": window[0].price,
                    "high": max(trade.price for trade in window),
                    "low": min(trade.price for trade in window),
                    "close": window[-1].price,
                    "buy": buy,
                    "sell": sell,
                    "unknown": unknown,
                    "delta": delta,
                    "volume": math.fsum((buy, sell, unknown)),
                    "trades": len(window),
                    "cumulativeDelta": accumulated if delta is not None else None,
                    "cells": cells,
                }
            )
    except OverflowError as exc:
        raise ApiError(422, "flow_volume_overflow", "İşlem hacmi hesaplama sınırını aştı.") from exc

    return {
        "symbol": symbol,
        "source": source,
        "mode": mode,
        "start": start,
        "end": end,
        "firstAt": ordered[0].time_ns / NS_PER_SECOND if ordered else None,
        "lastAt": ordered[-1].time_ns / NS_PER_SECOND if ordered else None,
        "tradeCount": len(ordered),
        "unknownSideCount": unknown_count,
        "coverage": coverage,
        "barSeconds": bar_seconds,
        "levels": [{"low": low, "high": high} for low, high in pairwise(edges)],
        "bars": bars,
    }
