"""Tests for Studio's keyless Yahoo Finance stock WebSocket stream."""

from __future__ import annotations

import asyncio
import base64
import struct
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import aiohttp
import pytest
from aiohttp import web
from studio import stock_stream
from studio.market import ApiError


def _varint(val: int) -> bytes:
    out = bytearray()
    while True:
        b = val & 0x7F
        val >>= 7
        if val:
            out.append(b | 0x80)
        else:
            out.append(b)
            break
    return bytes(out)


def _zigzag(val: int) -> bytes:
    encoded = (val << 1) ^ (val >> 63)
    return _varint(encoded)


def _encode_pricing(
    *,
    symbol: str,
    price: float,
    time_ms: int,
    market_hours: int = 1,
    change_percent: float = 1.25,
    day_volume: int = 100_000,
    price_hint: int | None = 2,
    bid: float = 0.0,
    ask: float = 0.0,
    currency: str = "USD",
) -> bytes:
    buf = bytearray()
    for field, text in ((1, symbol), (4, currency)):
        raw = text.encode("utf-8")
        buf.extend(_varint((field << 3) | 2))
        buf.extend(_varint(len(raw)))
        buf.extend(raw)
    for field, val in ((2, price), (8, change_percent), (23, bid), (25, ask)):
        if val:
            buf.extend(_varint((field << 3) | 5))
            buf.extend(struct.pack("<f", val))
    buf.extend(_varint((3 << 3) | 0))
    buf.extend(_zigzag(time_ms))
    buf.extend(_varint((7 << 3) | 0))
    buf.extend(_varint(market_hours))
    buf.extend(_varint((9 << 3) | 0))
    buf.extend(_zigzag(day_volume))
    if price_hint is not None:
        buf.extend(_varint((27 << 3) | 0))
        buf.extend(_zigzag(price_hint))
    return bytes(buf)


def test_decode_pricing_and_gbp_pence_scaling() -> None:
    raw = _encode_pricing(
        symbol="VOD.L",
        price=10395.0,
        time_ms=1796055884123,
        market_hours=1,
        change_percent=-0.5,
        day_volume=5_000_000,
        price_hint=2,
        bid=10390.0,
        ask=10400.0,
        currency="GBp",
    )
    decoded = stock_stream.decode_pricing(raw)
    assert decoded["id"] == "VOD.L"
    assert decoded["time"] == 1796055884123
    assert decoded["market_hours"] == 1
    assert decoded["day_volume"] == 5_000_000
    assert decoded["price_hint"] == 2
    scale = stock_stream._price_scale(decoded.get("currency"), 0)
    assert scale == 2
    assert stock_stream._clean_price(decoded["price"], decoded["price_hint"], scale) == 103.95
    assert stock_stream._clean_price(decoded["bid"], decoded["price_hint"], scale) == 103.9
    assert stock_stream._clean_price(decoded["ask"], decoded["price_hint"], scale) == 104.0
    # Respects price_hint <= 4 and falls back to 4 decimals when hint is None
    assert stock_stream._clean_price(150.10000610351562, 2, 0) == 150.1
    assert stock_stream._clean_price(12.34567, None, 0) == 12.3457


@asynccontextmanager
async def _mock_yahoo_ws(
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncIterator[
    tuple[
        stock_stream.StudioStockStream, list[web.WebSocketResponse], asyncio.Queue[dict[str, Any]]
    ]
]:
    sockets: list[web.WebSocketResponse] = []
    commands: asyncio.Queue[dict[str, Any]] = asyncio.Queue()

    async def ws_handler(request: web.Request) -> web.WebSocketResponse:
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        sockets.append(ws)
        async for msg in ws:
            if msg.type == aiohttp.WSMsgType.TEXT:
                await commands.put(msg.json())
        return ws

    app = web.Application()
    app.router.add_get("/", ws_handler)
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    monkeypatch.setattr(stock_stream, "YAHOO_STREAM", f"ws://127.0.0.1:{runner.addresses[0][1]}/")
    try:
        async with aiohttp.ClientSession() as session:
            stream = stock_stream.StudioStockStream(session)
            try:
                yield stream, sockets, commands
            finally:
                await stream.close()
    finally:
        await runner.cleanup()


@pytest.mark.asyncio
async def test_stock_stream_multiplexes_broadcasts_queue_overflow_and_reconnects(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from studio import live

    monkeypatch.setattr(live, "QUEUE_SIZE", 2)
    async with _mock_yahoo_ws(monkeypatch) as (stream, sockets, commands):
        with pytest.raises(ApiError):
            async with stream.subscribe("   "):
                pass

        async with stream.subscribe("NVDA") as q1:
            async with stream.subscribe("THYAO@XIST") as q2:
                s1 = await asyncio.wait_for(q1.get(), 5)
                s2 = await asyncio.wait_for(q2.get(), 5)
                assert s1["type"] == "status" and s2["type"] == "status"
                assert s1["feed"]["provider"] == "yahoo_chart"

                cmd = await asyncio.wait_for(commands.get(), 5)
                subscribed = set(cmd.get("subscribe", []))
                while subscribed != {"NVDA", "THYAO.IS"}:
                    cmd2 = await asyncio.wait_for(commands.get(), 5)
                    subscribed.update(cmd2.get("subscribe", []))

                while not q1.empty():
                    q1.get_nowait()
                while not q2.empty():
                    q2.get_nowait()

                # Send invalid base64 payload first (must be ignored safely)
                await sockets[0].send_json({"type": "pricing", "message": "not-valid-base64!!!"})
                payload = base64.b64encode(
                    _encode_pricing(
                        symbol="NVDA", price=150.25, time_ms=1796055900123, market_hours=1
                    )
                ).decode("ascii")
                await sockets[0].send_json({"type": "pricing", "message": payload})

                tick = await asyncio.wait_for(q1.get(), 5)
                assert tick["type"] == "tick"
                assert tick["symbol"] == "NVDA"
                assert tick["price"] == 150.25
                assert tick["time"] == 1796055900123
                assert tick["session"] == "regular"
                assert tick["feed"]["provider"] == "yahoo_chart"
                assert tick["feed"]["transport"] == "stream"
                assert q2.empty()

                # Fill q2 while q2 triggers QueueFull (mark_gap without crashing worker)
                bist_payload = base64.b64encode(
                    _encode_pricing(
                        symbol="THYAO.IS",
                        price=310.5,
                        time_ms=1796055901000,
                        market_hours=2,
                        currency="TRY",
                    )
                ).decode("ascii")
                for _ in range(4):
                    await sockets[0].send_json({"type": "pricing", "message": bist_payload})
                await asyncio.sleep(0.05)

            # q2 unsubscribed while q1 remains active -> server receives unsubscribe
            unsub = await asyncio.wait_for(commands.get(), 5)
            assert "THYAO.IS" in unsub.get("unsubscribe", [])

            # Force disconnect and verify reconnect status
            await sockets[0].close()
            st = await asyncio.wait_for(q1.get(), 5)
            assert st["type"] == "status"
            assert st["feed"]["provider"] == "yahoo_chart"


def test_decode_pricing_wire_types_and_market_hours() -> None:
    # Field 1 string ("NVDA"), field 12 (wire 1 f64), field 99 (wire 2 skip)
    buf = bytearray()
    buf.extend(_varint((1 << 3) | 2) + _varint(4) + b"NVDA")
    buf.extend(_varint((2 << 3) | 5) + struct.pack("<f", 120.5))
    buf.extend(_varint((12 << 3) | 1) + struct.pack("<d", 1.25))
    buf.extend(_varint((99 << 3) | 2) + _varint(3) + b"xyz")
    buf.extend(_varint((7 << 3) | 0) + _varint(0))  # market_hours = 0 -> pre
    buf.extend(_varint((8 << 3) | 5) + struct.pack("<f", 0.5))
    decoded = stock_stream.decode_pricing(bytes(buf))
    assert decoded["id"] == "NVDA"
    assert decoded["price"] == pytest.approx(120.5)
    assert decoded["change_percent"] == pytest.approx(0.5)
    assert decoded["market_hours"] == 0
    assert stock_stream._MARKET_PHASE[0] == "pre"
    assert stock_stream._MARKET_PHASE[1] == "regular"
    assert stock_stream._MARKET_PHASE[2] == "post"
    assert stock_stream._MARKET_PHASE[3] == "post"
    assert stock_stream._MARKET_PHASE.get(99, "regular") == "regular"
