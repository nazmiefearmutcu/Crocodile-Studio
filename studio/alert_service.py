"""Persistent closed-bar alerts for the loopback Studio server."""

# ruff: noqa: RUF001
from __future__ import annotations

import asyncio
import json
import logging
import math
import re
import sqlite3
import time
from collections import defaultdict
from collections.abc import Iterable
from contextlib import closing
from datetime import UTC, datetime, timedelta
from operator import ge, gt, le, lt
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import UUID, uuid4

from crocodile.core.markets.calendar import CalendarQuality, calendar_for
from crocodile.core.markets.errors import MarketError

if TYPE_CHECKING:
    from .market import ApiError, JsonObject, MarketData, _spot_pair
else:
    if __package__:
        from .market import ApiError, JsonObject, MarketData, _spot_pair
    else:
        from market import ApiError, JsonObject, MarketData, _spot_pair

log = logging.getLogger(__name__)
MONITOR_SECONDS = 15
HISTORY = 240
MAX_RULES = 100
SECONDS = {
    "1s": 1,
    "1m": 60,
    "5m": 300,
    "15m": 900,
    "30m": 1800,
    "1h": 3600,
    "4h": 14400,
    "1d": 86400,
    "1w": 604800,
}
FIELDS = frozenset(
    {
        "close",
        "rsi14",
        "ema20",
        "sma50",
        "macd",
        "signal",
        "histogram",
        "upper",
        "lower",
        "volume",
        "delta",
    }
)
COMPARISONS = {"gt": gt, "ge": ge, "lt": lt, "le": le}
OPERATORS = frozenset({*COMPARISONS, "cross-up", "cross-down"})


def _invalid(message: str) -> ApiError:
    return ApiError(400, "invalid_alert", message)


def _finite(value: object) -> float | None:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        try:
            number = float(value)
        except OverflowError:
            return None
        return number if math.isfinite(number) else None
    return None


def parse_rule(body: object) -> JsonObject:
    if not isinstance(body, dict):
        raise _invalid("Alarm formu okunamadı.")
    name = body.get("name")
    symbol = body.get("symbol")
    mode = body.get("mode")
    interval = body.get("interval")
    repeat = body.get("repeat")
    match = body.get("match")
    conditions = body.get("conditions")
    if not isinstance(name, str) or not 1 <= len(name.strip()) <= 70 or not name.isprintable():
        raise _invalid("En fazla 70 karakterlik bir alarm adı gir.")
    if not isinstance(symbol, str) or not 1 <= len(symbol) <= 120 or not symbol.isprintable():
        raise _invalid("Geçerli bir sembol seç.")
    if mode == "live":
        _spot_pair(symbol)
    elif mode == "stock":
        if TYPE_CHECKING:
            from .stocks import BAR_SECONDS, _selection
        elif __package__:
            from .stocks import BAR_SECONDS, _selection
        else:
            from stocks import BAR_SECONDS, _selection
        if not isinstance(interval, str) or interval not in BAR_SECONDS:
            raise _invalid("Hisseler için desteklenen bir zaman aralığı seçin.")
        _, _, known = _selection(symbol)
        if known is not None and known.info.kind == "bond" and interval not in ("1d", "1w"):
            raise _invalid("Tahvil verileri için yalnızca günlük veya haftalık aralık desteklenir.")
    elif mode != "lake":
        raise _invalid("Geçerli bir veri kaynağı seç.")
    if (
        not isinstance(interval, str)
        or interval not in SECONDS
        or type(repeat) is not bool
        or match not in ("all", "any")
    ):
        raise _invalid("Zaman aralığını ve alarm tetikleme biçimini seç.")
    return {
        "name": name.strip(),
        "symbol": symbol,
        "mode": mode,
        "interval": interval,
        "repeat": repeat,
        "match": match,
        "conditions": parse_conditions(conditions),
        "enabled": True,
    }


def parse_conditions(conditions: object) -> list[JsonObject]:
    if not isinstance(conditions, list) or not 1 <= len(conditions) <= 5:
        raise _invalid("Bir ile beş arasında koşul ekle.")
    parsed = []
    for condition in conditions:
        if not isinstance(condition, dict):
            raise _invalid("Geçerli bir koşul gir.")
        field = condition.get("field")
        operator = condition.get("operator")
        target = condition.get("target")
        if not isinstance(field, str) or field not in FIELDS:
            raise _invalid("Desteklenen bir gösterge seç.")
        if not isinstance(operator, str) or operator not in OPERATORS:
            raise _invalid("Desteklenen bir karşılaştırma seç.")
        if isinstance(target, str):
            if target not in FIELDS:
                raise _invalid("Desteklenen bir karşılaştırma göstergesi seç.")
        elif _finite(target) is None:
            raise _invalid("Geçerli bir sayı gir.")
        parsed.append({"field": field, "operator": operator, "target": target})
    return parsed


def _measure(bar: JsonObject, field: str) -> float | None:
    if field == "delta":
        buy, sell = _finite(bar.get("buyVolume")), _finite(bar.get("sellVolume"))
        return buy - sell if buy is not None and sell is not None else None
    return _finite(bar.get(field))


def condition_result(
    condition: JsonObject, current: JsonObject, previous: JsonObject | None
) -> JsonObject:
    field, operator, target = condition["field"], condition["operator"], condition["target"]
    value = _measure(current, field)
    threshold = _measure(current, target) if isinstance(target, str) else target
    result = None
    if value is not None and threshold is not None:
        if compare := COMPARISONS.get(operator):
            result = compare(value, threshold)
        elif previous:
            before = _measure(previous, field)
            previous_threshold = _measure(previous, target) if isinstance(target, str) else target
            if before is not None and previous_threshold is not None:
                if operator == "cross-up":
                    result = before < previous_threshold and value >= threshold
                else:
                    result = before > previous_threshold and value <= threshold
    return {
        "field": field,
        "operator": operator,
        "value": value,
        "target": threshold,
        "matched": result,
    }


class AlertStore:
    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self.path = path
        with closing(self._connect()) as connection, connection:
            connection.executescript("""
                PRAGMA journal_mode = WAL;
                CREATE TABLE IF NOT EXISTS rules (
                    id TEXT PRIMARY KEY, definition TEXT NOT NULL, created INTEGER NOT NULL,
                    after_bar INTEGER NOT NULL, cursor INTEGER, checked INTEGER, error TEXT,
                    prior_match INTEGER, last_source TEXT, revision INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS events (
                    sequence INTEGER PRIMARY KEY AUTOINCREMENT, rule_id TEXT NOT NULL,
                    bar_time INTEGER NOT NULL, observed INTEGER NOT NULL, payload TEXT NOT NULL,
                    UNIQUE (rule_id, bar_time)
                );
            """)
            connection.execute("BEGIN IMMEDIATE")
            fields = {row["name"] for row in connection.execute("PRAGMA table_info(rules)")}
            if "last_source" not in fields:
                connection.execute("ALTER TABLE rules ADD COLUMN last_source TEXT")

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path, timeout=2)
        connection.row_factory = sqlite3.Row
        return connection

    @staticmethod
    def _wire(row: sqlite3.Row) -> JsonObject:
        return {
            **json.loads(row["definition"]),
            "id": row["id"],
            "createdAt": row["created"],
            "lastBarAt": row["cursor"],
            "checkedAt": row["checked"],
            "error": row["error"],
        }

    def snapshot(self) -> JsonObject:
        with closing(self._connect()) as connection:
            rules = connection.execute("SELECT * FROM rules ORDER BY created DESC, id").fetchall()
            events = connection.execute(
                "SELECT * FROM events ORDER BY sequence DESC LIMIT 200"
            ).fetchall()
        return {
            "rules": [self._wire(row) for row in rules],
            "events": [
                {
                    **json.loads(row["payload"]),
                    "id": row["sequence"],
                    "ruleId": row["rule_id"],
                    "barTime": row["bar_time"],
                    "observedAt": row["observed"],
                }
                for row in events
            ],
        }

    def work(self) -> list[sqlite3.Row]:
        with closing(self._connect()) as connection:
            return connection.execute("SELECT * FROM rules ORDER BY created, id").fetchall()

    def insert(self, body: object) -> JsonObject:
        definition = parse_rule(body)
        now = int(time.time())
        identifier = str(uuid4())
        with closing(self._connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            if connection.execute("SELECT count(*) FROM rules").fetchone()[0] >= MAX_RULES:
                raise _invalid("Bu çalışma alanında en fazla 100 alarm saklanabilir.")
            connection.execute(
                "INSERT INTO rules (id, definition, created, after_bar) VALUES (?, ?, ?, ?)",
                (identifier, json.dumps(definition), now, now - SECONDS[definition["interval"]]),
            )
        return {**definition, "id": identifier, "createdAt": now}

    def set_enabled(self, identifier: str, enabled: bool) -> None:
        with closing(self._connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            row = connection.execute("SELECT * FROM rules WHERE id = ?", (identifier,)).fetchone()
            if row is None:
                raise ApiError(404, "unknown_alert", "Alarm bulunamadı.")
            definition = json.loads(row["definition"])
            if definition["enabled"] == enabled:
                return
            definition["enabled"] = enabled
            baseline = int(time.time()) - SECONDS[definition["interval"]]
            connection.execute(
                """
                UPDATE rules SET definition = ?, after_bar = ?, error = NULL,
                    prior_match = NULL, revision = revision + 1 WHERE id = ?
                """,
                (json.dumps(definition), baseline, identifier),
            )

    def delete(self, identifier: str) -> None:
        with closing(self._connect()) as connection, connection:
            connection.execute("DELETE FROM rules WHERE id = ?", (identifier,))
            connection.execute("DELETE FROM events WHERE rule_id = ?", (identifier,))

    def import_legacy(self, entries: object) -> None:
        if not isinstance(entries, list) or len(entries) > MAX_RULES:
            raise _invalid("Alarmlar içe aktarılamadı.")
        now = int(time.time())
        with closing(self._connect()) as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            existing = {row[0] for row in connection.execute("SELECT id FROM rules")}
            parsed = []
            for item in entries:
                if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                    raise _invalid("Eski alarm kimliği okunamadı.")
                try:
                    identifier = str(UUID(item["id"]))
                except ValueError as exc:
                    raise _invalid("Eski alarm kimliği okunamadı.") from exc
                if identifier in existing:
                    continue
                definition = parse_rule(
                    {
                        "name": "Fiyat alarmı",
                        "symbol": item.get("symbol"),
                        "mode": "live",
                        "interval": "1m",
                        "repeat": False,
                        "match": "all",
                        "conditions": [
                            {
                                "field": "close",
                                "operator": "cross-down"
                                if item.get("direction") == "down"
                                else "cross-up",
                                "target": item.get("price"),
                            }
                        ],
                    }
                )
                fired_at = _finite(item.get("firedAt"))
                if fired_at is not None and not 0 < fired_at <= now + 86400:
                    raise _invalid("Eski alarm zamanı geçerli değil.")
                definition["enabled"] = fired_at is None
                parsed.append(
                    (identifier, definition, fired_at, _finite(item.get("triggeredPrice")))
                )
                existing.add(identifier)
            if len(existing) > MAX_RULES:
                raise _invalid("Eski alarmları taşımak için önce alarm listesinde yer aç.")
            for identifier, definition, fired_at, observed in parsed:
                connection.execute(
                    "INSERT INTO rules (id, definition, created, after_bar) VALUES (?, ?, ?, ?)",
                    (identifier, json.dumps(definition), now, now - 60),
                )
                if fired_at is not None:
                    payload = {
                        "name": definition["name"],
                        "symbol": definition["symbol"],
                        "interval": "1m",
                        "mode": "live",
                        "source": "binance",
                        "close": observed,
                        "conditions": [],
                    }
                    connection.execute(
                        "INSERT INTO events (rule_id,bar_time,observed,payload)"
                        " VALUES (?, ?, ?, ?)",
                        (identifier, int(fired_at), int(fired_at), json.dumps(payload)),
                    )

    def checkpoint(
        self,
        row: sqlite3.Row,
        rule: JsonObject,
        now: int,
        cursor: int | None,
        matched: bool | None,
        error: str | None,
        source: str | None,
        events: Iterable[tuple[int, JsonObject]],
    ) -> None:
        with closing(self._connect()) as connection, connection:
            update = connection.execute(
                """
                UPDATE rules SET definition=?, cursor=?, checked=?, prior_match=?, error=?,
                    last_source=?, revision=revision+1 WHERE id=? AND revision=?
                """,
                (
                    json.dumps(rule),
                    cursor,
                    now,
                    matched,
                    error,
                    source,
                    row["id"],
                    row["revision"],
                ),
            )
            if update.rowcount:
                connection.executemany(
                    """
                    INSERT OR IGNORE INTO events (rule_id, bar_time, observed, payload)
                    VALUES (?, ?, ?, ?)
                    """,
                    (
                        (row["id"], bar_time, now, json.dumps(payload))
                        for bar_time, payload in events
                    ),
                )
                connection.execute(
                    """
                    DELETE FROM events
                    WHERE sequence NOT IN (
                        SELECT sequence FROM events ORDER BY sequence DESC LIMIT 1000
                    )
                    """
                )


_US_BARE_TICKER = re.compile(r"^[A-Z][A-Z0-9]{0,5}(?:[.-][A-Z])?$")


def _lake_bounds(bar: JsonObject, page: JsonObject, interval: int) -> tuple[int, int]:
    start = bar["time"]
    if interval == 86400 and page.get("kind") in ("equity", "etf"):
        _, sep, tail = page["symbol"].rpartition("@")
        mic = tail if sep else ""
        if (
            not mic
            and page.get("currency") == "USD"
            and bool(_US_BARE_TICKER.fullmatch(page["symbol"].strip().upper()))
        ):
            mic = "XNYS"
        if mic:
            try:
                session = (datetime(1970, 1, 1, tzinfo=UTC) + timedelta(seconds=start)).date()
                calendar = calendar_for(mic)
                if calendar.is_session(session):
                    scheduled_open = start
                    if calendar.quality_for(session) != CalendarQuality.WEEKDAY_FALLBACK:
                        scheduled_open = int(calendar.session_open_utc(session).timestamp())
                    return (
                        scheduled_open,
                        int(calendar.session_close_utc(session).timestamp()),
                    )
            except (MarketError, ValueError, OverflowError):
                pass
    return start, start + interval


def _lake_close(bar: JsonObject, page: JsonObject, interval: int) -> int:
    return _lake_bounds(bar, page, interval)[1]


def evaluate(
    row: sqlite3.Row, rule: JsonObject, page: JsonObject, now: int
) -> tuple[int | None, bool | None, list[tuple[int, JsonObject]], str | None]:
    interval = SECONDS[rule["interval"]]
    if rule["mode"] != "lake":
        closed = [bar for bar in page["bars"] if bar.get("closed") is True]
    else:
        closed = [
            bar
            for bar in page["bars"]
            if _lake_close(bar, page, interval) <= min(now, bar.get("sampledAt") or 0)
        ]
    cursor = row["cursor"]
    prior = None if row["prior_match"] is None else bool(row["prior_match"])
    events: list[tuple[int, JsonObject]] = []
    error = None
    if not closed:
        return cursor, prior, events, "Kaynakta kapanışı doğrulanabilen bar yok."
    if row["last_source"] is not None and page["source"] != row["last_source"]:
        latest = closed[-1]["time"]
        return (
            max(cursor if cursor is not None else latest, latest),
            None,
            events,
            ("Arşiv sağlayıcısı değişti. Alarm yeni kaynağın sonraki barıyla devam edecek."),
        )
    cutoff = max(row["after_bar"], cursor if cursor is not None else row["after_bar"])
    if closed[-1]["time"] <= cutoff:
        return cursor, prior, events, None
    if len(closed) >= HISTORY - 1 and cutoff < closed[0]["time"]:
        error = "İzleme aralığı son 240 barı aştı. Son pencereden devam edildi."
    previous = None
    for bar in closed:
        if bar["time"] > cutoff:
            if (
                rule["mode"] == "live"
                and previous is not None
                and bar["time"] - previous["time"] != interval
            ):
                previous = None
            results = [
                condition_result(condition, bar, previous) for condition in rule["conditions"]
            ]
            values = [result["matched"] for result in results]
            if rule["match"] == "all":
                matched = False if False in values else None if None in values else True
            else:
                matched = True if True in values else None if None in values else False
            if matched is None and error is None:
                error = "Bazı koşullar için kaynakta yeterli veri yok."
            if matched is True and prior is not True:
                events.append(
                    (
                        bar["time"],
                        {
                            "name": rule["name"],
                            "symbol": rule["symbol"],
                            "interval": rule["interval"],
                            "mode": rule["mode"],
                            "source": page["source"],
                            "close": bar["close"],
                            "conditions": results,
                        },
                    )
                )
                if not rule["repeat"]:
                    rule["enabled"] = False
            cursor = bar["time"]
            if matched is not None:
                prior = matched
            if not rule["enabled"]:
                break
        previous = bar
    return cursor, prior, events, error


class AlertMonitor:
    def __init__(self, store: AlertStore, market: MarketData) -> None:
        self.store = store
        self.market = market
        self.last_cycle: int | None = None

    async def _group(
        self, key: tuple[str, str, str], rules: list[tuple[sqlite3.Row, JsonObject]]
    ) -> None:
        mode, symbol, interval = key
        now = int(time.time())
        try:
            page = await self.market.bars(symbol, interval, HISTORY, mode, None)
        except ApiError as error:
            for row, rule in rules:
                await asyncio.to_thread(
                    self.store.checkpoint,
                    row,
                    rule,
                    now,
                    row["cursor"],
                    row["prior_match"],
                    str(error),
                    row["last_source"],
                    (),
                )
            return
        now = int(time.time())
        for row, rule in rules:
            cursor, prior, events, eval_error = evaluate(row, rule, page, now)
            await asyncio.to_thread(
                self.store.checkpoint,
                row,
                rule,
                now,
                cursor,
                prior,
                eval_error,
                page["source"] or row["last_source"],
                events,
            )

    async def cycle(self) -> None:
        groups: dict[tuple[str, str, str], list[tuple[sqlite3.Row, JsonObject]]] = defaultdict(list)
        rows = await asyncio.to_thread(self.store.work)
        for row in rows:
            rule = self.store._wire(row)
            if rule["enabled"]:
                definition = json.loads(row["definition"])
                groups[(rule["mode"], rule["symbol"], rule["interval"])].append((row, definition))
        items = list(groups.items())
        for index in range(0, len(items), 4):
            results = await asyncio.gather(
                *(self._group(key, rules) for key, rules in items[index : index + 4]),
                return_exceptions=True,
            )
            for (key, _), outcome in zip(items[index : index + 4], results, strict=True):
                if isinstance(outcome, BaseException):
                    if isinstance(outcome, asyncio.CancelledError):
                        raise outcome
                    log.warning("Alert group %s failed unexpectedly", key, exc_info=outcome)
        self.last_cycle = int(time.time())

    async def run(self) -> None:
        while True:
            try:
                await self.cycle()
            except Exception:
                log.exception("Studio alert monitor cycle failed")
            await asyncio.sleep(MONITOR_SECONDS)
