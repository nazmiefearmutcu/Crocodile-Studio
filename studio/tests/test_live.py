"""Studio's multiplexed market feed against a local WebSocket peer."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import aiohttp
import pytest
from aiohttp import web
from studio import live
from studio.market import ApiError

STREAM_FEED = {
    "id": "binance:spot",
    "provider": "binance",
    "scope": "spot",
    "transport": "stream",
    "session": "continuous",
    "adjustment": "raw",
}


async def _take[T](queue: asyncio.Queue[T]) -> T:
    return await asyncio.wait_for(queue.get(), 5)


@asynccontextmanager
async def _exchange(
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[
    tuple[live.StudioLive, asyncio.Queue[web.WebSocketResponse], asyncio.Queue[Any]]
]:
    connections: asyncio.Queue[web.WebSocketResponse] = asyncio.Queue()
    received: asyncio.Queue[Any] = asyncio.Queue()

    async def stream(request: web.Request) -> web.WebSocketResponse:
        socket = web.WebSocketResponse(autoping=False)
        await socket.prepare(request)
        await connections.put(socket)
        async for message in socket:
            await received.put(
                message.json() if message.type == aiohttp.WSMsgType.TEXT else message
            )
        return socket

    app = web.Application()
    app.router.add_get("/stream", stream)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    assert runner.addresses
    url = f"ws://127.0.0.1:{runner.addresses[0][1]}/stream"
    monkeypatch.setattr(live, "BINANCE_STREAM", url)
    try:
        async with aiohttp.ClientSession() as session:
            transport = live.StudioLive(session)
            try:
                yield transport, connections, received
            finally:
                await transport.close()
    finally:
        await runner.cleanup()


def _trade(pair: str, trade_id: int = 10, *, price: str = "100.25") -> dict[str, Any]:
    return {
        "stream": pair.lower() + "@aggTrade",
        "data": {
            "e": "aggTrade",
            "s": pair,
            "a": trade_id,
            "f": 12,
            "l": 15,
            "T": 1700000000015,
            "E": 1700000000020,
            "m": True,
            "p": price,
            "q": "1.25",
        },
    }


def _bar(interval: str, *, empty: bool = False) -> dict[str, Any]:
    return {
        "stream": "btcusdt@kline_" + interval,
        "data": {
            "e": "kline",
            "s": "BTCUSDT",
            "E": 1700000001030,
            "k": {
                "s": "BTCUSDT",
                "i": interval,
                "t": 1700000000000,
                "T": 1700000000999,
                "o": "99",
                "h": "101",
                "l": "99",
                "c": "100",
                "v": "0" if empty else "6",
                "V": "0" if empty else "4",
                "n": 0 if empty else 4,
                "f": 12,
                "L": 11 if empty else 15,
                "x": True,
            },
        },
    }


async def _ack(
    socket: web.WebSocketResponse, received: asyncio.Queue[Any], method: str, streams: list[str]
) -> None:
    command = await _take(received)
    assert command["method"] == method
    assert command["params"] == sorted(streams)
    await socket.send_json({"id": command["id"], "result": None})


async def test_multiplexes_and_retains_only_active_streams(monkeypatch: pytest.MonkeyPatch) -> None:
    async with (
        _exchange(monkeypatch) as (feed, connections, received),
        feed.subscribe("binance:BTCUSDT", "1s") as second,
        feed.subscribe("binance:ETHUSDT", None) as ether,
    ):
        async with feed.subscribe("binance:BTCUSDT", "1m") as minute:
            assert [(await _take(q))["state"] for q in (second, minute, ether)] == [
                "connecting"
            ] * 3
            socket = await _take(connections)
            assert second.empty() and minute.empty() and ether.empty()
            await _ack(
                socket,
                received,
                "SUBSCRIBE",
                [
                    "btcusdt@aggTrade",
                    "btcusdt@kline_1s",
                    "btcusdt@kline_1m",
                    "ethusdt@aggTrade",
                ],
            )
            assert [(await _take(q))["state"] for q in (second, minute, ether)] == ["live"] * 3
            await socket.send_json(_trade("BTCUSDT", price="nan"))
            await socket.send_json(_trade("BTCUSDT"))
            await socket.send_json(_trade("ETHUSDT", 21))
            await socket.send_json(_bar("1s"))
            await socket.send_json(_bar("1m", empty=True))

            trade = await _take(second)
            assert trade == await _take(minute)
            assert trade == {
                "type": "trade",
                "feed": STREAM_FEED,
                "id": "10",
                "firstId": 12,
                "lastId": 15,
                "price": 100.25,
                "amount": 1.25,
                "side": "sell",
                "time": 1700000000015,
                "sourceTimeNs": "1700000000015000000",
                "eventTime": 1700000000020,
                "receivedAt": trade["receivedAt"],
            }
            assert trade["receivedAt"] > trade["eventTime"]
            assert (await _take(ether))["id"] == "21"
            candle = await _take(second)
            assert candle["feed"] == STREAM_FEED
            assert candle["sourceTimeNs"] == "1700000001030000000"
            assert candle["bar"] == {
                "time": 1700000000,
                "open": 99.0,
                "high": 101.0,
                "low": 99.0,
                "close": 100.0,
                "volume": 6.0,
                "buyVolume": 4.0,
                "sellVolume": 2.0,
                "trades": 4,
                "closed": True,
            }
            assert candle["lastId"] == 15
            empty = await _take(minute)
            assert empty["bar"]["trades"] == 0 and empty["bar"]["volume"] == 0
            assert connections.empty()

            async with feed.subscribe("binance:BTCUSDT", None) as duplicate:
                assert (await _take(duplicate))["state"] == "live"
                assert received.empty()

        await _ack(socket, received, "UNSUBSCRIBE", ["btcusdt@kline_1m"])
        await socket.send_json(_trade("BTCUSDT", 11))
        assert (await _take(second))["id"] == "11"

    assert feed._worker is None


async def test_reports_gaps_and_recreates_subscriptions(monkeypatch: pytest.MonkeyPatch) -> None:
    async with (
        _exchange(monkeypatch) as (feed, connections, received),
        feed.subscribe("binance:BTCUSDT", "1s") as queue,
    ):
        assert (await _take(queue))["state"] == "connecting"
        socket = await _take(connections)
        streams = ["btcusdt@aggTrade", "btcusdt@kline_1s"]
        await _ack(socket, received, "SUBSCRIBE", streams)
        assert (await _take(queue))["state"] == "live"
        await socket.send_json(_trade("BTCUSDT"))
        await socket.close()
        while (message := await _take(queue))["type"] != "status":
            assert message["id"] == "10"
        assert message["state"] == "reconnecting"
        assert message["reason"] == "upstream_disconnect"
        assert message["coverage"] == "gap"
        assert message["resyncBars"] is True
        assert message["feed"] == STREAM_FEED
        assert "sourceTimeNs" not in message

        socket = await _take(connections)
        assert queue.empty()
        await _ack(socket, received, "SUBSCRIBE", streams)
        resumed = await _take(queue)
        assert (resumed["state"], resumed["coverage"]) == ("live", "gap")
        assert "resyncBars" not in resumed
        await socket.send_json(_trade("BTCUSDT", 11))
        assert (await _take(queue))["id"] == "11"


async def test_slow_consumer_receives_gap_marker_and_recovers(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(live, "QUEUE_SIZE", 3)
    async with (
        _exchange(monkeypatch) as (feed, connections, received),
        feed.subscribe("binance:BTCUSDT", None) as queue,
    ):
        await _take(queue)
        socket = await _take(connections)
        await _ack(socket, received, "SUBSCRIBE", ["btcusdt@aggTrade"])
        await _take(queue)
        for trade_id in range(1, 5):
            await socket.send_json(_trade("BTCUSDT", trade_id))
        await socket.ping(b"drain")
        pong = await _take(received)
        assert pong.type == aiohttp.WSMsgType.PONG and pong.data == b"drain"
        gap = await _take(queue)
        assert gap["reason"] == "queue_overflow"
        assert gap["coverage"] == "gap" and gap["resyncBars"] is True
        assert queue.empty()
        await socket.send_json(_trade("BTCUSDT", 5))
        resumed = await _take(queue)
        assert (resumed["state"], resumed["coverage"]) == ("live", "gap")
        assert (await _take(queue))["id"] == "5"


async def test_rejects_duplicate_trades_and_marks_observed_id_jump_for_one_pair(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with (
        _exchange(monkeypatch) as (feed, connections, received),
        feed.subscribe("binance:BTCUSDT", None) as bitcoin,
        feed.subscribe("binance:ETHUSDT", None) as ether,
    ):
        await _take(bitcoin)
        await _take(ether)
        socket = await _take(connections)
        await _ack(socket, received, "SUBSCRIBE", ["btcusdt@aggTrade", "ethusdt@aggTrade"])
        assert (await _take(bitcoin))["coverage"] == "unknown"
        assert (await _take(ether))["coverage"] == "unknown"

        await socket.send_json(_trade("BTCUSDT", 10))
        assert (await _take(bitcoin))["id"] == "10"
        for trade_id in (10, 9):
            await socket.send_json(_trade("BTCUSDT", trade_id))
        await socket.ping(b"verify-deduplication")
        assert (await _take(received)).data == b"verify-deduplication"
        assert bitcoin.empty()

        await socket.send_json(_trade("BTCUSDT", 12))
        await socket.send_json(_trade("ETHUSDT", 21))
        gap = await _take(bitcoin)
        assert (gap["state"], gap["reason"], gap["coverage"]) == (
            "reconnecting",
            "trade_id_gap",
            "gap",
        )
        assert gap["resyncBars"] is True
        assert (gap["expectedId"], gap["receivedId"]) == ("11", "12")
        next_status = await _take(bitcoin)
        assert (next_status["state"], next_status["coverage"]) == ("live", "gap")
        assert (await _take(bitcoin))["id"] == "12"
        assert (await _take(ether))["id"] == "21"

        async with feed.subscribe("binance:BTCUSDT", None) as added:
            assert (await _take(added))["coverage"] == "gap"


def test_spot_book_ticker_only_reports_an_exchange_time_when_present() -> None:
    stream = "btcusdt@bookTicker"
    data = {"s": "BTCUSDT", "u": 170, "a": "101", "A": "1", "b": "100", "B": "2"}
    local_ns = 1700000001000000000
    quote = live._market_event(stream, {"stream": stream, "data": data}, local_ns)
    assert quote is not None
    assert quote["type"] == "quote" and quote["feed"] == STREAM_FEED
    assert "sourceTimeNs" not in quote
    data["E"] = 1700000000015
    quote = live._market_event(stream, {"stream": stream, "data": data}, local_ns)
    assert quote is not None and quote["sourceTimeNs"] == "1700000000015000000"


async def test_invalid_keys_do_not_open_an_upstream_socket(monkeypatch: pytest.MonkeyPatch) -> None:
    async with _exchange(monkeypatch) as (feed, connections, _):

        async def rejected(symbol: str, interval: str) -> str:
            with pytest.raises(ApiError) as exc_info:
                async with feed.subscribe(symbol, interval):
                    pytest.fail("invalid subscription accepted")
            return exc_info.value.code

        assert await rejected("AAPL", "1m") == "unsupported_symbol"
        assert await rejected("binance:BTCUSDT", "30s") == "invalid_interval"
        assert connections.empty()


@pytest.mark.asyncio
async def test_worker_finished_restarts_clean_exit_while_subscribers_remain(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with aiohttp.ClientSession() as session:
        feed = live.StudioLive(session)
        sub = live._Subscriber(
            streams=frozenset({"btcusdt@aggTrade"}),
            queue=asyncio.Queue(),
        )
        feed._subscribers.add(sub)
        started: list[bool] = []

        def fake_start() -> None:
            started.append(True)

        monkeypatch.setattr(feed, "_start", fake_start)

        class CleanDoneTask:
            def cancelled(self) -> bool:
                return False

            def exception(self) -> BaseException | None:
                return None

        task: Any = CleanDoneTask()
        feed._worker = task
        feed._worker_finished(task)
        assert feed._worker is None
        assert started == [True]
        await feed.close()
