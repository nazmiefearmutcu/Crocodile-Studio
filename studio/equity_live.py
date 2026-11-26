"""Optional US equities stream using Crocodile's Alpaca provider."""

# ruff: noqa: RUF001
from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import re
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from aiohttp import ClientError

from crocodile.core.ingest.transport import Transport
from crocodile.core.schema.records import Quote, Record, Trade
from crocodile.core.sink.memory import MemorySink
from crocodile.core.util.time import now_ns
from crocodile.equity.providers.alpaca.connector import AlpacaProvider, FatalProviderError
from crocodile.equity.reference.registry import InstrumentRegistry

if __package__:
    from .identity import alpaca_feed
    from .live import NS_PER_MS, _Subscriber
    from .market import ApiError, JsonObject
else:
    from identity import alpaca_feed
    from live import NS_PER_MS, _Subscriber
    from market import ApiError, JsonObject

log = logging.getLogger(__name__)

_US_TICKER = re.compile(r"[A-Z][A-Z0-9]{0,5}(?:\.[A-Z])?")
_MAX_SYMBOLS = 16
_US_VENUES = {"XNAS", "XNYS", "ARCX", "XASE", "BATS", "IEXG"}


def stock_ticker(symbol: str) -> str | None:
    ticker, sep, venue = symbol.partition("@")
    if _US_TICKER.fullmatch(ticker) and (not sep or venue in _US_VENUES):
        return ticker
    return None


def stock_event(record: Record, feed: str) -> JsonObject | None:
    if record.source_ts is None:
        return None
    time = record.source_ts // NS_PER_MS
    received = record.local_ts // NS_PER_MS
    origin = {"feed": alpaca_feed(feed), "sourceTimeNs": str(record.source_ts)}
    if isinstance(record, Trade) and math.isfinite(record.price) and record.price > 0:
        return {
            "type": "execution",
            **origin,
            "id": record.id,
            "time": time,
            "price": record.price,
            "receivedAt": received,
        }
    if (
        isinstance(record, Quote)
        and 0 < record.bid_px <= record.ask_px
        and math.isfinite(record.ask_px)
    ):
        return {
            "type": "quote",
            **origin,
            "bid": record.bid_px,
            "ask": record.ask_px,
            "time": time,
            "receivedAt": received,
        }
    return None


class StudioEquityLive:
    """One entitled market-data socket shared by all open US equity panes."""

    def __init__(self) -> None:
        self.feed = os.environ.get("ALPACA_FEED", "iex")
        self.configured = bool(
            self.feed in {"iex", "sip"}
            and os.environ.get("ALPACA_API_KEY")
            and os.environ.get("ALPACA_API_SECRET")
        )
        self._listeners: dict[str, set[_Subscriber]] = {}
        self._visible: set[str] = set()
        self._changed = asyncio.Event()
        self._worker: asyncio.Task[None] | None = None
        self._closing = False
        self._rejected = False

    @asynccontextmanager
    async def subscribe(self, symbol: str) -> AsyncIterator[asyncio.Queue[JsonObject]]:
        ticker = stock_ticker(symbol)
        if not ticker:
            raise ApiError(400, "unsupported_exchange", "Bu borsaya canlı bağlantı yok.")
        if not self.configured or self._closing or self._rejected:
            raise ApiError(503, "no_equity_feed", "Canlı hisse verisi bağlantısı kullanılamıyor.")
        if ticker not in self._listeners and len(self._listeners) >= _MAX_SYMBOLS:
            raise ApiError(503, "busy", "Açık canlı hisse grafiği sınırına ulaşıldı.")
        listener = _Subscriber(frozenset({ticker}))
        self._listeners.setdefault(ticker, set()).add(listener)
        listener.status("live" if ticker in self._visible else "connecting")
        self._changed.set()
        if self._worker is None or self._worker.done():
            self._worker = asyncio.create_task(self._run())
        try:
            yield listener.queue
        finally:
            listeners = self._listeners[ticker]
            listeners.remove(listener)
            if not listeners:
                del self._listeners[ticker]
            self._changed.set()

    async def close(self) -> None:
        self._closing = True
        if self._worker is not None:
            self._worker.cancel()
            await asyncio.gather(self._worker, return_exceptions=True)

    async def _run(self) -> None:
        delay = 1
        while self._listeners and not self._closing and not self._rejected:
            try:
                await self._session()
            except FatalProviderError:
                self._rejected = True
                for items in self._listeners.values():
                    for listener in items:
                        listener.mark_gap("provider_unavailable")
                log.warning("Alpaca rejected the Studio market-data connection")
            except (ClientError, TimeoutError, OSError, RuntimeError, ValueError):
                log.warning("Alpaca Studio stream interrupted")
            finally:
                self._visible.clear()
            if self._listeners and not self._rejected:
                for items in self._listeners.values():
                    for listener in items:
                        listener.status("reconnecting")
                await asyncio.sleep(delay)
                delay = min(16, delay * 2)

    async def _session(self) -> None:
        desired = set(self._listeners)
        provider = AlpacaProvider(
            sorted(desired), ["trade", "quote"], MemorySink(), InstrumentRegistry(), feed=self.feed
        )
        transport = provider.transport
        if transport is None:
            raise RuntimeError("No Alpaca transport")
        try:
            await transport.connect()
            await provider._subscribe(transport)
            reader = asyncio.create_task(self._read(provider, transport))
            control = asyncio.create_task(self._sync(transport, desired))
            try:
                done, _ = await asyncio.wait((reader, control), return_when=asyncio.FIRST_COMPLETED)
                for task in done:
                    task.result()
            finally:
                for task in (reader, control):
                    task.cancel()
                await asyncio.gather(reader, control, return_exceptions=True)
        finally:
            await transport.close()

    async def _sync(self, transport: Transport, current: set[str]) -> None:
        while True:
            self._changed.clear()
            desired = set(self._listeners)
            if not desired:
                return
            for action, names in (
                ("unsubscribe", current - desired),
                ("subscribe", desired - current),
            ):
                if names:
                    symbols = sorted(names)
                    await transport.send(
                        json.dumps(
                            {"action": action, "trades": symbols, "quotes": symbols}
                        ).encode()
                    )
            current = desired
            await self._changed.wait()

    async def _read(self, provider: AlpacaProvider, transport: Transport) -> None:
        recent_quotes: dict[str, tuple[float, float]] = {}
        async for raw in transport:
            local_ns = now_ns()
            try:
                message = json.loads(raw)
            except (UnicodeError, ValueError):
                continue
            if not isinstance(message, list):
                continue
            for item in message:
                if isinstance(item, dict) and item.get("T") == "subscription":
                    trades, quotes = item.get("trades"), item.get("quotes")
                    if not isinstance(trades, list) or not isinstance(quotes, list):
                        continue
                    self._visible = {item for item in trades if isinstance(item, str)} & {
                        item for item in quotes if isinstance(item, str)
                    }
                    for symbol in self._visible:
                        for listener in self._listeners.get(symbol, ()):
                            listener.status("live")
            for record in provider.normalize(message, local_ns):
                listeners = self._listeners.get(record.symbol)
                event = stock_event(record, self.feed)
                if not listeners or event is None:
                    continue
                if event["type"] == "quote":
                    pair = (event["bid"], event["ask"])
                    if recent_quotes.get(record.symbol) == pair:
                        continue
                    recent_quotes[record.symbol] = pair
                for listener in listeners:
                    if listener.queue.full():
                        listener.mark_gap("queue_overflow")
                    else:
                        listener.status("live")
                        listener.queue.put_nowait(event)
