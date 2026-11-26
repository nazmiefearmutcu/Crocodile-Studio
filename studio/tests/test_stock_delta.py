"""The estimated delta follows exchange-aligned OHLCV candles."""

from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from studio import stock_delta
from studio.market import NS_PER_SECOND, ResponseCache


def _time(hour: int = 0, minute: int = 0) -> int:
    return int(datetime(2026, 11, 20, hour, minute, tzinfo=UTC).timestamp())


class _Provider:
    def __init__(
        self, session: tuple[int, int] | None = None, *, fine_gap: int | None = None
    ) -> None:
        self.calls = []
        self.session = session
        self.fine_gap = fine_gap

    async def fetch_chart(self, symbol: str, **kwargs):
        self.calls.append((symbol, kwargs))
        rows = [
            (_time(14, 30), 100, 101, 100),
            (_time(14, 35), 102, 102, 200),
            (_time(14, 40), 102, 102, 300),
            (_time(15, 25), 102, 101, 400),
            (_time(15, 30), 101, 100, 500),
            (_time(15, 35), 100, 100, 600),
            (_time(16, 2), 100, 105, 10_000),  # Off-grid last-trade snapshot.
            (_time(16, 5), 100, 105, 20_000),  # Lower candle hasn't closed yet.
        ]
        lower = kwargs["interval"]
        if lower == "1m":
            rows = [
                (stamp, 100, 101 if index % 2 == 0 else 99, 100)
                for index, stamp in enumerate(range(_time(14, 30), _time(15, 35), 60))
                if stamp != self.fine_gap
            ]
            rows.append((_time(15, 35) + 30, 105, 105, 0))  # Unaligned quote-only update.
        result = {
            "meta": {
                "symbol": symbol,
                "instrumentType": "EQUITY",
                "exchangeName": "NMS",
                "exchangeTimezoneName": "America/New_York",
                "currency": "USD",
                "dataGranularity": lower,
            },
            "timestamp": [row[0] for row in rows],
            "indicators": {
                "quote": [
                    {
                        "open": [row[1] for row in rows],
                        "high": [max(row[1], row[2]) for row in rows],
                        "low": [min(row[1], row[2]) for row in rows],
                        "close": [row[2] for row in rows],
                        "volume": [row[3] for row in rows],
                    }
                ]
            },
        }
        if lower == "1m":
            result["meta"]["regularMarketTime"] = _time(15, 35) + 30
        if self.session:
            start, end = self.session
            result["meta"].update(
                exchangeName="IST",
                currency="TRY",
                exchangeTimezoneName="Europe/Istanbul",
                tradingPeriods={"regular": [[{"start": start, "end": end}]]},
            )
            result["timestamp"] = [start + value - _time(14, 30) for value in result["timestamp"]]
        return 200, {"chart": {"result": [result]}}


def _delta(time, delta, volume, samples, sampled_through, lower="5m"):
    return {
        "time": time,
        "delta": delta,
        "volume": volume,
        "samples": samples,
        "sampledThrough": sampled_through,
        "lowerInterval": lower,
    }


@pytest.mark.asyncio
async def test_stock_volume_delta_uses_smaller_candles_and_preserves_session_anchor(monkeypatch):
    monkeypatch.setattr(stock_delta, "now_ns", lambda: _time(16, 7) * NS_PER_SECOND)
    provider = _Provider()
    market = SimpleNamespace(cache=ResponseCache(), stock_chart=provider)
    hour = await stock_delta.stock_volume_delta(market, "NVDA", "1h", _time(14, 30), _time(15, 30))
    assert hour["method"] == "estimated"
    assert hour["lowerInterval"] == "5m"
    assert hour["lowerIntervals"] == ["5m"]
    assert hour["bars"] == [
        _delta(_time(14, 30), 200, 1000, 4, _time(15, 30)),
        _delta(_time(15, 30), -1100, 1100, 2, _time(15, 40)),
    ]
    assert (
        await stock_delta.stock_volume_delta(market, "NVDA", "1h", _time(14, 30), _time(15, 30))
        is hour
    )
    assert len(provider.calls) == 1

    daily = await stock_delta.stock_volume_delta(market, "NVDA", "1d", _time(), _time())
    assert daily["bars"] == [_delta(_time(), -900, 2100, 6, _time(15, 40))]


@pytest.mark.asyncio
async def test_stock_volume_delta_reports_unavailable_without_fabricated_bars(monkeypatch):
    monkeypatch.setattr(stock_delta, "now_ns", lambda: _time(16, 7) * NS_PER_SECOND)
    provider = _Provider()
    market = SimpleNamespace(cache=ResponseCache(), stock_chart=provider)
    minute = await stock_delta.stock_volume_delta(
        market, "NVDA", "1m", _time(14, 30), _time(15, 30)
    )
    assert minute["bars"] == []
    assert minute["reason"] == "unsupported_interval"
    expired = await stock_delta.stock_volume_delta(market, "NVDA", "1h", 1, 30)
    assert expired["bars"] == []
    assert expired["reason"] == "no_coverage"
    assert provider.calls == []


@pytest.mark.asyncio
async def test_stock_volume_delta_uses_provider_anchor_when_it_differs_from_calendar(monkeypatch):
    monkeypatch.setattr(stock_delta, "now_ns", lambda: _time(8, 22) * NS_PER_SECOND)
    provider = _Provider(session=(_time(6, 30), _time(15)))
    market = SimpleNamespace(cache=ResponseCache(), stock_chart=provider)
    response = await stock_delta.stock_volume_delta(
        market, "THYAO@XIST", "1h", _time(6, 30), _time(7, 30)
    )
    assert response["bars"] == [
        _delta(_time(6, 30), 200, 1000, 4, _time(7, 30)),
        _delta(_time(7, 30), -1100, 1100, 2, _time(7, 40)),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("gap", [None, _time(14, 52)])
async def test_precise_tail_uses_only_contiguous_native_one_minute_rows(monkeypatch, gap):
    monkeypatch.setattr(stock_delta, "now_ns", lambda: (_time(15, 35) + 33) * NS_PER_SECOND)
    provider = _Provider(fine_gap=gap)
    market = SimpleNamespace(cache=ResponseCache(), stock_chart=provider)
    quote = await stock_delta.stock_volume_delta(
        market, "NVDA", "1h", _time(13), _time(15, 30), tail=True
    )
    assert quote["lowerIntervals"] == ["1m"]
    closed = [_delta(_time(14, 30), 0, 6000, 60, _time(15, 30), "1m")] if gap is None else []
    assert quote["bars"] == [*closed, _delta(_time(15, 30), 100, 500, 5, _time(15, 35), "1m")]
    assert len(provider.calls) == 1
    assert provider.calls[0][1]["interval"] == "1m"
    assert provider.calls[0][1]["period1"] == _time(14, 29)


@pytest.mark.asyncio
async def test_stale_partial_minute_data_does_not_replace_a_closed_parent(monkeypatch):
    monkeypatch.setattr(stock_delta, "now_ns", lambda: _time(16, 31) * NS_PER_SECOND)
    market = SimpleNamespace(cache=ResponseCache(), stock_chart=_Provider())
    quote = await stock_delta.stock_volume_delta(
        market, "NVDA", "1h", _time(14, 30), _time(15, 30), tail=True
    )
    assert quote["bars"] == [_delta(_time(14, 30), 0, 6000, 60, _time(15, 30), "1m")]
