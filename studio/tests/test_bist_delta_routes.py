"""Check the local BIST upload and imported delta path."""

import asyncio
from datetime import UTC, datetime
from types import SimpleNamespace
from zipfile import ZipFile

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from studio import server, stock_delta
from studio.market import ResponseCache

IMPORT_URL = "/api/volume-delta/import-bist?symbol=THYAO&filename=PP_GUNICIISLEM.M.202611.csv"
DELTA_URL = "/api/volume-delta?symbol=THYAO%40XIST&interval=1d&start=1795392000&end=1795392000"
BINARY = {"Content-Type": "application/octet-stream"}
TRADEBOOK = "PP_GUNICIISLEM.M.202511.csv"
NOVEMBER_26 = int(datetime(2025, 11, 26, tzinfo=UTC).timestamp())
NOVEMBER_27 = int(datetime(2025, 11, 27, tzinfo=UTC).timestamp())


def _trade_leg(day, deal, side, role, qty, *, session="P_SUREKLI_ISLEM"):
    stamp = "11:42:09"
    return ";".join([
        day, "THYAO.E", deal, "", side, str(qty), "314.00", str(314 * qty),
        "O1", stamp, "1", session, "1", "", role, f"{deal}{side}", "23",
        f"{day} {stamp}", "H", "1", f"{day} {stamp}",
    ])


def _client(state, data):
    app = web.Application(middlewares=[server._local_requests], client_max_size=96_000)
    app[server.STATE_DIR] = state
    app[server.BIST_IMPORT_SLOT] = asyncio.Semaphore(1)
    app[server.MARKET] = SimpleNamespace(data_dir=data, cache=ResponseCache())
    app.router.add_post("/api/volume-delta/import-bist", server._import_bist_delta)
    app.router.add_get("/api/volume-delta", server._volume_delta)
    return TestClient(TestServer(app))


async def test_large_local_upload_immediately_appears_in_stock_delta(tmp_path, monkeypatch):
    data = b"x" * 120_000
    imports = []
    point = {
        "time": 1795392000,
        "buyVolume": 40,
        "sellVolume": 50,
        "volume": 90,
        "delta": -10,
    }

    def importer(state, upload, name, symbol):
        assert state == tmp_path
        assert name == "PP_GUNICIISLEM.M.202611.csv"
        assert symbol == "THYAO"
        assert upload.read_bytes() == data
        imports.append(upload)
        return {"symbol": "THYAO@XIST", "importedDays": 1}

    def tradebook(state, symbol, start, end):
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
            "source": stock_delta.BIST_SOURCE,
            "interval": "1d",
            "method": "native_directional_volume",
            "bars": [point],
            "reason": None,
        }


async def test_bist_upload_checks_origin_and_size_for_streamed_data(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "BIST_IMPORT_LIMIT", 4)

    def unexpected(*args):
        raise AssertionError("invalid request reached the importer")

    async def oversized():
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
        assert not list(tmp_path.iterdir())


async def test_tradebook_import_pairs_once_and_preserves_prior_days(tmp_path):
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
            "symbol": "THYAO@XIST", "importedDays": 2, "skippedDays": 0,
            "firstDate": "2025-11-26", "lastDate": "2025-11-27", "matchedTrades": 2,
        }
        incomplete = await client.post(
            upload_url + TRADEBOOK, data=buy.encode("ascii"), headers=BINARY,
        )
        assert incomplete.status == 201
        summary = await incomplete.json()
        assert (summary["importedDays"], summary["skippedDays"]) == (0, 1)
        response = await client.get(f"/api/volume-delta?{query}")
        payload = await response.json()
        assert payload["source"] == stock_delta.BIST_SOURCE
        assert payload["bars"] == [
            {
                "time": NOVEMBER_26, "buyVolume": 1000, "sellVolume": 0,
                "volume": 1000, "delta": 1000, "trades": 1,
            },
            {
                "time": NOVEMBER_27, "buyVolume": 0, "sellVolume": 400,
                "volume": 400, "delta": -400, "trades": 1,
            },
        ]
        minute_query = query.replace("interval=1d", "interval=15m")
        intraday = await client.get(f"/api/volume-delta?{minute_query}")
        assert (await intraday.json())["bars"] == []
