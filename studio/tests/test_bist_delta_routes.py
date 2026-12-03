"""Check the local BIST upload and imported delta path."""

from __future__ import annotations

import asyncio
import os
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from zipfile import ZipFile

import pytest
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from studio import bist_tradebook, server, stock_delta
from studio.market import ResponseCache

IMPORT_URL = "/api/volume-delta/import-bist?symbol=THYAO&filename=PP_GUNICIISLEM.M.202611.csv"
DELTA_URL = "/api/volume-delta?symbol=THYAO%40XIST&interval=1d&start=1795392000&end=1795392000"
BINARY = {"Content-Type": "application/octet-stream"}
TRADEBOOK = "PP_GUNICIISLEM.M.202511.csv"
NOVEMBER_26 = int(datetime(2025, 11, 26, tzinfo=UTC).timestamp())
NOVEMBER_27 = int(datetime(2025, 11, 27, tzinfo=UTC).timestamp())


def _trade_leg(
    day: str, deal: str, side: str, role: str, qty: int, *, session: str = "P_SUREKLI_ISLEM"
) -> str:
    stamp = "11:42:09"
    return ";".join(
        [
            day,
            "THYAO.E",
            deal,
            "",
            side,
            str(qty),
            "314.00",
            str(314 * qty),
            "O1",
            stamp,
            "1",
            session,
            "1",
            "",
            role,
            f"{deal}{side}",
            "23",
            f"{day} {stamp}",
            "H",
            "1",
            f"{day} {stamp}",
        ]
    )


def _client(state: Path, data: Path) -> TestClient[Any, Any]:
    app = web.Application(middlewares=[server._local_requests], client_max_size=96_000)
    app[server.STATE_DIR] = state
    app[server.BIST_IMPORT_SLOT] = asyncio.Semaphore(1)
    app[server.MARKET] = cast(Any, SimpleNamespace(data_dir=data, cache=ResponseCache()))
    app.router.add_post("/api/volume-delta/import-bist", server._import_bist_delta)
    app.router.add_get("/api/volume-delta", server._volume_delta)
    return TestClient(TestServer(app))


async def test_large_local_upload_immediately_appears_in_stock_delta(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    data = b"x" * 120_000
    imports: list[Path] = []
    point = {
        "time": 1795392000,
        "buyVolume": 40,
        "sellVolume": 50,
        "volume": 90,
        "delta": -10,
    }

    def importer(state: Path, upload: Path, name: str, symbol: str) -> dict[str, Any]:
        assert state == tmp_path
        assert name == "PP_GUNICIISLEM.M.202611.csv"
        assert symbol == "THYAO"
        assert upload.read_bytes() == data
        imports.append(upload)
        return {"symbol": "THYAO@XIST", "importedDays": 1}

    def tradebook(state: Path, symbol: str, start: int, end: int) -> list[dict[str, Any]]:
        assert state == tmp_path
        assert symbol == "THYAO@XIST"
        assert start == end == 1795392000
        return [point] if imports else []

    monkeypatch.setattr(server, "import_tradebook", importer)
    monkeypatch.setattr(stock_delta, "read_tradebook_delta", tradebook)
    async with _client(tmp_path, tmp_path / "no-data") as client:
        empty = await client.get(DELTA_URL)
        assert (await empty.json())["reason"] == "no_coverage"

        uploaded = await client.post(IMPORT_URL, data=data, headers=BINARY)
        assert uploaded.status == 201
        assert (await uploaded.json())["importedDays"] == 1
        assert not imports[0].exists()

        delta = await client.get(DELTA_URL)
        assert await delta.json() == {
            "symbol": "THYAO@XIST",
            "source": bist_tradebook.BIST_SOURCE,
            "interval": "1d",
            "method": "native_directional_volume",
            "bars": [point],
            "reason": None,
        }


async def test_bist_upload_checks_origin_and_size_for_streamed_data(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(server, "BIST_IMPORT_LIMIT", 4)

    def unexpected(*args: object) -> None:
        raise AssertionError("invalid request reached the importer")

    async def oversized() -> AsyncIterator[bytes]:
        yield b"ab"
        yield b"cde"

    monkeypatch.setattr(server, "import_tradebook", unexpected)
    async with _client(tmp_path, tmp_path) as client:
        foreign = await client.post(
            IMPORT_URL, data=b"x", headers={**BINARY, "Origin": "https://example.com"}
        )
        assert foreign.status == 403
        large = await client.post(IMPORT_URL, data=oversized(), headers=BINARY)
        assert large.status == 413
        assert (await large.json())["error"]["code"] == "bist_file_too_large"
        assert not os.listdir(tmp_path)


async def test_tradebook_import_pairs_once_and_preserves_prior_days(tmp_path: Path) -> None:
    buy = _trade_leg("2025-11-26", "1", "A", "A", 1000)
    counterpart = _trade_leg("2025-11-26", "1", "S", "P", 1000)
    sell = _trade_leg("2025-11-27", "2", "S", "A", 400)
    passive_buy = _trade_leg("2025-11-27", "2", "A", "P", 400)
    auction = _trade_leg("2025-11-27", "3", "A", "A", 9000, session="P_ACILIS")
    archive = tmp_path / "tradebook.zip"
    with ZipFile(archive, "w") as zipped:
        zipped.writestr(TRADEBOOK, "\n".join([buy, sell, counterpart, passive_buy, buy, auction]))
    symbol = "THYAO%40XIST"
    query = f"symbol={symbol}&interval=1d&start={NOVEMBER_26}&end={NOVEMBER_27}"
    upload_url = "/api/volume-delta/import-bist?symbol=THYAO&filename="
    async with _client(tmp_path / "state", tmp_path / "no-data") as client:
        imported = await client.post(
            upload_url + TRADEBOOK.replace(".csv", ".zip"),
            data=archive.read_bytes(),
            headers=BINARY,
        )
        assert imported.status == 201
        assert await imported.json() == {
            "symbol": "THYAO@XIST",
            "importedDays": 2,
            "skippedDays": 0,
            "firstDate": "2025-11-26",
            "lastDate": "2025-11-27",
            "matchedTrades": 2,
        }
        incomplete = await client.post(
            upload_url + TRADEBOOK,
            data=buy.encode("ascii"),
            headers=BINARY,
        )
        assert incomplete.status == 201
        summary = await incomplete.json()
        assert (summary["importedDays"], summary["skippedDays"]) == (0, 1)
        response = await client.get(f"/api/volume-delta?{query}")
        payload = await response.json()
        assert payload["source"] == bist_tradebook.BIST_SOURCE
        assert payload["bars"] == [
            {
                "time": NOVEMBER_26,
                "buyVolume": 1000,
                "sellVolume": 0,
                "volume": 1000,
                "delta": 1000,
                "trades": 1,
            },
            {
                "time": NOVEMBER_27,
                "buyVolume": 0,
                "sellVolume": 400,
                "volume": 400,
                "delta": -400,
                "trades": 1,
            },
        ]
        minute_query = query.replace("interval=1d", "interval=15m")
        intraday = await client.get(f"/api/volume-delta?{minute_query}")
        assert (await intraday.json())["bars"] == []


def test_bist_tradebook_error_branches(tmp_path: Path) -> None:
    # Bad ZIP bytes, empty CSV, missing header, and non-matching target symbol
    bad_zip = tmp_path / "bad.zip"
    bad_zip.write_bytes(b"not-a-zip")
    with pytest.raises(bist_tradebook.TradebookError):
        bist_tradebook.import_tradebook(tmp_path, bad_zip, "PP_GUNICIISLEM.M.202511.zip", "THYAO")

    zip_empty = tmp_path / "empty.zip"
    with ZipFile(zip_empty, "w") as zf:
        zf.writestr("notes.txt", "ignored")
    with pytest.raises(bist_tradebook.TradebookError):
        bist_tradebook.import_tradebook(tmp_path, zip_empty, "PP_GUNICIISLEM.M.202511.zip", "THYAO")

    csv_empty = tmp_path / "empty.csv"
    csv_empty.write_text("", "utf-8")
    empty_res = bist_tradebook.import_tradebook(tmp_path, csv_empty, TRADEBOOK, "THYAO")
    assert empty_res["importedDays"] == 0 and empty_res["matchedTrades"] == 0

    with pytest.raises(bist_tradebook.TradebookError):
        bist_tradebook.import_tradebook(tmp_path, csv_empty, "invalid-name.csv", "THYAO")

    with pytest.raises(bist_tradebook.TradebookError):
        bist_tradebook.import_tradebook(tmp_path, csv_empty, TRADEBOOK, "1BAD")

    # Malformed leg values (bad clock, zero qty) are skipped; valid other ticker returns 0
    bad_leg = _trade_leg("2025-11-26", "1", "A", "A", 0)
    bad_clock = _trade_leg("2025-11-26", "2", "A", "A", 10).replace("11:42:09", "99:99:99")
    other = _trade_leg("2025-11-26", "3", "A", "A", 100).replace("THYAO.E", "AKBNK.E")
    csv_other = tmp_path / "other.csv"
    csv_other.write_text("\n".join([bad_leg, bad_clock, other]), "utf-8")
    summary = bist_tradebook.import_tradebook(tmp_path, csv_other, TRADEBOOK, "THYAO")
    assert summary["importedDays"] == 0 and summary["matchedTrades"] == 0
