"""Regression tests for closed-bar strategy execution and accounting."""

from __future__ import annotations

import json

import pytest
from studio.backtest import parse_settings, simulate
from studio.market import ApiError, JsonObject


def _condition(field: str, operator: str, target: str | float) -> JsonObject:
    return {"field": field, "operator": operator, "target": target}


def _group(*conditions: JsonObject, match: str = "all") -> JsonObject:
    return {"match": match, "conditions": list(conditions)}


def _settings(**overrides: object) -> JsonObject:
    return {
        "initialCapital": 1000,
        "allocationPct": 100,
        "feePct": 0,
        "slippagePct": 0,
        "stopPct": 0,
        "takePct": 0,
        "maxBars": 0,
        "closeAtEnd": False,
        "entry": _group(_condition("close", "gt", 0)),
        "exit": _group(_condition("close", "lt", 0)),
        **overrides,
    }


def _bar(
    time: int,
    opening: float,
    closing: float | None = None,
    *,
    high: float | None = None,
    low: float | None = None,
    **fields: object,
) -> JsonObject:
    closing = opening if closing is None else closing
    return {
        "time": time,
        "open": opening,
        "high": max(opening, closing) if high is None else high,
        "low": min(opening, closing) if low is None else low,
        "close": closing,
        **fields,
    }


def test_signals_fill_at_next_open_with_only_in_range_bars() -> None:
    settings = parse_settings(
        _settings(
            entry=_group(_condition("close", "cross-up", 100)),
            exit=_group(_condition("close", "lt", 100)),
        )
    )
    bars = [
        _bar(0, 90),
        _bar(60, 98, 105),
        _bar(120, 130, 90),
        _bar(180, 85, 101),
        _bar(240, 200),
    ]
    result = simulate(bars, settings, 60, 240)
    assert result == simulate(bars[:-1], settings, 60, 240)
    assert [point["time"] for point in result["curve"]] == [60, 120, 180]
    assert result["curve"][0]["equity"] == 1000
    (trade,) = result["trades"]
    assert (trade["entrySignalTime"], trade["entryTime"], trade["entryPrice"]) == (60, 120, 130)
    assert (trade["exitSignalTime"], trade["exitTime"], trade["exitPrice"]) == (120, 180, 85)
    assert trade["reason"] == "rule"
    assert result["openPosition"] is None
    assert result["metrics"]["unavailableSignals"] == 0


def test_split_starts_with_fresh_cash_and_does_not_carry_an_order() -> None:
    bars = [_bar(0, 90), _bar(60, 105), _bar(120, 120), _bar(180, 80)]
    settings = parse_settings(_settings(entry=_group(_condition("close", "cross-up", 100))))
    assert simulate(bars, settings, 0, 240)["openPosition"]["entryTime"] == 120
    first = simulate(bars, settings, 0, 120)
    second = simulate(bars, settings, 120, 240)
    assert first["openPosition"] is second["openPosition"] is None
    assert first["metrics"]["finalEquity"] == second["metrics"]["finalEquity"] == 1000
    assert first["metrics"]["unavailableSignals"] == 1
    assert second["metrics"]["unavailableSignals"] == 0


@pytest.mark.parametrize(("start", "unavailable"), [(0, 2), (120, 1)])
def test_fixed_interval_crossovers_require_consecutive_bars(start: int, unavailable: int) -> None:
    bars = [_bar(0, 90), _bar(120, 105), _bar(180, 110)]
    settings = parse_settings(_settings(entry=_group(_condition("close", "cross-up", 100))))
    result = simulate(bars, settings, start, 240, expected_step=60)
    assert result["openPosition"] is None
    assert result["metrics"]["unavailableSignals"] == unavailable
    assert simulate(bars, settings, start, 240)["openPosition"]["entryTime"] == 180


def test_fixed_interval_scheduled_orders_still_fill_at_the_next_available_open() -> None:
    bars = [_bar(0, 90), _bar(60, 105), _bar(180, 110), _bar(240, 90), _bar(360, 85)]
    settings = parse_settings(
        _settings(
            entry=_group(_condition("close", "cross-up", 100)),
            exit=_group(_condition("close", "cross-down", 100)),
        )
    )
    result = simulate(bars, settings, 0, 420, expected_step=60)
    (trade,) = result["trades"]
    assert (trade["entrySignalTime"], trade["entryTime"]) == (60, 180)
    assert (trade["exitSignalTime"], trade["exitTime"], trade["reason"]) == (240, 360, "rule")


@pytest.mark.parametrize(("opening", "reason"), [(80, "stop"), (120, "target")])
def test_protection_at_gap_open_has_priority_over_scheduled_exit(
    opening: float, reason: str
) -> None:
    bars = [_bar(0, 100), _bar(60, 100), _bar(120, opening, 100, high=125, low=75)]
    settings = parse_settings(
        _settings(stopPct=10, takePct=10, exit=_group(_condition("close", "gt", 0)))
    )
    result = simulate(bars, settings, 0, 180)
    (trade,) = result["trades"]
    assert (trade["exitTime"], trade["exitPrice"], trade["reason"]) == (120, opening, reason)
    assert trade["exitSignalTime"] is None
    assert result["metrics"]["ambiguousBars"] == 0
    assert result["openPosition"] is None


def test_both_intrabar_thresholds_choose_stop_even_on_entry_bar() -> None:
    bars = [_bar(0, 100), _bar(60, 100, 105, high=112, low=89)]
    settings = parse_settings(_settings(stopPct=10, takePct=10, closeAtEnd=True))
    result = simulate(bars, settings, 0, 120)
    (trade,) = result["trades"]
    assert trade["entryTime"] == trade["exitTime"] == 60
    assert trade["exitPrice"] == 90
    assert trade["barsHeld"] == 1
    assert trade["reason"] == "stop"
    assert result["metrics"]["ambiguousBars"] == 1
    assert result["metrics"]["exposurePct"] == 50
    assert result["metrics"]["maxDrawdownPct"] == pytest.approx(10)
    assert result["curve"][-1]["drawdownPct"] == pytest.approx(-10)
    assert result["openPosition"] is None


def test_risk_thresholds_are_anchored_to_the_slipped_entry() -> None:
    bars = [_bar(0, 100), _bar(60, 100, high=117, low=99)]
    settings = parse_settings(_settings(takePct=10, slippagePct=5))
    (trade,) = simulate(bars, settings, 0, 120)["trades"]
    assert trade["reason"] == "target"
    assert trade["entryPrice"] == 105
    assert trade["exitPrice"] == pytest.approx(105 * 1.10 * 0.95)


def test_target_exactly_touched_on_entry_bar_fills() -> None:
    bars = [_bar(0, 100), _bar(60, 100, high=110)]
    settings = parse_settings(_settings(takePct=10))
    (trade,) = simulate(bars, settings, 0, 120)["trades"]
    assert trade["reason"] == "target"
    assert trade["exitPrice"] == 110


def test_entry_bar_skips_phantom_gap_open_stop_out() -> None:
    settings = parse_settings(_settings(stopPct=1, slippagePct=5))
    # Rallying/flat entry bar (low == open) skips phantom stop when stopPct < slippagePct.
    res_rally = simulate([_bar(0, 100), _bar(60, 100, 105, high=106, low=100)], settings, 0, 120)
    assert res_rally["trades"] == []
    assert res_rally["openPosition"] is not None

    # Moving below opening fills stop capped at opening
    res_drop = simulate([_bar(0, 100), _bar(60, 100, 96, high=100, low=95)], settings, 0, 120)
    (trade,) = res_drop["trades"]
    assert trade["reason"] == "stop"
    assert trade["exitPrice"] <= 100 * 0.95 + 1e-9


@pytest.mark.parametrize("allocation", [40, 100])
def test_fees_and_slippage_are_included_in_cash_budget_and_benchmark(allocation: float) -> None:
    bars = [_bar(0, 80), _bar(60, 100, 120)]
    settings = parse_settings(
        _settings(allocationPct=allocation, feePct=1, slippagePct=2, closeAtEnd=True)
    )
    result = simulate(bars, settings, 0, 120)
    (trade,) = result["trades"]
    budget = 1000 * allocation / 100
    quantity = budget / (102 * 1.01)
    proceeds = quantity * 117.6 * 0.99
    benchmark_equity = 1000 - budget + budget / (80 * 1.02 * 1.01) * 117.6 * 0.99
    assert trade["reason"] == "end"
    assert trade["exitSignalTime"] is None
    assert trade["entryPrice"] == 102
    assert trade["exitPrice"] == pytest.approx(117.6)
    assert trade["quantity"] == pytest.approx(quantity)
    assert trade["pnl"] == pytest.approx(proceeds - budget)
    assert result["metrics"]["fees"] == pytest.approx(quantity * (102 + 117.6) * 0.01)
    assert result["metrics"]["realizedPnl"] == pytest.approx(trade["pnl"])
    assert result["metrics"]["finalEquity"] == pytest.approx(1000 - budget + proceeds)
    assert result["curve"][-1]["benchmark"] == pytest.approx(benchmark_equity)
    assert result["metrics"]["benchmarkReturnPct"] == pytest.approx(
        (benchmark_equity / 1000 - 1) * 100
    )
    assert result["metrics"]["winRatePct"] == 100
    assert result["metrics"]["profitFactor"] is None
    assert result["openPosition"] is None
    json.dumps(result, allow_nan=False)


def test_open_positions_are_marked_without_sale_costs_and_drawdown_uses_closes() -> None:
    bars = [_bar(0, 100), _bar(60, 100, 120, low=1), _bar(120, 120, 108, low=1)]
    settings = parse_settings(_settings(feePct=1, slippagePct=2))
    result = simulate(bars, settings, 0, 180)
    position = result["openPosition"]
    quantity = 1000 / (102 * 1.01)
    assert position["entryTime"] == 60
    assert position["entrySignalTime"] == 0
    assert position["unrealizedPnl"] == pytest.approx(quantity * 108 - 1000)
    assert result["metrics"]["finalEquity"] == pytest.approx(quantity * 108)
    assert result["metrics"]["maxDrawdownPct"] == pytest.approx(10)
    assert result["metrics"]["realizedPnl"] == 0
    assert result["metrics"]["fees"] == position["entryFee"]
    assert result["metrics"]["winRatePct"] is None
    assert result["trades"] == []


def test_flat_trade_with_no_costs_breaks_even() -> None:
    bars = [_bar(0, 15), _bar(60, 15)]
    result = simulate(bars, parse_settings(_settings(closeAtEnd=True)), 0, 120)
    assert result["trades"][0]["pnl"] == 0
    assert result["metrics"]["finalEquity"] == 1000
    assert result["metrics"]["winRatePct"] == 0
    assert result["metrics"]["profitFactor"] is None


@pytest.mark.parametrize(
    ("match", "price_operator", "unavailable", "enters"),
    [
        ("all", "lt", 0, False),
        ("all", "gt", 1, False),
        ("any", "lt", 1, False),
        ("any", "gt", 0, True),
    ],
)
def test_missing_values_follow_three_valued_group_logic(
    match: str, price_operator: str, unavailable: int, enters: bool
) -> None:
    settings = parse_settings(
        _settings(
            entry=_group(
                _condition("close", price_operator, 0), _condition("delta", "ge", 0), match=match
            )
        )
    )
    bars = [_bar(0, 100, buyVolume=1, sellVolume=None), _bar(60, 100, buyVolume=1)]
    result = simulate(bars, settings, 0, 120)
    assert result["metrics"]["unavailableSignals"] == unavailable
    assert (result["openPosition"] is not None) == enters


def test_max_bars_orders_exit_after_that_many_closes() -> None:
    bars = [_bar(0, 100), _bar(60, 100), _bar(120, 110), _bar(180, 115), _bar(240, 105)]
    result = simulate(bars, parse_settings(_settings(maxBars=2)), 0, 300)
    (trade,) = result["trades"]
    assert trade["reason"] == "time"
    assert trade["exitSignalTime"] == 120
    assert trade["exitTime"] == 180
    assert trade["exitPrice"] == 115
    assert trade["barsHeld"] == 2
    assert result["metrics"]["exposurePct"] == pytest.approx(60.0)
    assert result["openPosition"]["entryTime"] == 240


@pytest.mark.parametrize(
    "overrides",
    [
        {"initialCapital": True},
        {"allocationPct": 0.001},
        {"feePct": float("nan")},
        {"slippagePct": float("inf")},
        {"stopPct": 100},
        {"takePct": 1000.1},
        {"maxBars": 1.0},
        {"closeAtEnd": "true"},
        {"entry": _group()},
        {"exit": _group(_condition("unknown", "gt", 1))},
    ],
)
def test_invalid_settings_return_localized_bad_request(overrides: JsonObject) -> None:
    with pytest.raises(ApiError) as error:
        parse_settings(_settings(**overrides))
    assert error.value.status == 400
    assert error.value.code == "invalid_backtest"


def test_range_requires_two_closed_bars() -> None:
    with pytest.raises(ApiError) as error:
        simulate([_bar(0, 100), _bar(60, 100)], parse_settings(_settings()), 0, 60)
    assert error.value.status == 422
    assert error.value.code == "insufficient_bars"


def test_unrepresentable_quantity_is_rejected_before_serialization() -> None:
    with pytest.raises(ApiError) as error:
        simulate([_bar(0, 1e-310), _bar(60, 100)], parse_settings(_settings()), 0, 120)
    assert error.value.status == 422
    assert error.value.code == "backtest_numeric_range"


def test_quant_metrics_sharpe_expectancy_avg_win_loss_and_streaks() -> None:
    # Trade 1: win (+20%), Trade 2: loss (-10%), Trade 3: loss (-10%)
    bars = [
        _bar(0, 100, 105),
        _bar(60, 100, 100, high=120, low=99),
        _bar(120, 100, 105),
        _bar(180, 100, 100, high=101, low=90),
        _bar(240, 100, 105),
        _bar(300, 100, 100, high=101, low=90),
    ]
    settings = parse_settings(_settings(stopPct=10, takePct=20))
    result = simulate(bars, settings, 0, 360, periods_per_year=252.0)
    metrics = result["metrics"]
    assert metrics["closedTrades"] == 3
    assert metrics["avgWin"] == pytest.approx(200.0)
    assert metrics["avgLoss"] == pytest.approx(114.0)  # 10% of 1200 + 10% of 1080 -> avg 114
    assert metrics["expectancy"] == pytest.approx((200.0 - 228.0) / 3)
    assert metrics["expectancyPct"] == pytest.approx((20.0 - 10.0 - 10.0) / 3)
    assert metrics["maxConsecutiveLosses"] == 2
    assert metrics["sharpeRatio"] is not None
    # Exact analytical Sharpe check on the resulting curve
    curve = result["curve"]
    rets = [curve[i]["equity"] / curve[i - 1]["equity"] - 1.0 for i in range(1, len(curve))]
    mean_r = sum(rets) / len(rets)
    std_r = (sum((r - mean_r) ** 2 for r in rets) / (len(rets) - 1)) ** 0.5
    assert metrics["sharpeRatio"] == pytest.approx(mean_r / std_r * (252.0**0.5))
    json.dumps(result, allow_nan=False)


def test_sharpe_zero_or_constant_returns_and_edge_outcomes() -> None:
    # Zero trades -> flat equity -> sharpeRatio is None, expectancyPct is None
    never_enter = parse_settings(_settings(entry=_group(_condition("close", "lt", 0))))
    flat_res = simulate([_bar(0, 100), _bar(60, 101), _bar(120, 102)], never_enter, 0, 180)
    assert flat_res["metrics"]["closedTrades"] == 0
    assert flat_res["metrics"]["sharpeRatio"] is None
    assert flat_res["metrics"]["expectancyPct"] is None
    assert flat_res["metrics"]["profitFactor"] is None

    # All losses -> profitFactor == 0.0, avgWin is None
    loss_bars = [_bar(0, 100), _bar(60, 100, 80, low=75)]
    loss_res = simulate(loss_bars, parse_settings(_settings(stopPct=10, closeAtEnd=True)), 0, 120)
    assert loss_res["metrics"]["profitFactor"] == 0.0
    assert loss_res["metrics"]["avgWin"] is None
    assert loss_res["metrics"]["avgLoss"] == pytest.approx(100.0)

    # Exact +1%/bar compounding -> float64 jitter (~1e-16) must not explode Sharpe to ~1e15.
    comp_bars = [_bar(0, 99, 100)] + [
        _bar((i + 1) * 60, 100 * (1.01**i), 100 * (1.01 ** (i + 1))) for i in range(6)
    ]
    comp_res = simulate(
        comp_bars,
        parse_settings(_settings()),
        0,
        420,
        periods_per_year=252.0,
    )
    assert comp_res["metrics"]["sharpeRatio"] is None

    # Tiny loss with huge gain (gains/losses -> inf) returns profitFactor=None instead of 422.
    overflow_pf = simulate(
        [
            _bar(0, 1.0),
            _bar(60, 1.0),
            _bar(120, 1.0 - 1e-15),
            _bar(180, 1.0),
            _bar(240, 1e295),
        ],
        parse_settings(
            _settings(
                initialCapital=10,
                closeAtEnd=True,
                exit=_group(_condition("close", "lt", 10.0)),
            )
        ),
        0,
        300,
    )
    assert overflow_pf["metrics"]["closedTrades"] == 2
    assert overflow_pf["metrics"]["profitFactor"] is None

    # Last bar unavailable signal is NOT counted since no next bar exists to fill
    missing_last = [
        _bar(0, 100, 105),
        _bar(60, 100, 105),
        _bar(120, 100, 105, buyVolume=1, sellVolume=None),
    ]
    sig_res = simulate(
        missing_last,
        parse_settings(
            _settings(
                entry=_group(_condition("delta", "gt", 0)),
            )
        ),
        0,
        180,
    )
    assert sig_res["metrics"]["unavailableSignals"] == 2
