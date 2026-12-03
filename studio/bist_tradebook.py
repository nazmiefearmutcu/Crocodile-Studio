"""Import exact continuous-session directional lots from BIST DataStore trade books."""

# ruff: noqa: RUF001
from __future__ import annotations

import contextlib
import re
import sqlite3
import tempfile
import zlib
from collections.abc import Iterator
from datetime import UTC, date, datetime, time
from decimal import Context, Decimal
from pathlib import Path, PurePosixPath
from typing import IO
from zipfile import BadZipFile, ZipFile
from zoneinfo import ZoneInfo

BIST_SOURCE = "bist_datastore_tradebook"
_DATABASE = "bist-volume-delta.sqlite3"
# The product is sold as a full monthly equity-market file. Read both the
# documented spelling and the variant in the Turkish portal's rendered spec.
_FILE = re.compile(r"PP_GUNICII?SLEM\.M\.(\d{6})\.(ZIP|CSV)", re.IGNORECASE | re.ASCII)
_TICKER = re.compile(r"([A-Z][A-Z0-9]{0,19})(?:@XIST)?", re.ASCII)
_CLOCK = re.compile(rb"[0-9]{2}:[0-9]{2}:[0-9]{2}")
_INTEGER = re.compile(rb"[0-9]{1,20}")
_PRICE = re.compile(rb"[0-9]{1,20}(?:\.[0-9]{1,10})?")
_PRICE_CONTEXT = Context(prec=30)
_ISTANBUL = ZoneInfo("Europe/Istanbul")
_JS_MAX_SAFE_INT = 2**53 - 1
_MAX_FILE_BYTES = 32 * 1024**3
_MAX_LINE_BYTES = 8192
_BATCH = 8000
_CONTINUOUS = b"P_SUREKLI_ISLEM"
_AUTOMATCH = {b"1", b"9"}
_CORRECTION = {b"16", b"18", b"132", b"136", b"137"}

_CREATE_VOLUME = """
    CREATE TABLE IF NOT EXISTS daily_volume (
        symbol TEXT NOT NULL,
        time INTEGER NOT NULL,
        buy INTEGER NOT NULL,
        sell INTEGER NOT NULL,
        trades INTEGER NOT NULL,
        PRIMARY KEY (symbol, time)
    ) WITHOUT ROWID
"""
_CREATE_LEGS = """
    CREATE TABLE legs (
        day TEXT NOT NULL,
        deal BLOB NOT NULL,
        side BLOB NOT NULL,
        role BLOB NOT NULL,
        qty INTEGER NOT NULL,
        price TEXT NOT NULL,
        clock BLOB NOT NULL,
        leg_id BLOB NOT NULL,
        conflict INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, deal, side)
    ) WITHOUT ROWID
"""
_INSERT_LEG = """
    INSERT INTO legs (day, deal, side, role, qty, price, clock, leg_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (day, deal, side) DO UPDATE SET conflict = 1
    WHERE (legs.role, legs.qty, legs.price, legs.clock, legs.leg_id) <>
          (excluded.role, excluded.qty, excluded.price, excluded.clock, excluded.leg_id)
"""
_DAILY = """
    WITH paired AS (
        SELECT day, min(qty) AS qty,
            max(CASE WHEN side = x'41' AND role = x'41' THEN qty ELSE 0 END) AS buy,
            (count(*) = 2 AND count(DISTINCT role) = 2 AND min(qty) = max(qty)
                AND min(price) = max(price) AND min(clock) = max(clock)
                AND max(conflict) = 0) AS complete
        FROM legs
        GROUP BY day, deal
    )
    SELECT day, sum(CASE WHEN complete THEN buy ELSE 0 END),
        sum(CASE WHEN complete THEN qty - buy ELSE 0 END),
        sum(complete), sum(NOT complete)
    FROM paired
    GROUP BY day
    ORDER BY day
"""

type _Leg = tuple[str, bytes, bytes, bytes, int, str, bytes, bytes]


class TradebookError(ValueError):
    """The file does not conform to the supported DataStore format."""


def _symbol(symbol: str) -> str:
    ticker = _TICKER.fullmatch(symbol.strip().upper())
    if ticker is None:
        raise TradebookError("Bir BIST hisse kodu girin.")
    return f"{ticker[1]}@XIST"


@contextlib.contextmanager
def _stream(path: Path, filename: str, month: str) -> Iterator[IO[bytes]]:
    if path.stat().st_size > _MAX_FILE_BYTES:
        raise TradebookError("İşlem defteri boyut sınırını aşıyor.")
    if filename.lower().endswith(".csv"):
        with path.open("rb") as raw:
            yield raw
        return
    try:
        with ZipFile(path) as archive:
            matches = [
                member
                for member in archive.infolist()
                if (pattern := _FILE.fullmatch(PurePosixPath(member.filename).name))
                and pattern[1] == month
                and pattern[2].lower() == "csv"
            ]
            if len(matches) != 1:
                raise TradebookError("ZIP içinde aynı aya ait tek bir BIST işlem defteri olmalı.")
            member = matches[0]
            if member.file_size > _MAX_FILE_BYTES or member.flag_bits & 1:
                raise TradebookError("ZIP içindeki CSV çok büyük veya şifreli.")
            with archive.open(member) as raw:
                yield raw
    except (BadZipFile, RuntimeError, NotImplementedError, zlib.error, EOFError) as exc:
        raise TradebookError("BIST işlem defteri ZIP dosyası okunamadı.") from exc


def _leg(row: list[bytes], day: str) -> _Leg | None:
    deal, side, qty, price, clock, role, leg_id = (row[i].strip() for i in (2, 4, 5, 6, 9, 14, 15))
    if (
        not 0 < len(deal) <= 20
        or side not in {b"A", b"S"}
        or role not in {b"A", b"P"}
        or not _INTEGER.fullmatch(qty)
        or not _PRICE.fullmatch(price)
        or not _CLOCK.fullmatch(clock)
    ):
        return None
    value = int(qty)
    decimal_price = Decimal(price.decode("ascii"))
    if not 0 < value <= _JS_MAX_SAFE_INT or decimal_price <= 0:
        return None
    try:
        time.fromisoformat(clock.decode("ascii"))
    except ValueError:
        return None
    return day, deal, side, role, value, str(decimal_price.normalize(_PRICE_CONTEXT)), clock, leg_id


def _load_legs(
    raw: IO[bytes], stage: sqlite3.Connection, month: str, ticker: bytes
) -> tuple[set[str], set[str]]:
    earliest = date(int(month[:4]), int(month[4:]), 1)
    today = datetime.now(_ISTANBUL).date()
    seen: dict[bytes, date] = {}
    skipped: set[str] = set()
    batch: list[_Leg] = []
    total = 0
    for number, line in enumerate(iter(lambda: raw.readline(_MAX_LINE_BYTES + 1), b""), 1):
        total += len(line)
        if len(line) > _MAX_LINE_BYTES or total > _MAX_FILE_BYTES:
            raise TradebookError("İşlem defteri boyut sınırını aşıyor.")
        if number == 1:
            line = line.removeprefix(b"\xef\xbb\xbf")
        if not line.strip():
            continue
        row = line.split(b";")
        if len(row) != 21:
            raise TradebookError(f"BIST işlem defteri {number}. satırda 21 alan içermiyor.")
        if row[1].strip() != ticker:
            continue
        raw_day = row[0].strip()
        if raw_day not in seen:
            try:
                day = date.fromisoformat(raw_day.decode("ascii"))
            except ValueError as exc:
                raise TradebookError(
                    f"BIST işlem defterinde {number}. satırın tarihi geçersiz."
                ) from exc
            if day.replace(day=1) != earliest or day.isoformat().encode("ascii") != raw_day:
                raise TradebookError(f"BIST işlem defterinde {number}. satır dosya ayına uymuyor.")
            seen[raw_day] = day
        session_day = seen[raw_day]
        day_key = session_day.isoformat()
        if day_key in skipped:
            continue
        source, session, status, update = (row[i].strip() for i in (10, 11, 12, 19))
        if session_day >= today or source in _CORRECTION:
            skipped.add(day_key)
            continue
        if session != _CONTINUOUS or source not in _AUTOMATCH:
            continue
        # The public schema provides an update number, but no cancellation
        # discriminator that can certify a reconstructed deal after a revision.
        leg = _leg(row, day_key) if status == b"1" and update in {b"", b"1"} else None
        if leg is None:
            skipped.add(day_key)
            continue
        batch.append(leg)
        if len(batch) >= _BATCH:
            stage.executemany(_INSERT_LEG, batch)
            batch.clear()
    stage.executemany(_INSERT_LEG, batch)
    return {day.isoformat() for day in seen.values()}, skipped


def _chart_day(day: str) -> int:
    # The file date is the Istanbul trading date. Chart daily keys are that
    # calendar date stamped at UTC midnight, not the instant of local midnight.
    return int(datetime.fromisoformat(day).replace(tzinfo=UTC).timestamp())


def import_tradebook(
    state_dir: Path, file_path: Path, filename: str, symbol: str
) -> dict[str, object]:
    """Persist daily net aggressor lots from complete pairs, atomically by symbol and day."""
    canonical = _symbol(symbol)
    match = _FILE.fullmatch(filename)
    if match is None or not 1 <= int(match[1][4:]) <= 12 or int(match[1][:4]) < 2015:
        raise TradebookError("PP_GUNICIISLEM.M.YYYYAA adlı BIST CSV veya ZIP dosyasını seçin.")
    month = match[1]
    state_dir.mkdir(parents=True, exist_ok=True)
    ticker = canonical.removesuffix("@XIST").encode("ascii") + b".E"
    with tempfile.TemporaryDirectory(prefix="bist-", dir=state_dir) as scratch:
        with contextlib.closing(sqlite3.connect(Path(scratch) / "legs.sqlite3")) as stage:
            stage.execute(_CREATE_LEGS)
            with _stream(file_path, filename, month) as raw:
                observed_days, uncertain_days = _load_legs(raw, stage, month, ticker)
            try:
                daily = stage.execute(_DAILY).fetchall()
            except sqlite3.OperationalError as exc:
                raise TradebookError(
                    "BIST işlem defteri miktar toplamları desteklenen sınırı aşıyor."
                ) from exc
    imported = [
        (day, buy, sell, trades)
        for day, buy, sell, trades, incomplete in daily
        if day not in uncertain_days
        and not incomplete
        and trades > 0
        and buy + sell <= _JS_MAX_SAFE_INT
    ]
    skipped = observed_days - {day for day, *_ in imported}
    if imported:
        with (
            contextlib.closing(sqlite3.connect(state_dir / _DATABASE, timeout=2)) as database,
            database,
        ):
            database.execute("PRAGMA journal_mode = WAL")
            database.execute(_CREATE_VOLUME)
            database.executemany(
                """
                INSERT INTO daily_volume (symbol, time, buy, sell, trades) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (symbol, time) DO UPDATE SET
                    buy = excluded.buy, sell = excluded.sell, trades = excluded.trades
                """,
                [
                    (canonical, _chart_day(day), buy, sell, trades)
                    for day, buy, sell, trades in imported
                ],
            )
    return {
        "symbol": canonical,
        "importedDays": len(imported),
        "skippedDays": len(skipped),
        "firstDate": imported[0][0] if imported else None,
        "lastDate": imported[-1][0] if imported else None,
        "matchedTrades": sum(item[3] for item in imported),
    }


def read_tradebook_delta(
    state_dir: Path, symbol: str, start: int, end: int
) -> list[dict[str, object]]:
    database_path = state_dir / _DATABASE
    if not database_path.is_file():
        return []
    canonical = _symbol(symbol)
    uri = f"{database_path.resolve().as_uri()}?mode=ro"
    with contextlib.closing(sqlite3.connect(uri, uri=True)) as db:
        if db.execute("SELECT 1 FROM sqlite_schema WHERE name = 'daily_volume'").fetchone() is None:
            return []
        rows = db.execute(
            """
            SELECT time, buy, sell, trades FROM daily_volume
            WHERE symbol = ? AND time BETWEEN ? AND ? ORDER BY time
            """,
            (canonical, start, end),
        ).fetchall()
    return [
        {
            "time": stamp,
            "delta": buy - sell,
            "volume": buy + sell,
            "buyVolume": buy,
            "sellVolume": sell,
            "trades": trades,
        }
        for stamp, buy, sell, trades in rows
    ]
