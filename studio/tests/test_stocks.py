"""Stock history and selected asset boards through Studio's provider adapters."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any, cast

import pytest
from studio import stocks
from studio.market import ApiError, ResponseCache
from studio.overnight import OvernightBars

from crocodile.equity.providers.base import TransientProviderError

SECOND = 1_000_000_000


def _at(day: int, hour: int, minute: int = 0) -> int:
    return int(datetime(2026, 11, day, hour, minute, tzinfo=UTC).timestamp())


def _chart(
    raw: str,
    exchange: str,
    currency: str,
    interval: str,
    times: list[int],
    values: list[float],
    *,
    kind: str = "EQUITY",
    end: int | None = None,
    zone: str = "Europe/Istanbul",
) -> dict[str, Any]:
    session = {"regular": {"end": end}} if end is not None else {}
    return {
        "chart": {
            "result": [
                {
                    "meta": {
                        "symbol": raw,
                        "instrumentType": kind,
                        "exchangeName": exchange,
                        "currency": currency,
                        "dataGranularity": interval,
                        "shortName": raw,
                        "exchangeTimezoneName": zone,
                        "currentTradingPeriod": session,
                    },
                    "timestamp": times,
                    "indicators": {
                        "quote": [
                            {
                                "open": values,
                                "high": values,
                                "low": values,
                                "close": values,
                                "volume": [2] * len(times),
                            }
                        ]
                    },
                }
            ]
        }
    }


class ChartProvider:
    def __init__(self, payloads: dict[str, Any]) -> None:
        self.payloads = payloads
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def fetch_chart(self, symbol: str, **kwargs: Any) -> tuple[int, Any]:
        self.calls.append((symbol, kwargs))
        result = self.payloads.get(symbol)
        if isinstance(result, Exception):
            raise result
        return (200, result) if result is not None else (404, None)

    async def close(self) -> None:
        pass


def _market(
    monkeypatch: pytest.MonkeyPatch, observed: int, payloads: dict[str, Any]
) -> tuple[Any, ChartProvider]:
    client = ChartProvider(payloads)
    market: Any = SimpleNamespace(cache=ResponseCache(), stock_chart=client)
    monkeypatch.setattr(stocks, "now_ns", lambda: observed * SECOND)
    monkeypatch.setattr(stocks, "YahooChartClient", lambda: client)
    return market, client


@pytest.mark.asyncio
async def test_hourly_alias_delay_sort_order_paging_and_cache(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    market, client = _market(
        monkeypatch,
        _at(20, 14, 20),
        {
            "THYAO.IS": _chart(
                "THYAO.IS",
                "IST",
                "TRY",
                "1h",
                [_at(20, 13, 30), _at(20, 12, 30), _at(20, 11, 30)],
                [130, 120, 110],
            )
        },
    )

    page = await stocks.stock_bars(market, "THYAO@XIST", "1h", 10, None)
    cached = await stocks.stock_bars(market, "yahoo_chart:THYAO.IS", "1h", 10, None)
    assert page is cached
    assert len(client.calls) == 1
    assert page["symbol"] == "THYAO@XIST"
    assert page["mode"] == "stock"
    assert page["venue"] == "XIST"
    assert page["delaySeconds"] == 900
    assert page["observedAt"] == _at(20, 14, 20)
    assert [bar["time"] for bar in page["bars"]] == [_at(20, 11, 30), _at(20, 12, 30)]
    assert all(bar["closed"] for bar in page["bars"])
    assert "ema20" in page["bars"][-1]

    older = await stocks.stock_bars(market, "THYAO@XIST", "1h", 10, _at(20, 12, 30))
    assert [bar["time"] for bar in older["bars"]] == [_at(20, 11, 30)]
    assert client.calls[-1][1]["period2"] == _at(20, 12, 30)

    count = len(client.calls)
    # 8 days ago is within the 29-day 1m retention window and fetches a 7-day chunk
    client.payloads["THYAO.IS"] = _chart(
        "THYAO.IS",
        "IST",
        "TRY",
        "1m",
        [_at(12, 14, 15)],
        [105.0],
    )
    chunk_1m = await stocks.stock_bars(market, "THYAO@XIST", "1m", 10, _at(12, 14, 20))
    assert len(client.calls) == count + 1
    assert client.calls[-1][1]["period1"] == _at(12, 14, 20) - 1 - 7 * stocks.DAY_SECONDS
    assert [bar["time"] for bar in chunk_1m["bars"]] == [_at(12, 14, 15)]

    count = len(client.calls)
    # 31 days ago is outside the 29-day 1m retention window -> empty without upstream request
    retained = await stocks.stock_bars(market, "THYAO@XIST", "1m", 10, _at(20, 14, 20) - 31 * 86400)
    assert retained["bars"] == []
    assert retained["observedAt"] is None
    assert retained["complete"] is True
    assert len(client.calls) == count


@pytest.mark.asyncio
async def test_daily_session_and_quote_unit(monkeypatch: pytest.MonkeyPatch) -> None:
    observed = _at(20, 16, 40)
    market, _ = _market(
        monkeypatch,
        observed,
        {
            "VOD.L": _chart(
                "VOD.L",
                "LSE",
                "GBp",
                "1d",
                [_at(19, 8), _at(20, 8), _at(20, 16, 38)],
                [108.37, 109.38, 109.19],
                end=_at(20, 16, 30),
                zone="Europe/London",
            )
        },
    )

    page = await stocks.stock_bars(market, "VOD@XLON", "1d", 10, None)
    assert page["currency"] == "GBP"
    assert page["delaySeconds"] == 1200
    assert page["feed"]["adjustment"] == "split_adjusted"
    assert [bar["time"] for bar in page["bars"]] == [_at(19, 0)]
    assert "sourceTimeNs" not in page["bars"][0]
    assert page["bars"][0]["close"] == pytest.approx(1.0837)
    assert page["bars"][0]["volume"] == 2

    monkeypatch.setattr(stocks, "now_ns", lambda: _at(20, 17) * SECOND)
    closed = await stocks.stock_bars(market, "VOD@XLON", "1d", 9, None)
    assert [bar["time"] for bar in closed["bars"]] == [_at(19, 0), _at(20, 0)]
    assert closed["bars"][-1]["close"] == pytest.approx(1.0919)


@pytest.mark.asyncio
async def test_daily_axis_dates_follow_exchange_holidays_without_adding_bars(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload = _chart("NVDA", "NMS", "USD", "1d", [_at(25, 14, 30)], [166], zone="America/New_York")
    market, _ = _market(monkeypatch, _at(26, 19), {"NVDA": payload})

    latest = await stocks.stock_bars(market, "NVDA", "1d", 10, None)
    assert [bar["time"] for bar in latest["bars"]] == [_at(25, 0)]
    assert latest["futureSessions"][:3] == [_at(25, 0), _at(27, 0), _at(30, 0)]
    assert len(latest["futureSessions"]) <= 31

    older = await stocks.stock_bars(market, "NVDA", "1d", 10, _at(26, 0))
    assert "futureSessions" not in older


@pytest.mark.asyncio
@pytest.mark.parametrize("interval", ["1h", "1d"])
async def test_current_native_bar_is_separate_from_history_and_quote_snapshot(
    monkeypatch: pytest.MonkeyPatch, interval: str
) -> None:
    regular_start, regular_end = _at(20, 14, 30), _at(20, 21)
    start = _at(20, 17, 30) if interval == "1h" else regular_start
    previous = _at(20, 16, 30) if interval == "1h" else _at(19, 14, 30)
    stamp = _at(20, 18, 6)
    payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        interval,
        [previous, start, stamp],
        [166, 164, 163.9],
        end=regular_end,
        zone="America/New_York",
    )
    result = payload["chart"]["result"][0]
    meta = result["meta"]
    meta["currentTradingPeriod"]["regular"]["start"] = regular_start
    meta.update(regularMarketTime=stamp, regularMarketPrice=163.9)
    quote = result["indicators"]["quote"][0]
    quote.update(
        open=[166, 165, 163.9], high=[166, 167, 163.9], low=[166, 163, 163.9], volume=[2, 19, 0]
    )
    market, _ = _market(monkeypatch, _at(20, 18, 7), {"NVDA": payload})

    with_open = await stocks.stock_bars(market, "NVDA", interval, 10, None, include_open=True)
    plain = await stocks.stock_bars(market, "NVDA", interval, 10, None)
    assert with_open["bars"] == plain["bars"]
    assert all(bar["closed"] for bar in with_open["bars"])
    assert "openBar" not in plain
    assert with_open["feed"]["id"] == "yahoo_chart:regular"
    assert with_open["feed"]["adjustment"] == ("raw" if interval == "1h" else "split_adjusted")
    if interval == "1h":
        assert with_open["bars"][0]["sourceTimeNs"] == str(previous * SECOND)
    assert with_open["openBar"] == {
        "time": start if interval == "1h" else _at(20, 0),
        "startTime": start,
        "endTime": _at(20, 18, 30) if interval == "1h" else regular_end,
        "sampledAt": stamp,
        "sourceTimeNs": str(start * SECOND),
        "feed": {
            "id": "yahoo_chart:regular",
            "provider": "yahoo_chart",
            "scope": "regular",
            "transport": "poll",
            "session": "regular",
            "adjustment": "raw",
        },
        "open": 165,
        "high": 167,
        "low": 163,
        "close": 164,
        "volume": 19,
        "closed": False,
        "buyVolume": None,
        "sellVolume": None,
        "trades": None,
    }

    older = await stocks.stock_bars(market, "NVDA", interval, 10, start, include_open=True)
    assert "openBar" not in older


@pytest.mark.asyncio
async def test_extended_us_history_and_half_day_boundary_preserve_source(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    pre_start, opened = _at(27, 9), _at(27, 14, 30)
    close, post_end = _at(27, 18), _at(27, 22)
    overnight = _at(27, 8)
    pre_bar, last_regular = _at(27, 14), _at(27, 17, 30)
    quote_time = close - 1
    payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        "60m",
        [pre_bar, opened, last_regular, close, quote_time],
        [101, 102, 103, 104, 105],
        zone="America/New_York",
    )
    result = payload["chart"]["result"][0]
    periods = {
        "pre": {"start": pre_start, "end": opened},
        "regular": {"start": opened, "end": close},
        "post": {"start": close, "end": post_end},
    }
    result["meta"].update(
        currentTradingPeriod=periods,
        tradingPeriods={phase: [[period]] for phase, period in periods.items()},
        regularMarketTime=quote_time,
    )
    result["indicators"]["quote"][0]["volume"] = [0, 25, 12, 0, 0]
    market, client = _market(monkeypatch, close + 5 * 60, {"NVDA": payload})
    market.session = object()
    requests: list[tuple[object, str, str, int, int]] = []

    async def fake_overnight(
        session: object, symbol: str, interval: str, start: int, end: int
    ) -> OvernightBars:
        requests.append((session, symbol, interval, start, end))
        bar = dict(
            time=overnight,
            session="overnight",
            source="alpaca_boats",
            closed=True,
            open=100,
            high=100,
            low=100,
            close=100,
            volume=20,
        )
        return OvernightBars([bar], "available", 900)

    monkeypatch.setattr(stocks, "overnight_bars", fake_overnight)
    page = await stocks.stock_bars(market, "NVDA", "1h", 10, None, include_open=True, extended=True)
    assert client.calls[0][1]["include_prepost"] is True
    assert page["sessionCoverage"] == {
        "extended": True,
        "overnight": "available",
        "overnightDelaySeconds": 900,
        "timeZone": "America/New_York",
    }
    assert page["feed"]["id"] == "yahoo_chart:extended"
    assert [(bar["time"], bar["session"]) for bar in page["bars"]] == [
        (overnight, "overnight"),
        (pre_bar, "pre"),
        (opened, "regular"),
        (last_regular, "regular"),
    ]
    assert page["bars"][0]["source"] == "alpaca_boats"
    assert page["bars"][1]["volume"] is None
    assert page["openBar"]["session"] == "post"
    assert page["openBar"]["startTime"] == close
    assert page["openBar"]["endTime"] == close + 3600
    assert page["openBar"]["sourceTimeNs"] == str(close * SECOND)

    plain = await stocks.stock_bars(market, "NVDA", "1h", 10, None, include_open=True)
    assert "sessionCoverage" not in plain
    assert plain["feed"]["id"] == "yahoo_chart:regular"
    assert client.calls[-1][1]["include_prepost"] is False
    assert len(requests) == 1


@pytest.mark.asyncio
async def test_delayed_native_bar_is_replaced_by_closed_bar_after_delayed_end(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    start, stamp = _at(20, 13, 30), _at(20, 14, 25)
    payload = _chart(
        "THYAO.IS",
        "IST",
        "TRY",
        "1h",
        [_at(20, 12, 30), start, stamp],
        [310, 315, 316],
        end=_at(20, 15),
    )
    meta = payload["chart"]["result"][0]["meta"]
    meta["currentTradingPeriod"]["regular"]["start"] = _at(20, 6, 30)
    meta.update(regularMarketTime=stamp, regularMarketPrice=316)
    market, _ = _market(monkeypatch, _at(20, 14, 40), {"THYAO.IS": payload})
    open_response = await stocks.stock_bars(market, "THYAO@XIST", "1h", 10, None, include_open=True)
    assert open_response["openBar"]["time"] == start
    assert open_response["openBar"]["endTime"] == _at(20, 14, 30)
    assert open_response["bars"][-1]["time"] == _at(20, 12, 30)

    monkeypatch.setattr(stocks, "now_ns", lambda: _at(20, 14, 45) * SECOND)
    closed = await stocks.stock_bars(market, "THYAO@XIST", "1h", 9, None, include_open=True)
    assert "openBar" not in closed
    assert closed["bars"][-1]["time"] == start
    assert closed["bars"][-1]["closed"] is True


@pytest.mark.asyncio
async def test_flat_current_quote_at_bucket_boundary_does_not_create_a_candle(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stamp = _at(20, 17, 30)
    payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1h",
        [_at(20, 16, 30), stamp],
        [166, 164],
        end=_at(20, 21),
        zone="America/New_York",
    )
    result = payload["chart"]["result"][0]
    result["meta"]["currentTradingPeriod"]["regular"]["start"] = _at(20, 14, 30)
    result["meta"].update(regularMarketTime=stamp, regularMarketPrice=164)
    result["indicators"]["quote"][0]["volume"][-1] = 0
    market, _ = _market(monkeypatch, stamp, {"NVDA": payload})
    response = await stocks.stock_bars(market, "NVDA", "1h", 10, None, include_open=True)
    assert "openBar" not in response
    assert response["bars"][-1]["close"] == 166


@pytest.mark.asyncio
async def test_daily_fx_aggregate_may_be_timestamped_at_quote_time(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    stamp = _at(20, 18, 6)
    payload = _chart(
        "EURUSD=X",
        "CCY",
        "USD",
        "1d",
        [_at(19, 0), stamp],
        [1.09, 1.10],
        kind="CURRENCY",
        end=_at(20, 23, 59),
        zone="UTC",
    )
    result = payload["chart"]["result"][0]
    result["meta"]["currentTradingPeriod"]["regular"]["start"] = _at(20, 0)
    result["meta"].update(regularMarketTime=stamp, regularMarketPrice=1.10)
    result["indicators"]["quote"][0].update(
        open=[1.09, 1.09], high=[1.09, 1.12], low=[1.09, 1.085], volume=[0, 0]
    )
    market, _ = _market(monkeypatch, _at(20, 18, 7), {"EURUSD=X": payload})
    response = await stocks.stock_bars(
        market, "yahoo_chart:EURUSD=X", "1d", 10, None, include_open=True
    )
    assert response["openBar"]["time"] == _at(20, 0)
    assert response["openBar"]["sampledAt"] == stamp
    assert response["openBar"]["open"] == 1.09
    assert response["openBar"]["high"] == 1.12
    assert response["openBar"]["low"] == 1.085
    assert response["openBar"]["close"] == 1.10
    assert response["openBar"]["volume"] == 0


@pytest.mark.asyncio
async def test_stock_quote_uses_timestamped_last_price_independently_of_candles(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    observed = _at(20, 14, 20)
    payload = _chart("THYAO.IS", "IST", "TRY", "1d", [_at(19, 0)], [307.0])
    meta = payload["chart"]["result"][0]["meta"]
    meta.update(regularMarketPrice=312.5, regularMarketTime=observed - 900, chartPreviousClose=303)
    market, client = _market(monkeypatch, observed, {"THYAO.IS": payload})

    quote = await stocks.stock_quote(market, "THYAO@XIST")
    assert await stocks.stock_quote(market, "yahoo_chart:THYAO.IS") is quote
    assert client.calls[0][1]["interval"] == "1d"
    assert len(client.calls) == 1
    schedule = quote["sessionSchedule"]
    assert schedule["timeZone"] == "Europe/Istanbul"
    assert schedule["venue"] == "XIST"
    assert schedule["hasExtended"] is False
    assert schedule["windows"][:2] == [
        {"session": "regular", "start": _at(20, 7, 0), "end": _at(20, 15, 0)},
        {"session": "regular", "start": _at(23, 7, 0), "end": _at(23, 15, 0)},
    ]
    assert {key: value for key, value in quote.items() if key != "sessionSchedule"} == {
        "symbol": "THYAO@XIST",
        "source": "yahoo_chart",
        "feed": {
            "id": "yahoo_chart:regular",
            "provider": "yahoo_chart",
            "scope": "regular",
            "transport": "poll",
            "session": "regular",
            "adjustment": "raw",
        },
        "price": 312.5,
        "time": observed - 900,
        "sourceTimeNs": str((observed - 900) * SECOND),
        "observedAt": observed,
        "currency": "TRY",
        "delaySeconds": 900,
        "change": None,
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("symbol", "raw", "exchange", "kind", "unit", "value", "price", "currency"),
    [
        ("VOD@XLON", "VOD.L", "LSE", "EQUITY", "GBp", 109.37, 1.0937, "GBP"),
        ("yahoo_chart:EURUSD=X", "EURUSD=X", "CCY", "CURRENCY", "USD", 1.085, 1.085, "USD"),
        ("yahoo_chart:^TNX", "^TNX", "CGI", "INDEX", "USD", 4.2, 4.2, None),
    ],
)
async def test_stock_quote_normalizes_minor_units_and_handles_daily_only_assets(
    monkeypatch: pytest.MonkeyPatch,
    symbol: str,
    raw: str,
    exchange: str,
    kind: str,
    unit: str,
    value: float,
    price: float,
    currency: str | None,
) -> None:
    observed = _at(20, 14, 20)
    payload = _chart(raw, exchange, unit, "1d", [], [], kind=kind)
    payload["chart"]["result"][0]["meta"].update(
        regularMarketPrice=value,
        regularMarketTime=observed,
    )
    market, _ = _market(monkeypatch, observed, {raw: payload})
    quote = await stocks.stock_quote(market, symbol)
    assert quote["price"] == pytest.approx(price)
    assert quote["currency"] == currency


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("fields", "status", "code"),
    [
        ({"regularMarketPrice": None}, 404, "quote_unavailable"),
        ({"regularMarketPrice": float("nan")}, 404, "quote_unavailable"),
        ({"regularMarketTime": True}, 404, "quote_unavailable"),
        ({"regularMarketTime": _at(21, 0)}, 404, "quote_unavailable"),
        ({"symbol": "TSLA"}, 502, "invalid_upstream"),
        ({"exchangeName": "IST"}, 502, "invalid_upstream"),
        ({"currency": "unknown"}, 502, "invalid_upstream"),
    ],
)
async def test_stock_quote_rejects_invalid_provider_fields(
    monkeypatch: pytest.MonkeyPatch, fields: dict[str, Any], status: int, code: str
) -> None:
    observed = _at(20, 14, 20)
    payload = _chart("NVDA", "NMS", "USD", "1d", [], [])
    meta = payload["chart"]["result"][0]["meta"]
    meta.update(regularMarketPrice=170.1, regularMarketTime=observed)
    meta.update(fields)
    market, _ = _market(monkeypatch, observed, {"NVDA": payload})
    with pytest.raises(ApiError) as caught:
        await stocks.stock_quote(market, "NVDA")
    assert (caught.value.status, caught.value.code) == (status, code)


@pytest.mark.asyncio
async def test_exact_discovery_returns_only_evidenced_listings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    market, client = _market(
        monkeypatch,
        _at(20, 14),
        {"SISE.IS": _chart("SISE.IS", "IST", "TRY", "1d", [_at(19, 7)], [42], end=_at(20, 15))},
    )
    results = await stocks.stock_symbols(market, "sise")
    assert [row["id"] for row in results["symbols"]] == ["SISE@XIST"]
    assert results["symbols"][0]["currency"] == "TRY"
    assert [symbol for symbol, _ in client.calls] == ["SISE", "SISE.IS"]
    assert (await stocks.stock_symbols(market, "zzzzzz"))["symbols"] == []
    assert stocks._listing("yahoo_chart:247540.KQ") is None


@pytest.mark.asyncio
async def test_rate_limit_is_an_api_error(monkeypatch: pytest.MonkeyPatch) -> None:
    market, _ = _market(
        monkeypatch,
        _at(20, 14),
        {"AAPL": TransientProviderError("yahoo_chart rate-limited (429) for AAPL")},
    )
    with pytest.raises(ApiError) as caught:
        await stocks.stock_bars(market, "AAPL", "5m", 5, None)
    assert (caught.value.status, caught.value.code, caught.value.retry_after) == (
        429,
        "rate_limit",
        5,
    )


@pytest.mark.asyncio
async def test_bond_board_reports_yield_and_percentage_point_change(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    market, _ = _market(
        monkeypatch,
        _at(20, 22),
        {
            "^TNX": _chart(
                "^TNX",
                "CGI",
                "USD",
                "1d",
                [_at(19, 14), _at(20, 14)],
                [4.1, 4.2],
                kind="INDEX",
                end=_at(20, 21),
                zone="America/Chicago",
            )
        },
    )
    board = await stocks.asset_board(market, "bonds")
    assert len(board["rows"]) == 1
    row = board["rows"][0]
    assert row["chartSymbol"] == "yahoo_chart:^TNX"
    assert row["kind"] == "bond"
    assert row["currency"] is None and row["unit"] == "%"
    assert row["changeUnit"] == "pp"
    assert row["change"] == pytest.approx(0.1)
    assert row["price"] == pytest.approx(4.2)


@pytest.mark.asyncio
async def test_options_board_uses_provider_mark_unit_and_omits_contract_chart(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    market = cast(Any, SimpleNamespace(cache=ResponseCache()))
    record = SimpleNamespace(
        symbol="BTC-21NOV26-70000-C",
        strike=70_000,
        expiry=_at(21, 0) * SECOND,
        source_ts=_at(20, 14) * SECOND,
        mark_price=0.02,
        bid_px=0.01,
        ask_px=0.03,
        opt_type=SimpleNamespace(value="call"),
    )

    class ChainProvider:
        async def deribit(self, base: str) -> Any:
            assert base == "BTC"
            return SimpleNamespace(
                captured_ns=_at(20, 14) * SECOND,
                underlying_price=69_999,
                underlying="BTC",
                source="deribit",
                delay_s=0,
                premium_unit="BTC",
                contracts=(SimpleNamespace(record=record),),
            )

        async def close(self) -> None:
            pass

    monkeypatch.setattr(stocks, "PublishedChains", ChainProvider)
    board = await stocks.asset_board(market, "options")
    row = board["rows"][0]
    assert row["source"] == "deribit"
    assert row["currency"] == "BTC"
    assert row["priceType"] == "mark" and row["price"] == 0.02
    assert row["change"] is None and "chartSymbol" not in row


@pytest.mark.asyncio
async def test_closed_intraday_final_bar_reconciles_with_official_regular_close(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reg_start, reg_end = _at(20, 14, 30), _at(20, 21)
    payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1h",
        [_at(20, 19, 30), _at(20, 20, 30)],
        [149.1, 149.6],
        end=reg_end,
        zone="America/New_York",
    )
    meta = payload["chart"]["result"][0]["meta"]
    meta["currentTradingPeriod"]["regular"] = {"start": reg_start, "end": reg_end}
    meta.update(regularMarketTime=reg_end, regularMarketPrice=150.49)
    market, _ = _market(monkeypatch, reg_end + 3600, {"NVDA": payload})

    regular = await stocks.stock_bars(
        market, "NVDA", "1h", 10, None, include_open=True, extended=False
    )
    assert "openBar" not in regular
    assert regular["bars"][-1]["close"] == pytest.approx(150.49)
    assert regular["bars"][-1]["high"] == pytest.approx(150.49)

    market.session = None
    extended = await stocks.stock_bars(
        market, "NVDA", "1h", 10, None, include_open=True, extended=True
    )
    assert extended["bars"][-1]["close"] == pytest.approx(149.6)

    daily_payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1d",
        [_at(19, 14, 30), reg_start],
        [149.1, 150.49000549316406],
        end=reg_end,
        zone="America/New_York",
    )
    daily_meta = daily_payload["chart"]["result"][0]["meta"]
    daily_meta["currentTradingPeriod"]["regular"] = {"start": reg_start, "end": reg_end}
    daily_meta.update(regularMarketTime=reg_end, regularMarketPrice=150.49)
    daily_market, _ = _market(monkeypatch, reg_end + 3600, {"NVDA": daily_payload})
    daily = await stocks.stock_bars(
        daily_market, "NVDA", "1d", 10, None, include_open=True, extended=False
    )
    assert daily["bars"][-1]["close"] == 150.49


@pytest.mark.asyncio
async def test_stock_depth_scales_london_pence_and_handles_closed_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from crocodile.equity.universal.live.model import LiveLevel, LiveListing, LiveSnapshot

    class FakeLiveFeed:
        def __init__(self, snapshots: dict[str, LiveSnapshot]) -> None:
            self._snapshots = snapshots

        async def identify(self, listing: LiveListing) -> LiveListing:
            return listing

        async def poll(self, listing: LiveListing) -> LiveSnapshot | None:
            return self._snapshots.get(listing.symbol)

    vod_snapshot = LiveSnapshot(
        source="cboe_europe",
        listing=LiveListing(mic="XLON", local_symbol="VOD"),
        symbol_raw="VODl",
        captured_ns=_at(20, 14, 0) * SECOND,
        last=10390.0,
        prev_close=10300.0,
        volume=120_000.0,
        bids=(LiveLevel(price=10380.0, size=500.0),),
        asks=(LiveLevel(price=10400.0, size=400.0),),
        currency="GBP",
        price_scale=2,
    )
    closed_nvda = LiveSnapshot(
        source="cboe_bzx",
        listing=LiveListing(mic="XNAS", local_symbol="NVDA"),
        symbol_raw="NVDA",
        captured_ns=_at(20, 22, 0) * SECOND,
        last=None,
        prev_close=177.82,
        volume=0.0,
        bids=(),
        asks=(),
        currency="USD",
        price_scale=0,
    )
    market, _ = _market(monkeypatch, _at(20, 14, 5), {})
    market.live_feed = FakeLiveFeed({"VOD@XLON": vod_snapshot, "NVDA": closed_nvda})

    vod = await stocks.stock_depth(market, "VOD@XLON")
    assert vod["source"] == "cboe_europe"
    assert vod["sourceLabel"] == "Cboe Europe"
    assert vod["currency"] == "GBP"
    assert vod["bids"] == [[103.8, 500.0]]
    assert vod["asks"] == [[104.0, 400.0]]
    assert vod["last"] == 103.9
    assert vod["closed"] is False

    nvda = await stocks.stock_depth(market, "NVDA")
    assert nvda["source"] == "cboe_bzx"
    assert nvda["bids"] == []
    assert nvda["asks"] == []
    assert nvda["last"] is None
    assert nvda["lastKnown"] == 177.82
    assert nvda["closed"] is True


@pytest.mark.asyncio
async def test_stock_orderflow_uses_tick_rule_minute_prints_and_hk_code_normalization(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    listing = stocks._listing("700@XHKG")
    assert listing is not None
    assert listing.yahoo_symbol == "0700.HK"

    payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1m",
        [_at(20, 14, 30), _at(20, 14, 31), _at(20, 14, 32), _at(20, 14, 33)],
        [150.0, 150.5, 150.5, 150.25],
        end=_at(20, 21, 0),
        zone="America/New_York",
    )
    market, _ = _market(monkeypatch, _at(20, 14, 40), {"NVDA": payload})
    flow = await stocks.stock_orderflow(market, "NVDA")
    assert flow["derived"] is True
    assert flow["basis"] == "minute_bar_print"
    assert flow["currency"] == "USD"
    assert [trade["side"] for trade in flow["trades"]] == ["unknown", "buy", "buy", "sell"]


@pytest.mark.asyncio
async def test_rolled_over_next_day_session_reconciles_prior_close_across_intervals(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fri_open = _at(27, 14, 30)
    fri_close = _at(27, 18, 0)
    mon_open = int(datetime(2026, 11, 30, 14, 30, tzinfo=UTC).timestamp())
    mon_close = int(datetime(2026, 11, 30, 21, 0, tzinfo=UTC).timestamp())
    mon_morning = int(datetime(2026, 11, 30, 6, 55, tzinfo=UTC).timestamp())

    hourly_payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1h",
        [_at(27, 16, 30), fri_close],
        [149.35, 149.60],
        end=mon_close,
        zone="America/New_York",
    )
    hourly_meta = hourly_payload["chart"]["result"][0]["meta"]
    hourly_meta["currentTradingPeriod"]["regular"] = {"start": mon_open, "end": mon_close}
    hourly_meta.update(regularMarketTime=fri_close, regularMarketPrice=150.49)

    minute_payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1m",
        [_at(27, 17, 59), fri_close],
        [150.62, 150.49000549316406],
        end=mon_close,
        zone="America/New_York",
    )
    minute_meta = minute_payload["chart"]["result"][0]["meta"]
    minute_meta["currentTradingPeriod"]["regular"] = {"start": mon_open, "end": mon_close}
    minute_meta.update(regularMarketTime=fri_close, regularMarketPrice=150.49)

    daily_payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1d",
        [_at(25, 14, 30), fri_open],
        [149.30, 150.49000549316406],
        end=mon_close,
        zone="America/New_York",
    )
    daily_meta = daily_payload["chart"]["result"][0]["meta"]
    daily_meta["currentTradingPeriod"]["regular"] = {"start": mon_open, "end": mon_close}
    daily_meta.update(regularMarketTime=fri_close, regularMarketPrice=150.49)

    class IntervalChartProvider(ChartProvider):
        async def fetch_chart(self, symbol: str, **kwargs: Any) -> tuple[int, Any]:
            self.calls.append((symbol, kwargs))
            return 200, self.payloads[kwargs["interval"]]

    client = IntervalChartProvider(
        {"1h": hourly_payload, "1m": minute_payload, "1d": daily_payload}
    )
    market: Any = SimpleNamespace(cache=ResponseCache(), stock_chart=client)
    monkeypatch.setattr(stocks, "now_ns", lambda: mon_morning * SECOND)
    monkeypatch.setattr(stocks, "YahooChartClient", lambda: client)

    for iv in ("1h", "1m", "1d"):
        page = await stocks.stock_bars(
            market, "NVDA", iv, 10, None, include_open=True, extended=False
        )
        assert "openBar" not in page
        assert page["bars"][-1]["close"] == 150.49

    # Active in-session bars must never be overwritten before the regular session closes.
    active_payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1h",
        [_at(27, 16, 30), fri_close],
        [149.35, 149.60],
        end=_at(27, 21, 0),
        zone="America/New_York",
    )
    active_meta = active_payload["chart"]["result"][0]["meta"]
    active_meta["currentTradingPeriod"]["regular"] = {"start": fri_open, "end": _at(27, 21, 0)}
    active_meta.update(regularMarketTime=_at(27, 19, 10), regularMarketPrice=151.25)
    active_market, _ = _market(monkeypatch, _at(27, 19, 15), {"NVDA": active_payload})
    active_hourly = await stocks.stock_bars(
        active_market, "NVDA", "1h", 10, None, include_open=True, extended=False
    )
    assert active_hourly["bars"][-1]["close"] == pytest.approx(149.60)


@pytest.mark.asyncio
async def test_daily_extended_matches_intraday_premarket_and_postmarket(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fri_open = _at(27, 14, 30)
    fri_close = _at(27, 18, 0)
    fri_post_end = _at(27, 22, 0)
    mon_pre_start = int(datetime(2026, 11, 30, 9, 0, tzinfo=UTC).timestamp())
    mon_open = int(datetime(2026, 11, 30, 14, 30, tzinfo=UTC).timestamp())
    mon_close = int(datetime(2026, 11, 30, 21, 0, tzinfo=UTC).timestamp())
    mon_post_end = int(datetime(2026, 12, 1, 1, 0, tzinfo=UTC).timestamp())

    daily_payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1d",
        [_at(25, 14, 30), fri_open],
        [149.30, 150.49],
        end=mon_close,
        zone="America/New_York",
    )
    daily_meta = daily_payload["chart"]["result"][0]["meta"]
    daily_meta["currentTradingPeriod"]["regular"] = {"start": mon_open, "end": mon_close}
    daily_meta.update(regularMarketTime=fri_close, regularMarketPrice=150.49)

    # Case 1: Live Monday pre-market on 1m extended -> 1d extended gets Monday openBar at 147.32
    pre_observed = int(datetime(2026, 11, 30, 12, 31, tzinfo=UTC).timestamp())
    pre_1m = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1m",
        [_at(27, 17, 59), mon_pre_start, pre_observed - 60],
        [150.49, 148.0, 147.32],
        end=mon_close,
        zone="America/New_York",
    )
    pre_meta = pre_1m["chart"]["result"][0]["meta"]
    pre_meta["currentTradingPeriod"] = {
        "pre": {"start": mon_pre_start, "end": mon_open},
        "regular": {"start": mon_open, "end": mon_close},
        "post": {"start": mon_close, "end": mon_post_end},
    }
    pre_meta["tradingPeriods"] = {
        "pre": [
            [{"start": _at(27, 9, 0), "end": fri_open}],
            [{"start": mon_pre_start, "end": mon_open}],
        ],
        "regular": [
            [{"start": fri_open, "end": fri_close}],
            [{"start": mon_open, "end": mon_close}],
        ],
        "post": [
            [{"start": fri_close, "end": fri_post_end}],
            [{"start": mon_close, "end": mon_post_end}],
        ],
    }
    pre_meta.update(regularMarketTime=fri_close, regularMarketPrice=150.49)

    class ExtProvider(ChartProvider):
        async def fetch_chart(self, symbol: str, **kwargs: Any) -> tuple[int, Any]:
            self.calls.append((symbol, kwargs))
            return 200, self.payloads[kwargs["interval"]]

    pre_client = ExtProvider({"1d": daily_payload, "1m": pre_1m})
    pre_market: Any = SimpleNamespace(cache=ResponseCache(), stock_chart=pre_client, session=None)
    monkeypatch.setattr(stocks, "now_ns", lambda: pre_observed * SECOND)
    monkeypatch.setattr(stocks, "YahooChartClient", lambda: pre_client)

    daily_reg = await stocks.stock_bars(
        pre_market, "NVDA", "1d", 10, None, include_open=True, extended=False
    )
    assert "openBar" not in daily_reg
    assert daily_reg["bars"][-1]["close"] == 150.49

    daily_ext = await stocks.stock_bars(
        pre_market, "NVDA", "1d", 10, None, include_open=True, extended=True
    )
    assert daily_ext["openBar"]["session"] == "pre"
    assert daily_ext["openBar"]["close"] == 147.32
    assert daily_ext["bars"][-1]["close"] == 150.49

    # Case 2: Same-day Friday post-market -> updates Friday daily close to 149.80
    post_observed = _at(27, 21, 5)
    post_1m = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1m",
        [_at(27, 17, 59), _at(27, 20, 58), _at(27, 20, 59)],
        [150.49, 149.75, 149.80],
        end=mon_close,
        zone="America/New_York",
    )
    post_meta = post_1m["chart"]["result"][0]["meta"]
    post_meta["currentTradingPeriod"] = {
        "pre": {"start": _at(27, 9, 0), "end": fri_open},
        "regular": {"start": fri_open, "end": fri_close},
        "post": {"start": fri_close, "end": fri_post_end},
    }
    post_meta["tradingPeriods"] = {
        "pre": [[{"start": _at(27, 9, 0), "end": fri_open}]],
        "regular": [[{"start": fri_open, "end": fri_close}]],
        "post": [[{"start": fri_close, "end": fri_post_end}]],
    }
    post_meta.update(regularMarketTime=fri_close, regularMarketPrice=150.49)

    post_client = ExtProvider({"1d": daily_payload, "1m": post_1m})
    post_market: Any = SimpleNamespace(cache=ResponseCache(), stock_chart=post_client, session=None)
    monkeypatch.setattr(stocks, "now_ns", lambda: post_observed * SECOND)
    monkeypatch.setattr(stocks, "YahooChartClient", lambda: post_client)

    daily_post_ext = await stocks.stock_bars(
        post_market, "NVDA", "1d", 10, None, include_open=True, extended=True
    )
    assert "openBar" not in daily_post_ext
    assert daily_post_ext["bars"][-1]["session"] == "post"
    assert daily_post_ext["bars"][-1]["close"] == 149.80


@pytest.mark.asyncio
async def test_warmup_extended_daily_quote_depth_fallback_options_nan_and_search_timeout(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. Extended daily still populates sma50/ema20 from preserved warmup bars
    days = [_at(1, 14, 30) + i * 86400 for i in range(60)]
    prices = [100.0 + i for i in range(60)]
    daily_payload = _chart(
        "NVDA", "NMS", "USD", "1d", days, prices, end=days[-1] + 23400, zone="America/New_York"
    )
    one_min_payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1m",
        [days[-1] + 23340],
        [160.0],
        end=days[-1] + 23400,
        zone="America/New_York",
    )

    class BothProvider(ChartProvider):
        async def fetch_chart(self, symbol: str, **kwargs: Any) -> tuple[int, Any]:
            self.calls.append((symbol, kwargs))
            return 200, self.payloads[kwargs["interval"]]

    both = BothProvider({"1d": daily_payload, "1m": one_min_payload})
    m_ext: Any = SimpleNamespace(cache=ResponseCache(), stock_chart=both, session=None)
    monkeypatch.setattr(stocks, "now_ns", lambda: (days[-1] + 30000) * SECOND)
    monkeypatch.setattr(stocks, "YahooChartClient", lambda: both)
    res_ext = await stocks.stock_bars(
        m_ext, "NVDA", "1d", 10, None, include_open=True, extended=True
    )
    assert res_ext["bars"][-1]["sma50"] is not None
    assert res_ext["bars"][0]["ema20"] is not None

    # 2. stock_depth fallback derives prevClose from change (not equal to last)
    from crocodile.equity.universal.live.model import LiveListing

    q_payload = _chart("THYAO.IS", "IST", "TRY", "1d", [days[-2], days[-1]], [300.0, 315.0])
    q_payload["chart"]["result"][0]["meta"].update(
        regularMarketPrice=315.0,
        regularMarketTime=days[-1],
        regularMarketChangePercent=5.0,
    )
    m_depth, _ = _market(monkeypatch, days[-1] + 1000, {"THYAO.IS": q_payload})

    class EmptyLiveFeed:
        async def identify(self, listing: LiveListing) -> LiveListing:
            return listing

        async def poll(self, listing: LiveListing) -> Any:
            return None

    m_depth.live_feed = EmptyLiveFeed()
    depth_fb = await stocks.stock_depth(m_depth, "THYAO@XIST")
    assert depth_fb["last"] == pytest.approx(315.0)
    assert depth_fb["prevClose"] == pytest.approx(300.0)
    assert depth_fb["prevClose"] != depth_fb["last"]

    # 3. stock_orderflow falls back to daily range_profile if 1m is unavailable
    of_payload = _chart(
        "EURUSD=X",
        "CCY",
        "USD",
        "1d",
        [days[-2], days[-1]],
        [1.08, 1.09],
        kind="CURRENCY",
        end=days[-1] + 23400,
        zone="UTC",
    )
    of_payload["chart"]["result"][0]["indicators"]["quote"][0].update(
        high=[1.09, 1.10], low=[1.07, 1.08], volume=[100, 200]
    )

    class DailyOnlyProvider(ChartProvider):
        async def fetch_chart(self, symbol: str, **kwargs: Any) -> tuple[int, Any]:
            if kwargs.get("interval") == "1m":
                raise TransientProviderError("1m unavailable")
            return 200, of_payload

    d_client = DailyOnlyProvider({})
    m_of: Any = SimpleNamespace(cache=ResponseCache(), stock_chart=d_client)
    monkeypatch.setattr(stocks, "now_ns", lambda: (days[-1] + 30000) * SECOND)
    monkeypatch.setattr(stocks, "YahooChartClient", lambda: d_client)
    of_res = await stocks.stock_orderflow(m_of, "EURUSD=X")
    assert len(of_res["rangeProfile"]) > 0

    # 4. asset_board("stocks") filters None rows cleanly on upstream error
    class PartialBoardProvider(ChartProvider):
        async def fetch_chart(self, symbol: str, **kwargs: Any) -> tuple[int, Any]:
            if symbol == "NVDA":
                return 200, daily_payload
            raise TransientProviderError("missing")

    p_client = PartialBoardProvider({})
    m_board: Any = SimpleNamespace(cache=ResponseCache(), stock_chart=p_client)
    monkeypatch.setattr(stocks, "YahooChartClient", lambda: p_client)
    eq_board = await stocks.asset_board(m_board, "stock")
    assert any(r["chartSymbol"] == "NVDA" for r in eq_board["rows"])

    # 5. stock_symbols outer wait_for TimeoutError raises 504 and never poisons cache
    import asyncio
    from unittest.mock import AsyncMock

    m_timeout: Any = SimpleNamespace(cache=ResponseCache(), stock_chart=PartialBoardProvider({}))
    with monkeypatch.context() as mp:
        mp.setattr(asyncio, "wait_for", AsyncMock(side_effect=TimeoutError))
        with pytest.raises(ApiError) as err504:
            await stocks.stock_symbols(m_timeout, "NVDAX")
    assert err504.value.status == 504
    assert ("stock-symbols", "NVDAX") not in m_timeout.cache._values

    # 6. _merge_extended_daily merges into an existing openBar (regular + post)
    nvda_listing = stocks._selection("NVDA")[1]
    assert nvda_listing is not None
    merged = stocks._merge_extended_daily(
        {
            "bars": [{"time": days[-2], "open": 100.0, "high": 102.0, "low": 99.0, "close": 101.0}],
            "openBar": {
                "time": days[-1],
                "open": 101.0,
                "high": 103.0,
                "low": 100.0,
                "close": 102.0,
                "volume": 50.0,
            },
        },
        {
            "bars": [
                {
                    "time": days[-1] + 23500,
                    "session": "post",
                    "open": 102.0,
                    "high": 105.0,
                    "low": 101.0,
                    "close": 104.5,
                    "volume": 75.0,
                    "sampledAt": days[-1] + 23560,
                }
            ]
        },
        nvda_listing,
        10,
    )
    assert merged["openBar"]["session"] == "post"
    assert merged["openBar"]["high"] == 105.0
    assert merged["openBar"]["close"] == 104.5
    assert merged["openBar"]["volume"] == 75.0

    # 7. Additional edge branches: invalid board, invalid interval, weekly bars, etf board
    with pytest.raises(ApiError) as bad_board:
        await stocks.asset_board(m_board, "bad_asset")
    assert bad_board.value.code == "invalid_asset"

    with pytest.raises(ApiError) as bad_iv:
        await stocks.stock_bars(m_board, "NVDA", "4h", 5, None)
    assert bad_iv.value.code == "invalid_interval"

    weekly_payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1wk",
        [int(datetime(2026, 11, 2, 14, 30, tzinfo=UTC).timestamp())],
        [140.0],
        end=int(datetime(2026, 11, 6, 21, 0, tzinfo=UTC).timestamp()),
        zone="America/New_York",
    )
    w_market, _ = _market(monkeypatch, _at(15, 20, 0), {"NVDA": weekly_payload})
    wk = await stocks.stock_bars(w_market, "NVDA", "1w", 5, None)
    assert wk["interval"] == "1w"
    assert [bar["time"] for bar in wk["bars"]] == [
        int(datetime(2026, 11, 2, 0, 0, tzinfo=UTC).timestamp())
    ]

    spy_client = ChartProvider(
        {
            "QQQ": _chart(
                "QQQ",
                "NMS",
                "USD",
                "1d",
                days[-2:],
                [500.0, 505.0],
                kind="ETF",
                end=days[-1] + 23400,
                zone="America/New_York",
            ),
            "^GSPC": _chart(
                "^GSPC",
                "SNP",
                "USD",
                "1d",
                days[-2:],
                [5900.0, 5950.0],
                kind="INDEX",
                end=days[-1] + 23400,
                zone="America/New_York",
            ),
        }
    )
    m_etf: Any = SimpleNamespace(cache=ResponseCache(), stock_chart=spy_client)
    monkeypatch.setattr(stocks, "now_ns", lambda: (days[-1] + 90_000) * SECOND)
    monkeypatch.setattr(stocks, "YahooChartClient", lambda: spy_client)
    etf_board = await stocks.asset_board(m_etf, "etf")
    assert etf_board["rows"][0]["kind"] == "etf"
    idx_board = await stocks.asset_board(m_etf, "index")
    assert len(idx_board["rows"]) >= 1

    # 4. _options_board skips non-finite mark_price/strike/bid/ask
    bad_rec = SimpleNamespace(
        symbol="BTC-21NOV26-70000-C",
        strike=float("nan"),
        expiry=_at(21, 0) * SECOND,
        source_ts=_at(20, 14) * SECOND,
        mark_price=0.02,
        bid_px=0.01,
        ask_px=0.03,
        opt_type=SimpleNamespace(value="call"),
    )

    class BadChainProvider:
        async def deribit(self, base: str) -> Any:
            return SimpleNamespace(
                captured_ns=_at(20, 14) * SECOND,
                underlying_price=69_999,
                underlying=base,
                source="deribit",
                delay_s=0,
                premium_unit="BTC",
                contracts=(SimpleNamespace(record=bad_rec),),
            )

        async def close(self) -> None:
            pass

    monkeypatch.setattr(stocks, "PublishedChains", BadChainProvider)
    opt_board = await stocks.asset_board(
        cast(Any, SimpleNamespace(cache=ResponseCache())), "options"
    )
    assert opt_board["rows"] == []


@pytest.mark.asyncio
async def test_extended_daily_preserves_split_adjusted_feed_across_pages_and_full_history(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 700 closed daily sessions + live post-market update on the latest session
    base = datetime(2024, 1, 2, 14, 30, tzinfo=UTC)
    days = [int((base + timedelta(days=i)).timestamp()) for i in range(700)]
    prices = [50.0 + i * 0.1 for i in range(700)]
    last_close_ts = days[-1] + 3 * 3600 + 1800
    daily_payload = _chart(
        "NVDA", "NMS", "USD", "1d", days, prices, end=last_close_ts, zone="America/New_York"
    )
    daily_payload["chart"]["result"][0]["meta"]["firstTradeDate"] = days[0]
    one_min_payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1m",
        [last_close_ts + 60],
        [125.0],
        end=last_close_ts,
        zone="America/New_York",
    )
    one_min_meta = one_min_payload["chart"]["result"][0]["meta"]
    one_min_meta["currentTradingPeriod"] = {
        "pre": {"start": days[-1] - 19800, "end": days[-1]},
        "regular": {"start": days[-1], "end": last_close_ts},
        "post": {"start": last_close_ts, "end": last_close_ts + 14400},
    }
    one_min_meta["tradingPeriods"] = {
        phase: [[period]] for phase, period in one_min_meta["currentTradingPeriod"].items()
    }

    class BothProvider(ChartProvider):
        async def fetch_chart(self, symbol: str, **kwargs: Any) -> tuple[int, Any]:
            self.calls.append((symbol, kwargs))
            return 200, self.payloads[kwargs["interval"]]

    client = BothProvider({"1d": daily_payload, "1m": one_min_payload})
    market: Any = SimpleNamespace(cache=ResponseCache(), stock_chart=client, session=None)
    monkeypatch.setattr(stocks, "now_ns", lambda: (last_close_ts + 120) * SECOND)
    monkeypatch.setattr(stocks, "YahooChartClient", lambda: client)

    page1 = await stocks.stock_bars(
        market, "NVDA", "1d", 100, None, include_open=True, extended=True
    )
    page2 = await stocks.stock_bars(
        market, "NVDA", "1d", 100, page1["bars"][0]["time"], include_open=False, extended=True
    )
    assert page1["feed"] == page2["feed"]
    assert page1["feed"]["adjustment"] == "split_adjusted"
    assert page1["bars"][-1]["feed"]["session"] == "extended"

    full_page = await stocks.stock_bars(
        market, "NVDA", "1d", 100, None, include_open=True, extended=True, full=True
    )
    assert len(full_page["bars"]) == 700
    assert full_page["complete"] is True
    assert full_page["feed"] == page1["feed"]
    assert client.calls[-1][1]["period1"] == stocks.FULL_HISTORY_START - stocks.DAY_SECONDS


@pytest.mark.asyncio
async def test_stock_full_history_pre1970_intraday_limits_and_gap_widening(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. Pre-1970 full history (e.g., 1927-12-30) widens automatically and succeeds on Windows
    pre_1970_ts = int((datetime(1927, 12, 30, 14, 30, tzinfo=UTC)).timestamp())
    recent_ts = _at(20, 14, 30)
    gspc_payload = _chart(
        "^GSPC",
        "SNP",
        "USD",
        "1d",
        [pre_1970_ts, recent_ts],
        [17.66, 6000.0],
        kind="INDEX",
        end=_at(20, 21),
        zone="America/New_York",
    )
    gspc_payload["chart"]["result"][0]["meta"]["firstTradeDate"] = pre_1970_ts
    # Simulate an even earlier firstTradeDate (< FULL_HISTORY_START) triggering one widen re-fetch
    earlier_birth = stocks.FULL_HISTORY_START - 10 * stocks.DAY_SECONDS
    gspc_payload["chart"]["result"][0]["meta"]["firstTradeDate"] = earlier_birth
    m_pre, c_pre = _market(monkeypatch, _at(21, 10), {"^GSPC": gspc_payload})
    full_idx = await stocks.stock_bars(m_pre, "yahoo_chart:^GSPC", "1d", 100, None, full=True)
    assert len(c_pre.calls) == 2
    assert c_pre.calls[1][1]["period1"] == earlier_birth - 2 * stocks.DAY_SECONDS
    assert full_idx["bars"][0]["time"] < 0
    assert full_idx["complete"] is True

    # 2. Multi-year gap during paging widens to fetch older bars before stopping
    old_ts = int(datetime(2015, 1, 5, 14, 30, tzinfo=UTC).timestamp())

    class GapProvider(ChartProvider):
        async def fetch_chart(self, symbol: str, **kwargs: Any) -> tuple[int, Any]:
            self.calls.append((symbol, kwargs))
            p1 = kwargs["period1"]
            if p1 > old_ts:
                empty = _chart("NVDA", "NMS", "USD", "1d", [], [], zone="America/New_York")
                empty["chart"]["result"][0]["meta"]["firstTradeDate"] = old_ts
                return 200, empty
            filled = _chart("NVDA", "NMS", "USD", "1d", [old_ts], [20.0], zone="America/New_York")
            filled["chart"]["result"][0]["meta"]["firstTradeDate"] = old_ts
            return 200, filled

    gap_client = GapProvider({})
    m_gap: Any = SimpleNamespace(cache=ResponseCache(), stock_chart=gap_client)
    monkeypatch.setattr(stocks, "now_ns", lambda: _at(21, 10) * SECOND)
    monkeypatch.setattr(stocks, "YahooChartClient", lambda: gap_client)
    widened_page = await stocks.stock_bars(m_gap, "NVDA", "1d", 10, _at(20, 0))
    assert len(gap_client.calls) == 2
    assert [bar["time"] for bar in widened_page["bars"]] == [
        int(datetime(2015, 1, 5, 0, 0, tzinfo=UTC).timestamp())
    ]
    assert widened_page["complete"] is True

    # 3. 1h full history sets historyLimitDays=730 & complete=True; 1m sets historyLimitDays=30
    hourly = _chart("NVDA", "NMS", "USD", "1h", [_at(19, 14, 30)], [150.0], zone="America/New_York")
    m_1h, _ = _market(monkeypatch, _at(20, 14, 30), {"NVDA": hourly})
    res_1h = await stocks.stock_bars(m_1h, "NVDA", "1h", 10, None, full=True)
    assert res_1h["historyLimitDays"] == 730
    assert res_1h["complete"] is True

    minute = _chart("NVDA", "NMS", "USD", "1m", [_at(19, 14, 30)], [150.0], zone="America/New_York")
    m_1m, _ = _market(monkeypatch, _at(20, 14, 30), {"NVDA": minute})
    res_1m = await stocks.stock_bars(m_1m, "NVDA", "1m", 10, None, full=True)
    assert res_1m["historyLimitDays"] == 30
    assert res_1m["complete"] is True


@pytest.mark.asyncio
async def test_stock_weekly_open_bar_and_bond_support(monkeypatch: pytest.MonkeyPatch) -> None:
    # Wednesday 2026-11-18 during session: prior week closed, current week in openBar
    prev_week = int(datetime(2026, 11, 9, 14, 30, tzinfo=UTC).timestamp())
    wed_open = int(datetime(2026, 11, 18, 14, 30, tzinfo=UTC).timestamp())
    wed_end = int(datetime(2026, 11, 18, 21, 0, tzinfo=UTC).timestamp())
    wed_tick = int(datetime(2026, 11, 18, 16, 0, tzinfo=UTC).timestamp())
    payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1wk",
        [prev_week, int(datetime(2026, 11, 16, 14, 30, tzinfo=UTC).timestamp()), wed_tick],
        [140.0, 145.0, 145.0],
        end=wed_end,
        zone="America/New_York",
    )
    meta = payload["chart"]["result"][0]["meta"]
    meta["currentTradingPeriod"]["regular"] = {"start": wed_open, "end": wed_end}
    meta.update(regularMarketTime=wed_tick, regularMarketPrice=145.0)
    payload["chart"]["result"][0]["indicators"]["quote"][0]["volume"] = [100, 50, 0]

    market, _ = _market(monkeypatch, wed_tick + 60, {"NVDA": payload})
    wk = await stocks.stock_bars(market, "NVDA", "1w", 10, None, include_open=True, full=True)
    assert [bar["time"] for bar in wk["bars"]] == [
        int(datetime(2026, 11, 9, 0, 0, tzinfo=UTC).timestamp())
    ]
    assert wk["openBar"]["time"] == int(datetime(2026, 11, 16, 0, 0, tzinfo=UTC).timestamp())
    assert wk["openBar"]["volume"] == 50

    # Bonds support 1w as well as 1d
    bond_payload = _chart(
        "^TNX",
        "CGI",
        "USD",
        "1wk",
        [prev_week],
        [4.2],
        kind="INDEX",
        end=wed_end,
        zone="America/Chicago",
    )
    m_bond, _ = _market(monkeypatch, wed_tick + 60, {"^TNX": bond_payload})
    bond_wk = await stocks.stock_bars(m_bond, "yahoo_chart:^TNX", "1w", 10, None, full=True)
    assert bond_wk["supportedIntervals"] == ["1d", "1w"]
    assert bond_wk["bars"][0]["close"] == pytest.approx(4.2)


@pytest.mark.asyncio
async def test_session_schedule_us_extended_early_close_breaks_and_fallbacks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. NVDA (XNAS) on 2026-12-24 early close (09:30..13:00 EST -> 14:30..18:00 UTC)
    # skipping Christmas Dec 25 -> Dec 28
    observed_xmas_eve = int(datetime(2026, 12, 24, 15, 0, tzinfo=UTC).timestamp())
    nvda_payload = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1d",
        [observed_xmas_eve],
        [150.0],
        end=int(datetime(2026, 12, 24, 18, 0, tzinfo=UTC).timestamp()),
        zone="America/New_York",
    )
    meta = nvda_payload["chart"]["result"][0]["meta"]
    meta["currentTradingPeriod"] = {
        "pre": {
            "start": int(datetime(2026, 12, 24, 9, 0, tzinfo=UTC).timestamp()),
            "end": int(datetime(2026, 12, 24, 14, 30, tzinfo=UTC).timestamp()),
        },
        "regular": {
            "start": int(datetime(2026, 12, 24, 14, 30, tzinfo=UTC).timestamp()),
            "end": int(datetime(2026, 12, 24, 18, 0, tzinfo=UTC).timestamp()),
        },
        "post": {
            "start": int(datetime(2026, 12, 24, 18, 0, tzinfo=UTC).timestamp()),
            "end": int(datetime(2026, 12, 24, 22, 0, tzinfo=UTC).timestamp()),
        },
    }
    meta.update(regularMarketPrice=150.0, regularMarketTime=observed_xmas_eve)
    m_nvda, _ = _market(monkeypatch, observed_xmas_eve, {"NVDA": nvda_payload})
    nvda_quote = await stocks.stock_quote(m_nvda, "NVDA")
    sched = nvda_quote["sessionSchedule"]
    assert sched["timeZone"] == "America/New_York"
    assert sched["hasExtended"] is True
    assert sched["windows"][:5] == [
        {
            "session": "pre",
            "start": int(datetime(2026, 12, 24, 9, 0, tzinfo=UTC).timestamp()),
            "end": int(datetime(2026, 12, 24, 14, 30, tzinfo=UTC).timestamp()),
        },
        {
            "session": "regular",
            "start": int(datetime(2026, 12, 24, 14, 30, tzinfo=UTC).timestamp()),
            "end": int(datetime(2026, 12, 24, 18, 0, tzinfo=UTC).timestamp()),
        },
        {
            "session": "post",
            "start": int(datetime(2026, 12, 24, 18, 0, tzinfo=UTC).timestamp()),
            "end": int(datetime(2026, 12, 24, 22, 0, tzinfo=UTC).timestamp()),
        },
        {
            "session": "overnight",
            "start": int(datetime(2026, 12, 28, 1, 0, tzinfo=UTC).timestamp()),
            "end": int(datetime(2026, 12, 28, 9, 0, tzinfo=UTC).timestamp()),
        },
        {
            "session": "pre",
            "start": int(datetime(2026, 12, 28, 9, 0, tzinfo=UTC).timestamp()),
            "end": int(datetime(2026, 12, 28, 14, 30, tzinfo=UTC).timestamp()),
        },
    ]

    # stock_bars includes sessionSchedule on initial load (before is None), omits on paging
    nvda_head = await stocks.stock_bars(m_nvda, "NVDA", "1d", 10, None)
    assert nvda_head["sessionSchedule"]["venue"] == "XNAS"
    nvda_page = await stocks.stock_bars(m_nvda, "NVDA", "1d", 10, observed_xmas_eve)
    assert "sessionSchedule" not in nvda_page

    # 2. SPY resolves ARCX venue via PCX while using operating MIC XNYS for calendar_for()
    spy_payload = _chart(
        "SPY",
        "PCX",
        "USD",
        "1d",
        [observed_xmas_eve],
        [500.0],
        kind="ETF",
        end=int(datetime(2026, 12, 24, 18, 0, tzinfo=UTC).timestamp()),
        zone="America/New_York",
    )
    spy_meta = spy_payload["chart"]["result"][0]["meta"]
    spy_meta.update(regularMarketPrice=500.0, regularMarketTime=observed_xmas_eve)
    m_spy, _ = _market(monkeypatch, observed_xmas_eve, {"SPY": spy_payload})
    spy_quote = await stocks.stock_quote(m_spy, "SPY")
    assert spy_quote["sessionSchedule"]["hasExtended"] is True
    assert spy_quote["sessionSchedule"]["timeZone"] == "America/New_York"

    # 3. Tokyo 7203@XJPX includes midday break window
    tokyo_obs = int(datetime(2026, 12, 4, 2, 0, tzinfo=UTC).timestamp())
    tokyo_payload = _chart("7203.T", "JPX", "JPY", "1d", [tokyo_obs], [2800.0], zone="Asia/Tokyo")
    tokyo_payload["chart"]["result"][0]["meta"].update(
        regularMarketPrice=2800.0, regularMarketTime=tokyo_obs
    )
    m_tokyo, _ = _market(monkeypatch, tokyo_obs, {"7203.T": tokyo_payload})
    tokyo_quote = await stocks.stock_quote(m_tokyo, "7203@XJPX")
    assert tokyo_quote["sessionSchedule"]["hasExtended"] is False
    assert tokyo_quote["sessionSchedule"]["windows"][:3] == [
        {
            "session": "regular",
            "start": int(datetime(2026, 12, 4, 0, 0, tzinfo=UTC).timestamp()),
            "end": int(datetime(2026, 12, 4, 2, 30, tzinfo=UTC).timestamp()),
        },
        {
            "session": "break",
            "start": int(datetime(2026, 12, 4, 2, 30, tzinfo=UTC).timestamp()),
            "end": int(datetime(2026, 12, 4, 3, 30, tzinfo=UTC).timestamp()),
        },
        {
            "session": "regular",
            "start": int(datetime(2026, 12, 4, 3, 30, tzinfo=UTC).timestamp()),
            "end": int(datetime(2026, 12, 4, 6, 30, tzinfo=UTC).timestamp()),
        },
    ]

    # 4. US Index ^GSPC resolves XNYS regular-only sessions without extended hours
    gspc_payload = _chart(
        "^GSPC",
        "SNP",
        "USD",
        "1d",
        [observed_xmas_eve],
        [6000.0],
        kind="INDEX",
        zone="America/New_York",
    )
    gspc_payload["chart"]["result"][0]["meta"].update(
        regularMarketPrice=6000.0, regularMarketTime=observed_xmas_eve
    )
    m_gspc, _ = _market(monkeypatch, observed_xmas_eve, {"^GSPC": gspc_payload})
    gspc_quote = await stocks.stock_quote(m_gspc, "yahoo_chart:^GSPC")
    assert gspc_quote["sessionSchedule"]["hasExtended"] is False
    assert gspc_quote["sessionSchedule"]["windows"][0] == {
        "session": "regular",
        "start": int(datetime(2026, 12, 24, 14, 30, tzinfo=UTC).timestamp()),
        "end": int(datetime(2026, 12, 24, 18, 0, tzinfo=UTC).timestamp()),
    }

    # 5. EURUSD=X falls back to Yahoo regular period when active, omits when missing/expired
    fx_obs = int(datetime(2026, 12, 4, 12, 0, tzinfo=UTC).timestamp())
    fx_payload = _chart(
        "EURUSD=X",
        "CCY",
        "USD",
        "1d",
        [fx_obs],
        [1.08],
        kind="CURRENCY",
        zone="Europe/London",
    )
    fx_payload["chart"]["result"][0]["meta"]["currentTradingPeriod"] = {
        "regular": {"start": fx_obs - 3600, "end": fx_obs + 7200}
    }
    fx_payload["chart"]["result"][0]["meta"].update(
        regularMarketPrice=1.08, regularMarketTime=fx_obs
    )
    m_fx, _ = _market(monkeypatch, fx_obs, {"EURUSD=X": fx_payload})
    fx_quote = await stocks.stock_quote(m_fx, "yahoo_chart:EURUSD=X")
    assert fx_quote["sessionSchedule"] == {
        "timeZone": "Europe/London",
        "venue": "CCY",
        "hasExtended": False,
        "windows": [{"session": "regular", "start": fx_obs - 3600, "end": fx_obs + 7200}],
    }

    expired_fx = _chart(
        "EURUSD=X", "CCY", "USD", "1d", [fx_obs], [1.08], kind="CURRENCY", zone="Europe/London"
    )
    expired_fx["chart"]["result"][0]["meta"].update(
        regularMarketPrice=1.08, regularMarketTime=fx_obs
    )
    m_fx_none, _ = _market(monkeypatch, fx_obs, {"EURUSD=X": expired_fx})
    fx_none_quote = await stocks.stock_quote(m_fx_none, "yahoo_chart:EURUSD=X")
    assert "sessionSchedule" not in fx_none_quote


@pytest.mark.asyncio
async def test_stock_full_orderflow_multi_interval_parallel_1m_and_volume_board(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 1. stock_orderflow with interval="1d", full=True keeps multi-year deltaBars without 6h split
    multi_days = [_at(1, 14, 30) + i * 86400 for i in range(10)]
    multi_prices = [100.0, 102.0, 101.0, 104.0, 106.0, 105.0, 107.0, 109.0, 108.0, 111.0]
    nvda_1d = _chart(
        "NVDA",
        "NMS",
        "USD",
        "1d",
        multi_days,
        multi_prices,
        end=multi_days[-1] + 23400,
        zone="America/New_York",
    )
    nvda_1d["chart"]["result"][0]["indicators"]["quote"][0]["volume"] = [1000] * 10
    m_flow, _ = _market(monkeypatch, multi_days[-1] + 24000, {"NVDA": nvda_1d})

    flow_1d = await stocks.stock_orderflow(m_flow, "NVDA", interval="1d", full=True)
    assert flow_1d["interval"] == "1d"
    assert flow_1d["full"] is True
    assert flow_1d["barSeconds"] == 86400
    assert len(flow_1d["deltaBars"]) == 10
    assert flow_1d["firstAt"] == flow_1d["deltaBars"][0]["time"]
    assert flow_1d["lastAt"] == flow_1d["deltaBars"][-1]["time"]
    assert flow_1d["deltaBars"][-1]["cumulativeDelta"] != 0
    assert len(flow_1d["trades"]) == 10

    # Invalid interval rejected cleanly
    with pytest.raises(ApiError) as bad_flow_iv:
        await stocks.stock_orderflow(m_flow, "NVDA", interval="4h")
    assert bad_flow_iv.value.code == "invalid_interval"

    # 2. stock_orderflow empty trades falls back to session_range_profile
    empty_1m = _chart("NVDA", "NMS", "USD", "1m", [], [], zone="America/New_York")

    class EmptyIntraday(ChartProvider):
        async def fetch_chart(self, symbol: str, **kwargs: Any) -> tuple[int, Any]:
            self.calls.append((symbol, kwargs))
            return 200, (nvda_1d if kwargs["interval"] == "1d" else empty_1m)

    m_fb: Any = SimpleNamespace(cache=ResponseCache(), stock_chart=EmptyIntraday({}), session=None)
    monkeypatch.setattr(stocks, "now_ns", lambda: (multi_days[-1] + 24000) * SECOND)
    monkeypatch.setattr(stocks, "YahooChartClient", lambda: m_fb.stock_chart)
    flow_fb = await stocks.stock_orderflow(m_fb, "NVDA", interval="1m", full=False)
    assert flow_fb["basis"] == "session_range_profile"
    assert len(flow_fb["rangeProfile"]) > 0

    # 3. 1m full=True parallel extra_chunks merges distinct bars across 7-day windows
    now_1m = _at(25, 20, 0)

    class ChunkedMinuteProvider(ChartProvider):
        async def fetch_chart(self, symbol: str, **kwargs: Any) -> tuple[int, Any]:
            self.calls.append((symbol, kwargs))
            p1 = kwargs["period1"]
            return 200, _chart(
                "NVDA", "NMS", "USD", "1m", [p1 + 60], [140.0], zone="America/New_York"
            )

    m_chunks, _ = _market(monkeypatch, now_1m, {})
    m_chunks.stock_chart = ChunkedMinuteProvider({})
    monkeypatch.setattr(stocks, "YahooChartClient", lambda: m_chunks.stock_chart)
    full_1m = await stocks.stock_bars(m_chunks, "NVDA", "1m", 10, None, full=True)
    assert len(full_1m["bars"]) >= 2
    assert full_1m["complete"] is True

    # 4. asset_board includes volume on daily rows
    board = await stocks.asset_board(m_flow, "stock")
    nvda_row = next((r for r in board["rows"] if r["id"] == "NVDA"), None)
    assert nvda_row is not None
    assert nvda_row["volume"] == 1000.0
