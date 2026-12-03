"""Assemble a closed, single-source history window for the Studio simulator."""

# ruff: noqa: RUF001
from __future__ import annotations

import asyncio
import hashlib
import json
import math
import sqlite3
import time
from dataclasses import dataclass
from typing import TYPE_CHECKING

import duckdb

if TYPE_CHECKING:
    from .alert_service import SECONDS, _lake_bounds
    from .backtest import BacktestSettings, parse_settings, simulate
    from .market import WARMUP, ApiError, JsonObject, MarketData, _indicators, _spot_pair, lake_bars
else:
    if __package__:
        from .alert_service import SECONDS, _lake_bounds
        from .backtest import BacktestSettings, parse_settings, simulate
        from .market import (
            WARMUP,
            ApiError,
            JsonObject,
            MarketData,
            _indicators,
            _spot_pair,
            lake_bars,
        )
    else:
        from alert_service import SECONDS, _lake_bounds
        from backtest import BacktestSettings, parse_settings, simulate
        from market import (
            WARMUP,
            ApiError,
            JsonObject,
            MarketData,
            _indicators,
            _spot_pair,
            lake_bars,
        )

MAX_TEST_BARS = 15000
SPOT_PAGE = 800
MAX_PAGES = 21


@dataclass(frozen=True, slots=True)
class TestWindow:
    mode: str
    symbol: str
    interval: str
    start: int
    end: int
    split_at: int | None

    @property
    def step(self) -> int:
        return int(SECONDS[self.interval])

    @property
    def slots(self) -> int:
        return (self.end - self.start + self.step - 1) // self.step


def _parse_window(body: object, now: int) -> TestWindow:
    if not isinstance(body, dict):
        raise ApiError(400, "invalid_test", "Strateji formu okunamadı.")
    mode, symbol, interval = body.get("mode"), body.get("symbol"), body.get("interval")
    start, end, split = body.get("start"), body.get("end"), body.get("splitAt")
    if (
        mode not in ("live", "stock", "lake")
        or not isinstance(symbol, str)
        or not 1 <= len(symbol) <= 120
    ):
        raise ApiError(400, "invalid_symbol", "Geçerli bir veri kaynağı ve sembol seç.")
    if not symbol.isprintable():
        raise ApiError(400, "invalid_symbol", "Sembol okunamadı.")
    if mode == "live":
        _spot_pair(symbol)
    if not isinstance(interval, str) or interval not in SECONDS:
        raise ApiError(400, "invalid_interval", "Geçerli bir bar aralığı seç.")
    if type(start) is not int or type(end) is not int or not 0 <= start < end <= now + 5:
        raise ApiError(400, "invalid_window", "Geçmiş bir başlangıç ve bitiş zamanı seç.")
    if split is not None and (type(split) is not int or not start < split < end):
        raise ApiError(400, "invalid_split", "Doğrulama başlangıcı test aralığının içinde olmalı.")
    window = TestWindow(mode, symbol, interval, start, end, split)
    if window.slots > MAX_TEST_BARS:
        message = "Bir test en çok 15.000 barlık zaman aralığını kapsar. Aralığı kısalt."
        raise ApiError(400, "test_too_large", message)
    return window


async def _spot_history(market: MarketData, window: TestWindow) -> JsonObject:
    before = window.end
    result: JsonObject | None = None
    bar_by_time: dict[int, JsonObject] = {}
    warmup_start = max(0, window.start - (WARMUP + 2) * window.step)
    size = min(SPOT_PAGE, window.slots + WARMUP + 4)
    for _ in range(MAX_PAGES):
        page = await market.bars(window.symbol, window.interval, size, window.mode, before)
        if result is None:
            result = page
        elif page["source"] != result["source"]:
            raise ApiError(409, "source_changed", "Geçmiş okunurken veri sağlayıcısı değişti.")
        batch = page["bars"]
        if not batch:
            break
        if batch[-1]["time"] >= before:
            raise ApiError(502, "invalid_history", "Sağlayıcının geçmiş sayfası ilerlemedi.")
        bar_by_time.update((row["time"], row) for row in batch)
        before = batch[0]["time"]
        prior_count = sum(1 for t in bar_by_time if t < window.start)
        if prior_count >= WARMUP or (window.mode == "live" and before <= warmup_start):
            break
    else:
        raise ApiError(
            502, "incomplete_history", "Geçmişin tamamı alınamadı. Daha kısa aralık seç."
        )
    assert result is not None
    return {**result, "bars": [bar_by_time[t] for t in sorted(bar_by_time)]}


def _ohlc_valid(bar: JsonObject) -> bool:
    o, h, low, c = (bar[key] for key in ("open", "high", "low", "close"))
    return all(math.isfinite(value) and 1e-100 <= value <= 1e100 for value in (o, h, low, c)) and (
        low <= min(o, c) <= max(o, c) <= h
    )


def _market_slots(window: TestWindow, start: int, end: int) -> int | None:
    if window.mode != "live":
        return None
    step = window.step
    offset = 4 * 86400 if window.interval == "1w" else 0
    first_open = (start - offset + step - 1) // step * step + offset
    return max(0, (end - first_open) // step)


def _evaluate(
    page: JsonObject, window: TestWindow, settings: BacktestSettings, now: int
) -> JsonObject:
    valid: list[JsonObject] = []
    prior: list[JsonObject] = []
    close_times = {}
    rejected = 0
    last_close = None
    for bar in page["bars"]:
        if window.mode == "live":
            at = bar["time"]
            closed_at = at + window.step
            closed = bar.get("closed") is True
        else:
            at, closed_at = _lake_bounds(bar, page, window.step)
            closed = (
                bar.get("closed") is True
                if window.mode == "stock"
                else ((bar.get("sampledAt") or 0) >= closed_at)
            )
        if at >= window.end:
            continue
        if not closed or not at < closed_at <= min(window.end, now) or not _ohlc_valid(bar):
            rejected += int(at >= window.start)
            continue
        if last_close is not None and at < last_close:
            raise ApiError(422, "overlapping_bars", "Kaynakta zamanları çakışan barlar var.")
        last_close = closed_at
        close_times[at] = closed_at
        (prior if at < window.start else valid).append({**bar, "time": at})
    if len(valid) > MAX_TEST_BARS:
        raise ApiError(400, "test_too_large", "En çok 15.000 kapanmış bar test edilebilir.")
    if len(valid) < 2:
        raise ApiError(
            422, "no_test_history", "Bu aralıkta en az iki doğrulanmış kapanış gerekiyor."
        )
    warmup = prior[-WARMUP:]
    combined = warmup + valid
    _indicators(combined, len(combined))
    fields = ("time", "open", "high", "low", "close", "volume", "buyVolume", "sellVolume")
    digest = hashlib.sha256(
        json.dumps(
            [[bar.get(key) for key in fields] for bar in combined],
            allow_nan=False,
            separators=(",", ":"),
        ).encode()
    ).hexdigest()
    ranges = (
        [("research", window.start, window.split_at), ("validation", window.split_at, window.end)]
        if window.split_at is not None
        else [("single", window.start, window.end)]
    )
    runs = []
    for name, start, end in ranges:
        visible = [bar for bar in valid if start <= bar["time"] and close_times[bar["time"]] <= end]
        if len(visible) < 2:
            raise ApiError(
                422, "insufficient_split", "Her test dönemi en az iki kapalı bar içermeli."
            )
        if name == "validation":
            # Supply one strictly earlier, non-straddling bar for a first-bar crossover.
            previous = [bar for bar in combined if close_times[bar["time"]] <= start]
            bars = previous[-1:] + visible
        else:
            bars = warmup + visible
        expect = _market_slots(window, start, end)
        kind = page.get("kind")
        is_equity = kind in ("equity", "etf", "index") or (window.mode == "stock" and kind is None)
        _, _, mic = window.symbol.rpartition("@")
        session_hours = {"XIST": 8.0, "XLON": 8.5, "XJPX": 5.0}.get(mic.upper(), 6.5)
        if window.interval == "1w":
            periods_per_year = 52.0
        elif window.interval == "1d":
            periods_per_year = 252.0 if is_equity else 365.0
        else:
            periods_per_year = (
                (252.0 * session_hours * 3600.0) if is_equity else (365.0 * 86400.0)
            ) / window.step
        runs.append(
            {
                "label": name,
                "start": start,
                "end": end,
                "bars": len(visible),
                "firstAt": visible[0]["time"],
                "lastAt": close_times[visible[-1]["time"]],
                "missingBars": max(0, expect - len(visible)) if expect is not None else None,
                "result": simulate(
                    bars,
                    settings,
                    start,
                    end,
                    expected_step=window.step if window.mode == "live" else None,
                    periods_per_year=periods_per_year,
                ),
            }
        )
    return {
        "scope": {
            "mode": window.mode,
            "symbol": window.symbol,
            "interval": window.interval,
            "source": page["source"],
            "currency": page["currency"],
            "start": window.start,
            "end": window.end,
            "splitAt": window.split_at,
            "bars": len(valid),
            "warmupBars": len(warmup),
            "rejectedBars": rejected,
            "dataSha256": digest,
        },
        "runs": runs,
    }


async def run_strategy(market: MarketData, body: object) -> JsonObject:
    now = int(time.time())
    window = _parse_window(body, now)
    assert isinstance(body, dict)
    settings = parse_settings(body.get("settings"))

    def eligible(bar: JsonObject, symbol: JsonObject) -> bool:
        opened, closed = _lake_bounds(bar, {**symbol, "symbol": window.symbol}, window.step)
        return bool(opened < closed <= min(window.end, now, bar["sampledAt"]))

    try:
        async with asyncio.timeout(40):
            if window.mode != "lake":
                page = await _spot_history(market, window)
            else:
                page = await asyncio.to_thread(
                    lake_bars,
                    market.data_dir,
                    window.symbol,
                    window.interval,
                    MAX_TEST_BARS + WARMUP + 1,
                    window.end,
                    source_eligible=eligible,
                )
            return await asyncio.to_thread(_evaluate, page, window, settings, now)
    except TimeoutError as exc:
        raise ApiError(504, "test_timeout", "Geçmiş sorgusu zaman aşımına uğradı.") from exc
    except (duckdb.Error, sqlite3.Error, OSError) as exc:
        raise ApiError(503, "archive_unavailable", "Arşiv veritabanı şu anda okunamıyor.") from exc
