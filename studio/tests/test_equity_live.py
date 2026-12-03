"""Tests for optional Alpaca US equities live stream adapter."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any

import pytest
from studio import equity_live
from studio.market import ApiError

from crocodile.core.schema.enums import AssetClass, Side
from crocodile.core.schema.records import Quote, Trade
from crocodile.equity.providers.alpaca.connector import FatalProviderError


def test_stock_ticker_accepts_us_venues_and_rejects_foreign() -> None:
    assert equity_live.stock_ticker("NVDA") == "NVDA"
    assert equity_live.stock_ticker("BRK.B@XNYS") == "BRK.B"
    assert equity_live.stock_ticker("AAPL@XNAS") == "AAPL"
    assert equity_live.stock_ticker("THYAO@XIST") is None
    assert equity_live.stock_ticker("bad ticker") is None


@pytest.mark.asyncio
async def test_unconfigured_or_foreign_symbol_rejects_cleanly(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("ALPACA_API_KEY", raising=False)
    monkeypatch.delenv("ALPACA_API_SECRET", raising=False)
    stream = equity_live.StudioEquityLive()
    assert stream.configured is False

    with pytest.raises(ApiError) as bad_exch:
        async with stream.subscribe("THYAO@XIST"):
            pass
    assert bad_exch.value.code == "unsupported_exchange"

    with pytest.raises(ApiError) as not_cfg:
        async with stream.subscribe("NVDA"):
            pass
    assert not_cfg.value.code == "no_equity_feed"


@pytest.mark.asyncio
async def test_equity_live_streams_deduped_quotes_trades_replay_and_dynamic_diff(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ALPACA_API_KEY", "k")
    monkeypatch.setenv("ALPACA_API_SECRET", "s")
    monkeypatch.setenv("ALPACA_FEED", "iex")

    class FakeTransport:
        def __init__(self, payloads: list[bytes], fail_fatal: bool = False) -> None:
            self._payloads = payloads
            self._fail_fatal = fail_fatal
            self.sent: list[bytes] = []
            self.closed = False

        async def connect(self) -> None:
            pass

        async def send(self, data: bytes) -> None:
            self.sent.append(data)

        async def close(self) -> None:
            self.closed = True

        def __aiter__(self) -> AsyncIterator[bytes]:
            return self._gen()

        async def _gen(self) -> AsyncIterator[bytes]:
            for p in self._payloads:
                yield p
                await asyncio.sleep(0)
            if self._fail_fatal:
                raise FatalProviderError("unauthorized")
            await asyncio.sleep(5)

    stamp = 1_795_455_600_000_000_000
    q1 = Quote(
        source="alpaca",
        symbol="NVDA",
        symbol_raw="NVDA",
        source_ts=stamp,
        local_ts=stamp,
        asset_class=AssetClass.EQUITY,
        bid_px=150.0,
        bid_sz=10,
        ask_px=150.1,
        ask_sz=10,
    )
    t1 = Trade(
        source="alpaca",
        symbol="NVDA",
        symbol_raw="NVDA",
        source_ts=stamp,
        local_ts=stamp,
        asset_class=AssetClass.EQUITY,
        id="7",
        price=150.05,
        amount=2,
        side=Side.UNKNOWN,
    )

    payloads = [
        json.dumps([{"T": "subscription", "trades": ["NVDA"], "quotes": ["NVDA"]}]).encode(),
        json.dumps(["dup"]).encode(),
    ]
    created: list[FakeTransport] = []

    class FakeProvider:
        rest_url = "https://data.alpaca.markets"

        def __init__(
            self,
            symbols: list[str],
            channels: list[str],
            sink: object,
            registry: object,
            feed: str = "iex",
        ) -> None:
            self.symbols = symbols
            self.transport = FakeTransport(payloads)
            created.append(self.transport)

        async def _subscribe(self, transport: Any) -> None:
            pass

        def normalize(self, message: object, local_ns: int) -> list[Quote | Trade]:
            if isinstance(message, list) and message == ["dup"]:
                return [q1]
            return [q1, q1, t1]

    monkeypatch.setattr(equity_live, "AlpacaProvider", FakeProvider)
    stream = equity_live.StudioEquityLive()
    try:
        async with stream.subscribe("NVDA") as queue:
            events: list[dict[str, Any]] = []
            for _ in range(4):
                events.append(await asyncio.wait_for(queue.get(), 3))
            assert [e["type"] for e in events] == ["status", "status", "quote", "execution"]
            assert events[0]["state"] == "connecting"
            assert events[0]["feed"]["provider"] == "alpaca"
            assert events[1]["state"] == "live"
            assert events[1]["feed"]["provider"] == "alpaca"
            assert events[2]["bid"] == 150.0
            assert events[3]["price"] == 150.05
            assert queue.empty()

            # Late-joining subscriber gets live status + replayed latest quote immediately
            async with stream.subscribe("NVDA") as late_q:
                late_status = await asyncio.wait_for(late_q.get(), 3)
                late_quote = await asyncio.wait_for(late_q.get(), 3)
                assert late_status["state"] == "live"
                assert late_quote["type"] == "quote"
                assert late_quote["bid"] == 150.0

            # Dynamic diff when a second symbol joins and leaves
            async with stream.subscribe("AAPL") as aapl_q:
                assert (await asyncio.wait_for(aapl_q.get(), 3))["state"] in ("connecting", "live")
                await asyncio.sleep(0.05)
                assert any(b'"subscribe"' in raw for raw in created[0].sent)
            await asyncio.sleep(0.05)
            assert any(b'"unsubscribe"' in raw for raw in created[0].sent)
    finally:
        await stream.close()


@pytest.mark.asyncio
async def test_equity_live_fatal_error_timeout_and_queue_overflow(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ALPACA_API_KEY", "k")
    monkeypatch.setenv("ALPACA_API_SECRET", "s")
    monkeypatch.setenv("ALPACA_FEED", "iex")

    # 1. FatalProviderError sets rejected=True and pushes provider_unavailable
    class FatalTransport:
        def __init__(self) -> None:
            self.sent: list[bytes] = []

        async def connect(self) -> None:
            pass

        async def close(self) -> None:
            pass

        def __aiter__(self) -> AsyncIterator[bytes]:
            return self._gen()

        async def _gen(self) -> AsyncIterator[bytes]:
            if False:
                yield b""
            raise FatalProviderError("bad key")

    class FatalProvider:
        rest_url = "https://data.alpaca.markets"

        def __init__(self, *_args: object, **_kwargs: object) -> None:
            self.transport = FatalTransport()

        async def _subscribe(self, transport: Any) -> None:
            pass

        def normalize(self, message: object, local_ns: int) -> list[object]:
            return []

    monkeypatch.setattr(equity_live, "AlpacaProvider", FatalProvider)
    stream = equity_live.StudioEquityLive()
    try:
        async with stream.subscribe("NVDA") as q:
            st1 = await asyncio.wait_for(q.get(), 3)
            st2 = await asyncio.wait_for(q.get(), 3)
            assert st1["state"] == "connecting"
            assert st2["reason"] == "provider_unavailable"
            assert st2["feed"]["provider"] == "alpaca"
            assert stream.rejected is True
    finally:
        await stream.close()

    # 2. Connect TimeoutError recovers on retry + QueueFull slot guard prevents crash
    from studio import live

    monkeypatch.setattr(live, "QUEUE_SIZE", 2)
    attempts = 0
    stamp = 1_795_455_600_000_000_000
    t_overflow = Trade(
        source="alpaca",
        symbol="NVDA",
        symbol_raw="NVDA",
        source_ts=stamp,
        local_ts=stamp,
        asset_class=AssetClass.EQUITY,
        id="88",
        price=151.0,
        amount=1,
        side=Side.BUY,
    )

    class TimeoutThenLiveTransport:
        def __init__(self, attempt: int) -> None:
            self._attempt = attempt

        async def connect(self) -> None:
            if self._attempt == 1:
                raise TimeoutError("connect timed out")

        async def close(self) -> None:
            pass

        def __aiter__(self) -> AsyncIterator[bytes]:
            return self._gen()

        async def _gen(self) -> AsyncIterator[bytes]:
            yield json.dumps(
                [{"T": "subscription", "trades": ["NVDA"], "quotes": ["NVDA"]}]
            ).encode()
            yield json.dumps(["msg1"]).encode()
            yield json.dumps(["msg2"]).encode()
            yield json.dumps(["msg3"]).encode()
            await asyncio.sleep(5)

    class RetryProvider:
        rest_url = "https://data.alpaca.markets"

        def __init__(self, *_args: object, **_kwargs: object) -> None:
            nonlocal attempts
            attempts += 1
            self.transport = TimeoutThenLiveTransport(attempts)

        async def _subscribe(self, transport: Any) -> None:
            pass

        def normalize(self, message: object, local_ns: int) -> list[Trade]:
            return [t_overflow]

    monkeypatch.setattr(equity_live, "AlpacaProvider", RetryProvider)
    stream2 = equity_live.StudioEquityLive()
    try:
        async with stream2.subscribe("NVDA") as q2:
            st_conn = await asyncio.wait_for(q2.get(), 4)
            assert st_conn["state"] == "connecting"
            st_rec = await asyncio.wait_for(q2.get(), 4)
            assert st_rec["state"] == "reconnecting"
            st_gap = await asyncio.wait_for(q2.get(), 4)
            assert st_gap["state"] == "reconnecting"
            assert st_gap["reason"] == "queue_overflow"
            assert st_gap["coverage"] == "gap"
            assert attempts >= 2
    finally:
        await stream2.close()
