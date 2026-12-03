"""Shared Binance Spot WebSocket for Studio's live trades and candles."""

# ruff: noqa: RUF001
from __future__ import annotations

import asyncio
import json
import logging
import math
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Literal

import aiohttp

from crocodile.core.schema.records import BookTicker, Trade
from crocodile.core.util.time import now_ns
from crocodile.crypto.exchanges.binance.backfill import parse_klines_page
from crocodile.crypto.exchanges.binance.normalize import normalize_message

if TYPE_CHECKING:
    from .identity import FeedIdentity, binance_spot_feed
    from .market import INTERVALS, ApiError, JsonObject, _spot_pair
else:
    if __package__:
        from .identity import FeedIdentity, binance_spot_feed
        from .market import INTERVALS, ApiError, JsonObject, _spot_pair
    else:
        from identity import FeedIdentity, binance_spot_feed
        from market import INTERVALS, ApiError, JsonObject, _spot_pair

log = logging.getLogger(__name__)

BINANCE_STREAM = "wss://data-stream.binance.vision:443/stream"
CONNECT_TIMEOUT = 8.0
ACK_TIMEOUT = 8.0
RECEIVE_TIMEOUT = 45.0  # Binance sends a ping every 20 seconds, including for quiet pairs.
CONTROL_SPACING = 0.30  # Leave room for pong frames under Binance's 5 messages/sec limit.
MAX_STREAMS = 64
MAX_SUBSCRIBERS = 128
QUEUE_SIZE = 1024
NS_PER_MS = 1_000_000
NS_PER_SECOND = 1_000_000_000
MAX_WIRE_INT = 2**53 - 1

State = Literal["connecting", "live", "reconnecting"]
GapReason = Literal["upstream_disconnect", "trade_id_gap", "queue_overflow", "provider_unavailable"]
STREAM_FEED = binance_spot_feed("stream")


def _wire_int(value: object, minimum: int = 0) -> int:
    if type(value) is not int or not minimum <= value <= MAX_WIRE_INT:
        raise ValueError("Invalid Binance integer field")
    return value


def _number_fields(data: JsonObject, *keys: str) -> list[str | int | float]:
    values = [data[key] for key in keys]
    if any(type(value) not in (str, int, float) for value in values):
        raise ValueError("Invalid Binance numeric field")
    return values


def _trade_event(wire: JsonObject, data: JsonObject, local_ns: int) -> JsonObject:
    first, last = _wire_int(data["f"]), _wire_int(data["l"])
    _wire_int(data["a"])
    _wire_int(data["T"], 1)
    _number_fields(data, "p", "q")
    if data["e"] != "aggTrade" or first > last or type(data["m"]) is not bool:
        raise ValueError("Invalid Binance aggregate trade")
    trade = next(iter(normalize_message(wire, local_ns, "binance")))
    assert isinstance(trade, Trade) and trade.source_ts is not None
    if not all(math.isfinite(value) and value > 0 for value in (trade.price, trade.amount)):
        raise ValueError("Invalid Binance trade price or size")
    return {
        "type": "trade",
        "feed": STREAM_FEED,
        "id": trade.id,
        "firstId": first,
        "lastId": last,
        "time": trade.source_ts // NS_PER_MS,
        "sourceTimeNs": str(trade.source_ts),
        "eventTime": _wire_int(data["E"], 1),
        "price": trade.price,
        "amount": trade.amount,
        "side": trade.side.value,
        "receivedAt": trade.local_ts // NS_PER_MS,
    }


def _bar_event(data: JsonObject, symbol: str, interval: str, local_ns: int) -> JsonObject:
    kline = data["k"]
    if (
        data["e"] != "kline"
        or not isinstance(kline, dict)
        or kline["s"] != symbol
        or kline["i"] != interval
        or type(kline["x"]) is not bool
    ):
        raise ValueError("Invalid Binance candle")
    start, end = _wire_int(kline["t"], 1), _wire_int(kline["T"], 1)
    first, last = _wire_int(kline["f"], -1), _wire_int(kline["L"], -1)
    trades = _wire_int(kline["n"])
    if end < start or start % 1000 or (trades and not 0 <= first <= last):
        raise ValueError("Invalid Binance candle time or trade IDs")
    prices_and_volume = _number_fields(kline, "o", "h", "l", "c", "v")
    (buy_volume,) = _number_fields(kline, "V")
    # The streaming candle carries the same snapshot fields as the REST OHLCV row.
    row = [start, *prices_and_volume, end, None, trades, buy_volume]
    (bar,) = parse_klines_page([row], "binance", symbol, interval, local_ns)
    assert bar.buy_volume is not None and bar.sell_volume is not None and bar.source_ts is not None
    if (
        not all(
            math.isfinite(value) and value > 0 for value in (bar.open, bar.high, bar.low, bar.close)
        )
        or not bar.low <= min(bar.open, bar.close) <= max(bar.open, bar.close) <= bar.high
        or not math.isfinite(bar.volume)
        or not 0 <= bar.buy_volume <= bar.volume
    ):
        raise ValueError("Invalid Binance candle price or volume")
    event_time = _wire_int(data["E"], 1)
    return {
        "type": "bar",
        "feed": STREAM_FEED,
        "bar": {
            "time": bar.source_ts // NS_PER_SECOND,
            "open": bar.open,
            "high": bar.high,
            "low": bar.low,
            "close": bar.close,
            "volume": bar.volume,
            "buyVolume": bar.buy_volume,
            "sellVolume": bar.sell_volume,
            "trades": bar.num_trades,
            "closed": kline["x"],
        },
        "lastId": last,
        "eventTime": event_time,
        "sourceTimeNs": str(event_time * NS_PER_MS),
        "receivedAt": bar.local_ts // NS_PER_MS,
    }


def _market_event(stream: str, wire: JsonObject, local_ns: int) -> JsonObject | None:
    data = wire.get("data")
    if not isinstance(data, dict):
        return None
    symbol, _, topic = stream.partition("@")
    native_symbol = data.get("s")
    if not isinstance(native_symbol, str) or native_symbol.lower() != symbol:
        return None
    try:
        if topic == "aggTrade":
            return _trade_event(wire, data, local_ns)
        if topic == "bookTicker":
            _wire_int(data["u"])
            _number_fields(data, "b", "a", "B", "A")
            quote = next(iter(normalize_message(wire, local_ns, "binance")))
            assert isinstance(quote, BookTicker)
            if 0 < quote.bid_px <= quote.ask_px and math.isfinite(quote.ask_px):
                event = {
                    "type": "quote",
                    "feed": STREAM_FEED,
                    "bid": quote.bid_px,
                    "ask": quote.ask_px,
                    "receivedAt": quote.local_ts // NS_PER_MS,
                }
                # The native Spot bookTicker normally has no exchange timestamp.
                if data.get("E") is not None:
                    event["sourceTimeNs"] = str(_wire_int(data["E"], 1) * NS_PER_MS)
                return event
        if topic.startswith("kline_"):
            return _bar_event(data, native_symbol, topic.removeprefix("kline_"), local_ns)
    except (KeyError, TypeError, ValueError, OverflowError):
        log.debug("Ignoring malformed Binance frame for %s", stream, exc_info=True)
    return None


@dataclass(eq=False, slots=True)
class _Subscriber:
    streams: frozenset[str]
    feed: FeedIdentity = field(default_factory=lambda: STREAM_FEED)
    queue: asyncio.Queue[JsonObject] = field(default_factory=lambda: asyncio.Queue(QUEUE_SIZE))
    state: State | None = None
    gap: bool = False

    def status(self, state: State) -> None:
        if self.state == state:
            return
        if self.queue.full():
            self.mark_gap("queue_overflow")
            return
        self._queue_status(state)

    def mark_gap(
        self, reason: GapReason, *, expected_id: int | None = None, received_id: int | None = None
    ) -> None:
        while not self.queue.empty():
            self.queue.get_nowait()
            self.queue.task_done()
        self.gap = True
        details: JsonObject = {"reason": reason, "resyncBars": True}
        if expected_id is not None and received_id is not None:
            details.update(expectedId=str(expected_id), receivedId=str(received_id))
        self._queue_status("reconnecting", details)

    def _queue_status(self, state: State, details: JsonObject | None = None) -> None:
        event = {
            "type": "status",
            "state": state,
            "receivedAt": now_ns() // NS_PER_MS,
            "feed": self.feed,
            "coverage": "gap" if self.gap else "unknown",
            **(details or {}),
        }
        self.state = state
        self.queue.put_nowait(event)


@dataclass(slots=True)
class _SubscriptionChange:
    id: int
    method: str
    streams: set[str]
    ack: asyncio.Event = field(default_factory=asyncio.Event)


class StudioLive:
    """Multiplex all active Studio subscribers through one upstream connection."""

    def __init__(self, session: aiohttp.ClientSession) -> None:
        self._session = session
        self._subscribers: set[_Subscriber] = set()
        self._listeners: dict[str, set[_Subscriber]] = {}
        self._ready: set[str] = set()
        self._quotes: dict[str, JsonObject] = {}
        self._trade_ids: dict[str, int] = {}
        self._stream_gaps: set[str] = set()
        self._changed = asyncio.Event()
        self._worker: asyncio.Task[None] | None = None
        self._pending: _SubscriptionChange | None = None
        self._recovering = False
        self._closed = False

    @asynccontextmanager
    async def subscribe(
        self, symbol: str, interval: str | None, quotes: bool = False
    ) -> AsyncIterator[asyncio.Queue[JsonObject]]:
        pair = _spot_pair(symbol).lower()
        streams = {f"{pair}@aggTrade"}
        if quotes:
            streams.add(f"{pair}@bookTicker")
        if interval is not None:
            if interval not in INTERVALS:
                raise ApiError(400, "invalid_interval", "Desteklenen bir zaman aralığı seçin.")
            streams.add(f"{pair}@kline_{interval}")
        if (
            self._closed
            or len(self._subscribers) >= MAX_SUBSCRIBERS
            or (len(self._listeners.keys() | streams) > MAX_STREAMS)
        ):
            raise ApiError(503, "busy", "Canlı veri bağlantısı şu anda kullanılamıyor.")

        subscriber = _Subscriber(frozenset(streams))
        subscriber.gap = bool(streams & self._stream_gaps)
        self._subscribers.add(subscriber)
        for stream in streams:
            self._listeners.setdefault(stream, set()).add(subscriber)
        if streams <= self._ready:
            subscriber.status("live")
            if quote := self._quotes.get(f"{pair}@bookTicker"):
                if quotes and not subscriber.queue.full():
                    subscriber.queue.put_nowait(quote)
        else:
            subscriber.status("reconnecting" if self._recovering else "connecting")
        self._changed.set()
        self._start()
        try:
            yield subscriber.queue
        finally:
            self._subscribers.remove(subscriber)
            for stream in streams:
                listeners = self._listeners[stream]
                listeners.remove(subscriber)
                if not listeners:
                    del self._listeners[stream]
                    self._quotes.pop(stream, None)
                    self._trade_ids.pop(stream, None)
                    self._stream_gaps.discard(stream)
            self._changed.set()
            if not self._subscribers:
                self._recovering = False
                await self._stop()

    async def close(self) -> None:
        """Stop the transport. The caller owns the aiohttp session and client sockets."""
        self._closed = True
        await self._stop()

    async def _stop(self) -> None:
        self._ready.clear()
        self._quotes.clear()
        self._trade_ids.clear()
        self._stream_gaps.clear()
        if (worker := self._worker) is not None:
            if not worker.cancelling():
                worker.cancel()
            await asyncio.gather(worker, return_exceptions=True)

    def _start(self) -> None:
        if self._worker is None and self._subscribers and not self._closed:
            self._worker = asyncio.create_task(self._run(), name="studio-binance-live")
            self._worker.add_done_callback(self._worker_finished)

    def _worker_finished(self, worker: asyncio.Task[None]) -> None:
        if self._worker is worker:
            self._worker = None
        if worker.cancelled():
            # A subscriber can arrive while the previous socket's idle close is finishing.
            self._start()
        elif (error := worker.exception()) is not None:
            log.error("Studio Binance live worker stopped", exc_info=error)
        else:
            # Clean loop exit (e.g. last subscriber disconnected right before a new subscribe).
            self._start()

    async def _run(self) -> None:
        backoff = 0.5
        while self._subscribers and not self._closed:
            socket = None
            disconnected = False
            try:
                async with asyncio.timeout(CONNECT_TIMEOUT):
                    socket = await self._session.ws_connect(BINANCE_STREAM, autoping=False)
                await self._serve(socket)
                disconnected = True
            except (aiohttp.ClientError, OSError) as exc:
                log.debug("Studio Binance live disconnected: %s", exc)
                disconnected = True
            finally:
                if self._ready:
                    backoff = 0.5
                self._ready.clear()
                self._quotes.clear()
                self._pending = None
                if disconnected and not self._closed:
                    self._recovering = True
                    self._stream_gaps.update(self._listeners)
                    for subscriber in self._subscribers:
                        subscriber.mark_gap("upstream_disconnect")
                if socket is not None:
                    with suppress(OSError, aiohttp.ClientError):
                        async with asyncio.timeout(1.0):
                            await socket.close()
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 15.0)

    async def _serve(self, socket: aiohttp.ClientWebSocketResponse) -> None:
        tasks = [asyncio.create_task(self._read(socket)), asyncio.create_task(self._sync(socket))]
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)

    async def _sync(self, socket: aiohttp.ClientWebSocketResponse) -> None:
        self._changed.set()
        loop = asyncio.get_running_loop()
        next_change = 0.0
        request_id = 0
        while True:
            await self._changed.wait()
            if (delay := next_change - loop.time()) > 0:
                await asyncio.sleep(delay)
            self._changed.clear()
            removed = self._ready - self._listeners.keys()
            added = self._listeners.keys() - self._ready
            if not removed and not added:
                continue
            request_id += 1
            if removed:
                self._ready.difference_update(removed)
                change = _SubscriptionChange(request_id, "UNSUBSCRIBE", removed)
            else:
                change = _SubscriptionChange(request_id, "SUBSCRIBE", added)
            self._pending = change
            async with asyncio.timeout(ACK_TIMEOUT):
                await socket.send_json(
                    {
                        "id": change.id,
                        "method": change.method,
                        "params": sorted(change.streams),
                    }
                )
                next_change = loop.time() + CONTROL_SPACING
                await change.ack.wait()
            self._pending = None
            self._changed.set()  # Reconcile changes that arrived during the exchange round trip.

    async def _read(self, socket: aiohttp.ClientWebSocketResponse) -> None:
        while True:
            async with asyncio.timeout(RECEIVE_TIMEOUT):
                message = await socket.receive()
            if self._worker is None or self._worker.cancelling():
                return
            local_ns = now_ns()
            if message.type == aiohttp.WSMsgType.PING:
                await socket.pong(message.data)
                continue
            if message.type == aiohttp.WSMsgType.PONG:
                continue
            if message.type != aiohttp.WSMsgType.TEXT:
                return
            try:
                wire = json.loads(message.data)
            except ValueError:
                continue
            if not isinstance(wire, dict):
                continue
            if (
                (change := self._pending) is not None
                and type(wire.get("id")) is int
                and wire["id"] == change.id
            ):
                if "result" not in wire or wire["result"] is not None:
                    raise ConnectionError("Binance rejected the live stream subscription change")
                if change.method == "SUBSCRIBE":
                    self._ready.update(change.streams)
                    self._recovering = False
                    for subscriber in self._subscribers:
                        if subscriber.streams <= self._ready:
                            subscriber.status("live")
                change.ack.set()
                continue
            stream = wire.get("stream")
            if stream == "!serverShutdown":
                return
            if not isinstance(stream, str) or stream not in self._ready:
                continue
            listeners = self._listeners.get(stream)
            if not listeners or (event := _market_event(stream, wire, local_ns)) is None:
                continue
            if event["type"] == "trade":
                native_id = int(event["id"])
                previous_id = self._trade_ids.get(stream)
                if previous_id is not None and native_id <= previous_id:
                    continue
                self._trade_ids[stream] = native_id
                # Treat a discontinuity as unverified coverage. A later trade or kline
                # cannot prove that the missing aggregate trade history was recovered.
                if previous_id is not None and native_id > previous_id + 1:
                    self._stream_gaps.add(stream)
                    for subscriber in listeners:
                        subscriber.mark_gap(
                            "trade_id_gap", expected_id=previous_id + 1, received_id=native_id
                        )
            if event["type"] == "quote":
                previous = self._quotes.get(stream)
                self._quotes[stream] = event
                if previous and (previous["bid"], previous["ask"]) == (event["bid"], event["ask"]):
                    continue
            for subscriber in listeners:
                if subscriber.queue.full():
                    subscriber.mark_gap("queue_overflow")
                    continue
                if (
                    subscriber.state == "reconnecting"
                    and subscriber.streams <= self._ready
                    and subscriber.queue.qsize() < subscriber.queue.maxsize - 1
                ):
                    subscriber.status("live")
                subscriber.queue.put_nowait(event)
