"""Stock history and selected asset boards through Studio's provider adapters."""

from datetime import UTC, datetime
from types import SimpleNamespace

import pytest
from studio import stocks
from studio.market import ApiError, ResponseCache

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
) -> dict:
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
    def __init__(self, payloads: dict) -> None:
        self.payloads = payloads
        self.calls = []

    async def fetch_chart(self, symbol, **kwargs):
        self.calls.append((symbol, kwargs))
        result = self.payloads.get(symbol)
        if isinstance(result, Exception):
            raise result
        return (200, result) if result is not None else (404, None)

    async def close(self):
        pass


def _market(monkeypatch, observed: int, payloads: dict):
    client = ChartProvider(payloads)
    market = SimpleNamespace(cache=ResponseCache(), stock_chart=client)
    monkeypatch.setattr(stocks, "now_ns", lambda: observed * SECOND)
    monkeypatch.setattr(stocks, "YahooChartClient", lambda: client)
    return market, client


@pytest.mark.asyncio
async def test_hourly_alias_delay_sort_order_paging_and_cache(monkeypatch):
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
    retained = await stocks.stock_bars(market, "THYAO@XIST", "1m", 10, _at(12, 14, 20))
    assert retained["bars"] == []
    assert retained["observedAt"] is None
    assert len(client.calls) == count


@pytest.mark.asyncio
async def test_daily_session_and_quote_unit(monkeypatch):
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
@pytest.mark.parametrize("interval", ["1h", "1d"])
async def test_current_native_bar_is_separate_from_history_and_quote_snapshot(
    monkeypatch, interval
):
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
async def test_delayed_native_bar_is_replaced_by_closed_bar_after_delayed_end(monkeypatch):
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
async def test_flat_current_quote_at_bucket_boundary_does_not_create_a_candle(monkeypatch):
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
async def test_daily_fx_aggregate_may_be_timestamped_at_quote_time(monkeypatch):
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
async def test_stock_quote_uses_timestamped_last_price_independently_of_candles(monkeypatch):
    observed = _at(20, 14, 20)
    payload = _chart("THYAO.IS", "IST", "TRY", "1d", [_at(19, 0)], [307.0])
    meta = payload["chart"]["result"][0]["meta"]
    meta.update(regularMarketPrice=312.5, regularMarketTime=observed - 900, chartPreviousClose=303)
    market, client = _market(monkeypatch, observed, {"THYAO.IS": payload})

    quote = await stocks.stock_quote(market, "THYAO@XIST")
    assert await stocks.stock_quote(market, "yahoo_chart:THYAO.IS") is quote
    assert client.calls[0][1]["interval"] == "1d"
    assert len(client.calls) == 1
    assert quote == {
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
    monkeypatch, symbol, raw, exchange, kind, unit, value, price, currency
):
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
async def test_stock_quote_rejects_invalid_provider_fields(monkeypatch, fields, status, code):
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
async def test_exact_discovery_returns_only_evidenced_listings(monkeypatch):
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
async def test_rate_limit_is_an_api_error(monkeypatch):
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
async def test_bond_board_reports_yield_and_percentage_point_change(monkeypatch):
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
async def test_options_board_uses_provider_mark_unit_and_omits_contract_chart(monkeypatch):
    market = SimpleNamespace(cache=ResponseCache())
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
        async def deribit(self, base):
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

        async def close(self):
            pass

    monkeypatch.setattr(stocks, "PublishedChains", ChainProvider)
    board = await stocks.asset_board(market, "options")
    row = board["rows"][0]
    assert row["source"] == "deribit"
    assert row["currency"] == "BTC"
    assert row["priceType"] == "mark" and row["price"] == 0.02
    assert row["change"] is None and "chartSymbol" not in row
