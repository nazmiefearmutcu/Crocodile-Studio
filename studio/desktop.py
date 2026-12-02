"""Native Windows desktop wrapper for Crocodile Studio using Edge WebView2."""

from __future__ import annotations

import argparse
import asyncio
import ctypes
import logging
import sys
import threading
import time
from pathlib import Path

from aiohttp import web

try:
    from . import server
except ImportError:
    import server

log = logging.getLogger("crocodile.studio.desktop")


def _configure_logging(state_dir: Path, headless: bool) -> Path:
    """Set up UTF-8 file logging (and console logging only when headless with stderr)."""
    state_dir.mkdir(parents=True, exist_ok=True)
    log_path = state_dir / "studio.log"
    handlers: list[logging.Handler] = [logging.FileHandler(log_path, encoding="utf-8")]
    if headless and sys.stderr is not None:
        handlers.append(logging.StreamHandler(sys.stderr))
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        handlers=handlers,
        force=True,
    )
    return log_path


class _BackgroundServer:
    """Runs the aiohttp Studio backend on a background daemon thread."""

    def __init__(
        self,
        port: int,
        data_dir: Path | None,
        dist: Path | None,
        state_dir: Path | None,
    ) -> None:
        self.port = port
        self.data_dir = data_dir
        self.dist = dist
        self.state_dir = state_dir
        self._ready = threading.Event()
        self._error: BaseException | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._stop_event: asyncio.Event | None = None
        self._thread = threading.Thread(target=self._run, name="studio-server", daemon=True)

    def _run(self) -> None:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        self._loop = loop
        try:
            loop.run_until_complete(self._serve())
        except BaseException as exc:
            self._error = exc
            self._ready.set()
        finally:
            pending = [t for t in asyncio.all_tasks(loop) if not t.done()]
            for task in pending:
                task.cancel()
            if pending:
                loop.run_until_complete(asyncio.gather(*pending, return_exceptions=True))
            loop.close()

    async def _serve(self) -> None:
        self._stop_event = asyncio.Event()
        app = server.create_app(self.data_dir, self.dist, self.state_dir)
        runner = web.AppRunner(app, access_log=None)
        await runner.setup()
        try:
            site = web.TCPSite(runner, server.HOST, self.port)
            await site.start()
            log.info("Crocodile Studio backend listening on http://%s:%s/", server.HOST, self.port)
            self._ready.set()
            await self._stop_event.wait()
        finally:
            await runner.cleanup()

    def start(self, timeout: float = 20.0) -> None:
        self._thread.start()
        if not self._ready.wait(timeout):
            raise TimeoutError(f"Arka uc sunucusu {timeout:.0f} saniyede baslatilamadi.")
        if self._error is not None:
            raise self._error

    def stop(self, timeout: float = 5.0) -> None:
        if self._loop is not None and self._stop_event is not None and not self._loop.is_closed():
            try:
                self._loop.call_soon_threadsafe(self._stop_event.set)
            except RuntimeError:
                pass
        if self._thread.is_alive():
            self._thread.join(timeout=timeout)


def _show_error_box(message: str) -> None:
    if sys.platform == "win32":
        ctypes.windll.user32.MessageBoxW(0, message, "Crocodile Studio", 0x10)


def main() -> None:
    parser = argparse.ArgumentParser(description="Crocodile Studio native desktop app")
    parser.add_argument("--port", type=int, default=server.DEFAULT_PORT)
    parser.add_argument("--data-dir", type=Path)
    parser.add_argument("--dist", type=Path)
    parser.add_argument("--state-dir", type=Path)
    parser.add_argument("--headless", action="store_true")
    parser.add_argument("--debug", action="store_true")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port 1 ile 65535 arasında olmalı.")

    state_dir = (args.state_dir or server.DEFAULT_STATE_DIR).expanduser().resolve()
    log_path = _configure_logging(state_dir, args.headless)

    try:
        port = server._choose_port(server.HOST, args.port)
        url = f"http://{server.HOST}:{port}/"
        backend = _BackgroundServer(port, args.data_dir, args.dist, state_dir)

        if args.headless:
            backend.start()
            log.info("Headless mode started at %s", url)
            if sys.stdout is not None:
                print(f"Crocodile Studio headless server: {url}", flush=True)
            try:
                while True:
                    time.sleep(0.5)
            except KeyboardInterrupt:
                pass
            finally:
                backend.stop()
            return

        import webview

        webview_storage = (state_dir / "webview2").resolve()
        webview_storage.mkdir(parents=True, exist_ok=True)
        webview.settings["ALLOW_DOWNLOADS"] = True
        webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True

        backend.start()
        try:
            icon_path = server.BUNDLE_ROOT / "studio" / "public" / "favicon.ico"
            webview.create_window(
                title="Crocodile Studio",
                url=url,
                width=1440,
                height=900,
                min_size=(1024, 680),
                background_color="#0b1522",
                resizable=True,
                text_select=True,
            )
            webview.start(
                gui="edgechromium",
                private_mode=False,
                storage_path=str(webview_storage),
                debug=args.debug,
                icon=str(icon_path) if icon_path.exists() else None,
            )
        finally:
            backend.stop()
    except Exception as exc:
        log.exception("Crocodile Studio baslatilamadi: %s", exc)
        if server.FROZEN and not args.headless:
            _show_error_box(
                f"Crocodile Studio baslatilamadi:\n{exc}\n\nDetaylar: {log_path}"
            )
        raise


if __name__ == "__main__":
    main()
