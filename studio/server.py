"""Loopback HTTP entry point for Crocodile Studio."""

# ruff: noqa: RUF001
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import re
import threading
import webbrowser
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path

import aiohttp
import duckdb
from aiohttp import web

from crocodile import Settings, __version__
from crocodile.core.schema.enums import Channel
from crocodile.core.store.catalog import Catalog

if __package__:
    from .alert_service import MONITOR_SECONDS, AlertMonitor, AlertStore
    from .equity_live import StudioEquityLive
    from .flow import LAKE_SECONDS, LIVE_SECONDS, MAX_LEVELS, historical_flow, latest_archive_flow
    from .live import StudioLive
    from .market import INTERVALS, PAGE_SIZE, ApiError, MarketData, _spot_pair
    from .stock_delta import stock_volume_delta
    from .stocks import asset_board, stock_bars, stock_quote
    from .strategy_data import run_strategy
else:
    from alert_service import MONITOR_SECONDS, AlertMonitor, AlertStore
    from equity_live import StudioEquityLive
    from flow import LAKE_SECONDS, LIVE_SECONDS, MAX_LEVELS, historical_flow, latest_archive_flow
    from live import StudioLive
    from market import INTERVALS, PAGE_SIZE, ApiError, MarketData, _spot_pair
    from stock_delta import stock_volume_delta
    from stocks import asset_board, stock_bars, stock_quote
    from strategy_data import run_strategy

log = logging.getLogger(__name__)
HOST = "127.0.0.1"
DEFAULT_PORT = 8787
DEFAULT_DIST = Path(__file__).resolve().parent / "dist"
DEFAULT_STATE_DIR = DEFAULT_DIST.parent.parent / "studio-data"
MARKET = web.AppKey("market", MarketData)
DATA_DIR = web.AppKey("data_dir", Path)
DIST = web.AppKey("dist", Path)
STATE_DIR = web.AppKey("state_dir", Path)
ALERTS = web.AppKey("alerts", AlertMonitor)
LIVE = web.AppKey("live", StudioLive)
EQUITY_LIVE = web.AppKey("equity_live", StudioEquityLive)
STRATEGY_SLOTS = web.AppKey("strategy_slots", asyncio.Semaphore)


def _json(data: dict, *, status: int = 200, headers: dict[str, str] | None = None) -> web.Response:
    return web.json_response(
        data,
        status=status,
        headers={"Cache-Control": "no-store", **(headers or {})},
        dumps=lambda value: json.dumps(value, ensure_ascii=False, allow_nan=False),
    )


def _error(
    status: int, code: str, message: str, headers: dict[str, str] | None = None
) -> web.Response:
    return _json({"error": {"code": code, "message": message}}, status=status, headers=headers)


@web.middleware
async def _local_requests(
    request: web.Request, handler: Callable[[web.Request], Awaitable[web.StreamResponse]]
) -> web.StreamResponse:
    try:
        hosts = request.headers.getall("Host", [])
        sockname = request.transport.get_extra_info("sockname") if request.transport else None
        allowed = {HOST, "localhost"}
        if sockname:
            allowed.update({f"{HOST}:{sockname[1]}", f"localhost:{sockname[1]}"})
        if len(hosts) != 1 or hosts[0].lower() not in allowed:
            raise ApiError(
                403, "invalid_host", "Crocodile Studio yalnızca yerel bağlantıları kabul eder."
            )
        if request.method in {"POST", "PATCH", "DELETE"}:
            origin = request.headers.get("Origin")
            fetch_site = request.headers.get("Sec-Fetch-Site")
            if (
                origin is not None and origin.lower() != f"http://{hosts[0].lower()}"
            ) or fetch_site not in (None, "same-origin", "none"):
                raise ApiError(403, "invalid_origin", "İstek bu çalışma alanından gelmeli.")
        return await handler(request)
    except ApiError as exc:
        headers = {"Retry-After": str(exc.retry_after)} if exc.retry_after is not None else None
        return _error(exc.status, exc.code, str(exc), headers)
    except web.HTTPException as exc:
        if exc.status == 405:
            return _error(
                405,
                "method_not_allowed",
                "Bu istek yöntemi desteklenmiyor.",
                {"Allow": exc.headers["Allow"]},
            )
        if exc.status == 404:
            return _error(404, "not_found", "İstenen adres bulunamadı.")
        return _error(exc.status, "request_error", "İstek işlenemedi.")
    except Exception:
        log.exception("Studio request failed: %s", request.path)
        return _error(500, "internal_error", "Veri okunamadı.")


async def _market_session(app: web.Application) -> AsyncIterator[None]:
    timeout = aiohttp.ClientTimeout(total=10, connect=5)
    connector = aiohttp.TCPConnector(limit=4)
    async with aiohttp.ClientSession(timeout=timeout, connector=connector) as session:
        market = MarketData(session, app[DATA_DIR])
        app[MARKET] = market
        try:
            yield
        finally:
            await market.close()


async def _alert_session(app: web.Application) -> AsyncIterator[None]:
    monitor = AlertMonitor(AlertStore(app[STATE_DIR] / "alerts.sqlite3"), app[MARKET])
    app[ALERTS] = monitor
    task = asyncio.create_task(monitor.run())
    try:
        yield
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


async def _live_session(app: web.Application) -> AsyncIterator[None]:
    timeout = aiohttp.ClientTimeout(total=None, connect=7, sock_connect=7)
    async with aiohttp.ClientSession(timeout=timeout) as session:
        live = StudioLive(session)
        equity = StudioEquityLive()
        app[LIVE] = live
        app[EQUITY_LIVE] = equity
        try:
            yield
        finally:
            await asyncio.gather(live.close(), equity.close())


async def _stream(request: web.Request) -> web.WebSocketResponse:
    if request.headers.get("Origin") not in (None, f"http://{request.host}"):
        raise ApiError(403, "invalid_origin", "Akışı bu çalışma alanından aç.")
    symbol = _symbol(request)
    if request.query.get("mode") == "stock":
        subscription = request.app[EQUITY_LIVE].subscribe(symbol)
    else:
        _spot_pair(symbol)
        interval = request.query.get("interval")
        if interval is not None and interval not in INTERVALS:
            raise ApiError(400, "invalid_interval", "Geçerli bir mum aralığı seç.")
        subscription = request.app[LIVE].subscribe(
            symbol, interval, request.query.get("quotes") == "1"
        )
    socket = web.WebSocketResponse(heartbeat=20, max_msg_size=1024)
    async with subscription as queue:
        await socket.prepare(request)

        async def push() -> None:
            while not socket.closed:
                event = await queue.get()
                try:
                    await socket.send_json(event)
                    if event.get("reason") == "provider_unavailable":
                        return
                finally:
                    queue.task_done()

        async def receive() -> None:
            async for _ in socket:
                pass

        tasks = (asyncio.create_task(push()), asyncio.create_task(receive()))
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await socket.close()
    return socket


async def _body(request: web.Request) -> object:
    if request.content_type != "application/json":
        raise ApiError(415, "invalid_type", "JSON formu bekleniyor.")
    try:
        return await request.json()
    except (UnicodeError, ValueError) as exc:
        raise ApiError(400, "invalid_json", "Form okunamadı.") from exc


async def _alerts(request: web.Request) -> web.Response:
    monitor = request.app[ALERTS]
    return _json(
        {
            **monitor.store.snapshot(),
            "monitor": {"lastCycleAt": monitor.last_cycle, "intervalSeconds": MONITOR_SECONDS},
        }
    )


async def _add_alert(request: web.Request) -> web.Response:
    rule = request.app[ALERTS].store.insert(await _body(request))
    return _json({"rule": rule}, status=201)


async def _toggle_alert(request: web.Request) -> web.Response:
    body = await _body(request)
    if not isinstance(body, dict) or type(body.get("enabled")) is not bool:
        raise ApiError(400, "invalid_alert", "Alarm durumunu seç.")
    request.app[ALERTS].store.set_enabled(request.match_info["identifier"], body["enabled"])
    return _json({"ok": True})


async def _delete_alert(request: web.Request) -> web.Response:
    request.app[ALERTS].store.delete(request.match_info["identifier"])
    return _json({"ok": True})


async def _import_alerts(request: web.Request) -> web.Response:
    body = await _body(request)
    request.app[ALERTS].store.import_legacy(body.get("rules") if isinstance(body, dict) else None)
    return _json({"ok": True})


async def _strategy(request: web.Request) -> web.Response:
    body = await _body(request)
    slots = request.app[STRATEGY_SLOTS]
    if slots.locked():
        raise ApiError(429, "test_busy", "Önceki strateji testinin bitmesini bekle.")
    async with slots:
        return _json(await run_strategy(request.app[MARKET], body))


async def _flow(request: web.Request) -> web.Response:
    mode, symbol = _mode(request), _symbol(request)
    levels = _integer(
        request.query.get("levels", "24"), 1, MAX_LEVELS, "levels", "Geçerli bir kademe sayısı seç."
    )
    source = request.query.get("source")
    if source and (mode != "lake" or len(source) > 64 or not source.isprintable()):
        raise ApiError(400, "invalid_source", "Geçerli bir arşiv sağlayıcısı seç.")
    if mode == "lake" and request.query.get("latest") == "1":
        window = _integer(
            request.query.get("window", "21600"),
            60,
            LAKE_SECONDS,
            "window",
            "Geçerli bir dönem seç.",
        )
        step = _integer(
            request.query.get("bar_seconds", "900"),
            60,
            86_400,
            "step",
            "Geçerli bir mum aralığı seç.",
        )
        if (window + step - 1) // step >= 300:
            raise ApiError(400, "too_many_bars", "Daha büyük bir mum aralığı seç.")
        return _json(
            await latest_archive_flow(
                request.app[MARKET], symbol, levels, source or None, window, step
            )
        )
    if mode == "stock":
        raise ApiError(400, "invalid_flow_mode", "Bu ekranda kayıtlı işlemler kullanılır.")
    epoch_max = 9_223_372_036
    error = "Geçerli bir Unix zaman aralığı seç."
    start = _integer(request.query.get("start", ""), 0, epoch_max, "start", error)
    end = _integer(request.query.get("end", ""), 0, epoch_max, "end", error)
    limit = LIVE_SECONDS if mode == "live" else LAKE_SECONDS
    if not 0 < end - start <= limit:
        message = (
            "Binance için en çok bir saat seç."
            if mode == "live"
            else "Arşiv için en çok yedi gün seç."
        )
        raise ApiError(400, "invalid_window", message)
    bar_seconds = _integer(
        request.query.get("bar_seconds", "60"), 60, 86_400, "step", "Geçerli bir bar aralığı seç."
    )
    if (end - 1) // bar_seconds - start // bar_seconds + 1 > 300:
        raise ApiError(400, "too_many_bars", "En fazla 300 bar için daha büyük bir aralık seç.")
    return _json(
        await historical_flow(
            request.app[MARKET], mode, symbol, start, end, bar_seconds, levels, source or None
        )
    )


def _mode(request: web.Request) -> str:
    mode = request.query.get("mode", "live")
    if mode not in ("live", "stock", "lake"):
        raise ApiError(400, "invalid_mode", "Geçerli bir veri modu seçin.")
    return mode


def _symbol(request: web.Request) -> str:
    symbol = request.query.get("symbol", "")
    if not symbol or len(symbol) > 120 or any(not char.isprintable() for char in symbol):
        raise ApiError(400, "invalid_symbol", "Geçerli bir sembol seçin.")
    return symbol


def _integer(raw: str, minimum: int, maximum: int, name: str, message: str) -> int:
    if re.fullmatch(r"-?[0-9]{1,10}", raw):
        value = int(raw)
        if minimum <= value <= maximum:
            return value
    raise ApiError(400, f"invalid_{name}", message)


async def _health(request: web.Request) -> web.Response:
    equity = request.app[EQUITY_LIVE]
    return _json(
        {
            "engine": "Crocodile",
            "version": __version__,
            "lake": await request.app[MARKET].has_lake(),
            "equityLive": equity.feed if equity.configured else None,
        }
    )


async def _symbols(request: web.Request) -> web.Response:
    query = request.query.get("q", "")
    if len(query) > 64 or any(not char.isprintable() for char in query):
        raise ApiError(400, "invalid_search", "En fazla 64 karakterle sembol arayın.")
    return _json(await request.app[MARKET].symbols(_mode(request), query.strip().casefold()))


async def _bars(request: web.Request) -> web.Response:
    mode = _mode(request)
    symbol = _symbol(request)
    interval = request.query.get("interval", "1h")
    if interval not in INTERVALS:
        raise ApiError(400, "invalid_interval", "Desteklenen bir zaman aralığı seçin.")
    limit = _integer(
        request.query.get("limit", "600"),
        1,
        PAGE_SIZE,
        "limit",
        f"Bar sayısı 1 ile {PAGE_SIZE} arasında olmalı.",
    )
    before = request.query.get("before")
    cutoff = (
        None
        if before is None
        else _integer(
            before,
            -9_223_372_037,
            9_223_372_037,
            "before",
            "Sayfalama zamanı Unix saniyesi olmalı.",
        )
    )
    market = request.app[MARKET]
    if mode == "stock" and cutoff is None and request.query.get("includeOpen") == "1":
        return _json(await stock_bars(market, symbol, interval, limit, None, include_open=True))
    if mode == "live" and cutoff is None and request.query.get("reconcile") == "1":
        return _json(await market.bars(symbol, interval, limit, mode, None, reconcile=True))
    return _json(await market.bars(symbol, interval, limit, mode, cutoff))


async def _quote(request: web.Request) -> web.Response:
    if _mode(request) != "stock":
        raise ApiError(400, "invalid_mode", "Son fiyat için bir hisse veya piyasa sembolü seçin.")
    return _json(await stock_quote(request.app[MARKET], _symbol(request)))


async def _volume_delta(request: web.Request) -> web.Response:
    symbol = _symbol(request)
    interval = request.query.get("interval", "")
    if interval not in INTERVALS:
        raise ApiError(400, "invalid_interval", "Desteklenen bir zaman aralığı seçin.")
    message = "Hacim deltası için geçerli bir tarih aralığı seçin."
    start = _integer(request.query.get("start", ""), 0, 9_223_372_037, "start", message)
    end = _integer(request.query.get("end", ""), start, 9_223_372_037, "end", message)
    tail = request.query.get("tail") == "1"
    return _json(
        await stock_volume_delta(request.app[MARKET], symbol, interval, start, end, tail=tail)
    )


async def _overview(request: web.Request) -> web.Response:
    return _json(await request.app[MARKET].overview())


async def _assets(request: web.Request) -> web.Response:
    return _json(await asset_board(request.app[MARKET], request.query.get("kind", "stock")))


def _archive_records(data_dir: Path, channel: Channel | None, symbol: str) -> dict:
    with Catalog(data_dir) as catalog:
        present = catalog.list_channels()
        classes = [{"id": item.value, "available": item.value in present} for item in Channel]
        rows = []
        if channel is not None and channel.value in present:
            where = "WHERE symbol = ?" if symbol else ""
            try:
                data = catalog.query(
                    f'SELECT * FROM "{channel.value}" {where} ORDER BY local_ts DESC LIMIT 75',
                    readonly=True,
                    params=[symbol] if symbol else None,
                )
            except duckdb.CatalogException:
                # An empty partition appears in list_channels before its first Parquet file.
                data = None
            if data is not None:
                rows = json.loads(data.write_json())
                for row in rows:
                    for field in ("local_ts", "exchange_ts", "ts"):
                        if type(row.get(field)) is int:
                            row[field] = str(row[field])
        return {"channels": classes, "rows": rows}


async def _archive(request: web.Request) -> web.Response:
    raw = request.query.get("channel")
    symbol = request.query.get("symbol", "").strip()
    try:
        channel = Channel(raw) if raw else None
    except ValueError as exc:
        raise ApiError(400, "invalid_channel", "Geçerli bir veri sınıfı seç.") from exc
    if len(symbol) > 120 or (symbol and not symbol.isprintable()):
        raise ApiError(400, "invalid_symbol", "Geçerli bir sembol gir.")
    market = request.app[MARKET]
    result = await market.cache.get(
        ("archive", channel, symbol),
        10,
        lambda: asyncio.to_thread(_archive_records, request.app[DATA_DIR], channel, symbol),
    )
    return _json(result)


async def _depth(request: web.Request) -> web.Response:
    if _mode(request) != "live":
        raise ApiError(
            400, "unsupported_depth", "Derinlik yalnızca canlı Binance Spot için sunulur."
        )
    return _json(await request.app[MARKET].depth(_symbol(request)))


async def _orderflow(request: web.Request) -> web.Response:
    if _mode(request) != "live":
        raise ApiError(
            400, "unsupported_orderflow", "İşlem akışı yalnızca canlı Binance Spot için sunulur."
        )
    return _json(await request.app[MARKET].orderflow(_symbol(request)))


def _file(directory: Path, relative: str, *, cache: str) -> web.FileResponse:
    try:
        path = (directory / relative).resolve()
    except (OSError, ValueError) as exc:
        raise web.HTTPNotFound() from exc
    if not path.is_relative_to(directory) or not path.is_file():
        raise web.HTTPNotFound()
    return web.FileResponse(
        path, headers={"Cache-Control": cache, "X-Content-Type-Options": "nosniff"}
    )


async def _index(request: web.Request) -> web.FileResponse:
    if not (request.app[DIST] / "index.html").is_file():
        raise ApiError(404, "studio_missing", "Studio ön yüzü henüz derlenmemiş.")
    return _file(request.app[DIST], "index.html", cache="no-cache")


async def _favicon(request: web.Request) -> web.FileResponse:
    return _file(request.app[DIST], request.path.removeprefix("/"), cache="no-cache")


async def _asset(request: web.Request) -> web.FileResponse:
    return _file(
        request.app[DIST] / "assets", request.match_info["path"], cache="public, max-age=3600"
    )


def create_app(
    data_dir: Path | None = None, dist: Path | None = None, state_dir: Path | None = None
) -> web.Application:
    if data_dir is None:
        data_dir = Path(os.environ.get("CROCODILE_DATA_DIR") or Settings().data_dir)
    app = web.Application(middlewares=[_local_requests], client_max_size=96_000)
    app[DATA_DIR] = data_dir.expanduser().resolve()
    app[DIST] = (dist or DEFAULT_DIST).expanduser().resolve()
    app[STATE_DIR] = (state_dir or DEFAULT_STATE_DIR).expanduser().resolve()
    app[STRATEGY_SLOTS] = asyncio.Semaphore(2)
    app.cleanup_ctx.append(_market_session)
    app.cleanup_ctx.append(_live_session)
    app.cleanup_ctx.append(_alert_session)
    app.add_routes(
        [
            web.get("/api/health", _health),
            web.get("/api/symbols", _symbols),
            web.get("/api/bars", _bars),
            web.get("/api/quote", _quote),
            web.get("/api/volume-delta", _volume_delta),
            web.get("/api/stream", _stream),
            web.get("/api/overview", _overview),
            web.get("/api/assets", _assets),
            web.get("/api/archive", _archive),
            web.get("/api/depth", _depth),
            web.get("/api/orderflow", _orderflow),
            web.get("/api/flow", _flow),
            web.post("/api/strategy", _strategy),
            web.get("/api/alerts", _alerts),
            web.post("/api/alerts", _add_alert),
            web.post("/api/alerts/import", _import_alerts),
            web.patch("/api/alerts/{identifier:[0-9a-f-]{36}}", _toggle_alert),
            web.delete("/api/alerts/{identifier:[0-9a-f-]{36}}", _delete_alert),
            web.get("/", _index),
            web.get("/favicon.svg", _favicon),
            web.get("/favicon.ico", _favicon),
            web.get("/assets/{path:.+}", _asset),
        ]
    )
    return app


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--data-dir", type=Path)
    parser.add_argument("--dist", type=Path)
    parser.add_argument("--state-dir", type=Path)
    parser.add_argument("--open", dest="open_browser", action="store_true")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port 1 ile 65535 arasında olmalı.")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    def started(message: str) -> None:
        print(message, flush=True)
        if args.open_browser:
            url = f"http://{HOST}:{args.port}/"
            threading.Thread(target=webbrowser.open, args=(url,), daemon=True).start()

    web.run_app(
        create_app(args.data_dir, args.dist, args.state_dir),
        host=HOST,
        port=args.port,
        print=started,
    )


if __name__ == "__main__":
    main()
