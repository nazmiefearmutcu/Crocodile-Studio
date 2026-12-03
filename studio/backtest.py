"""Deterministic long-only backtests over closed Studio bars."""

# ruff: noqa: RUF001
from __future__ import annotations

import math
from bisect import bisect_left
from dataclasses import dataclass
from operator import itemgetter
from typing import TYPE_CHECKING, Literal

if TYPE_CHECKING:
    from .alert_service import condition_result, parse_conditions
    from .market import ApiError, JsonObject
else:
    if __package__:
        from .alert_service import condition_result, parse_conditions
        from .market import ApiError, JsonObject
    else:
        from alert_service import condition_result, parse_conditions
        from market import ApiError, JsonObject

RiskExit = Literal["stop", "target"]
ScheduledExit = Literal["rule", "time"]


@dataclass(frozen=True, slots=True)
class _ConditionGroup:
    match: str
    conditions: tuple[JsonObject, ...]

    def evaluate(self, bar: JsonObject, previous: JsonObject | None) -> bool | None:
        matches = [
            condition_result(condition, bar, previous)["matched"] for condition in self.conditions
        ]
        decisive = self.match == "any"
        if decisive in matches:
            return decisive
        return None if None in matches else not decisive


@dataclass(frozen=True, slots=True)
class BacktestSettings:
    initial_capital: float
    allocation: float
    fee_rate: float
    slippage_rate: float
    stop_rate: float
    take_rate: float
    max_bars: int
    close_at_end: bool
    entry: _ConditionGroup
    exit: _ConditionGroup


def _invalid(message: str) -> ApiError:
    return ApiError(400, "invalid_backtest", message)


def _number(
    body: JsonObject, key: str, label: str, minimum: int | float, maximum: int | float
) -> float:
    value = body.get(key)
    if (
        not isinstance(value, (int, float))
        or isinstance(value, bool)
        or not minimum <= value <= maximum
    ):
        raise _invalid(f"{label} {minimum} ile {maximum} arasında olmalı.")
    return float(value)


def _group(body: object, label: str) -> _ConditionGroup:
    if not isinstance(body, dict) or body.get("match") not in ("all", "any"):
        raise _invalid(f"{label} koşullarının eşleşme biçimini seç.")
    try:
        return _ConditionGroup(body["match"], tuple(parse_conditions(body.get("conditions"))))
    except ApiError as exc:
        raise _invalid(f"{label} koşulları geçersiz. {exc}") from exc


def parse_settings(body: object) -> BacktestSettings:
    if not isinstance(body, dict):
        raise _invalid("Strateji ayarları okunamadı.")
    max_bars = body.get("maxBars")
    if type(max_bars) is not int or not 0 <= max_bars <= 15_000:
        raise _invalid("Azami tutma süresini 0 ile 15000 arasında tam sayı olarak gir.")
    close_at_end = body.get("closeAtEnd")
    if type(close_at_end) is not bool:
        raise _invalid("Dönem sonunda pozisyonun kapatılıp kapatılmayacağını seç.")
    return BacktestSettings(
        initial_capital=_number(body, "initialCapital", "Başlangıç sermayesi", 1, 1_000_000_000),
        allocation=_number(body, "allocationPct", "Pozisyon payı (%)", 0.01, 100) / 100,
        fee_rate=_number(body, "feePct", "Komisyon (%)", 0, 10) / 100,
        slippage_rate=_number(body, "slippagePct", "Fiyat kayması (%)", 0, 10) / 100,
        stop_rate=_number(body, "stopPct", "Zarar durdurma (%)", 0, 99) / 100,
        take_rate=_number(body, "takePct", "Kâr alma (%)", 0, 1000) / 100,
        max_bars=max_bars,
        close_at_end=close_at_end,
        entry=_group(body.get("entry"), "Giriş"),
        exit=_group(body.get("exit"), "Çıkış"),
    )


def _checked(value: float, *, nonzero: bool = False) -> float:
    if not math.isfinite(value) or (nonzero and value == 0):
        raise ApiError(422, "backtest_numeric_range", "Fiyat aralığı hesaplama sınırlarını aşıyor.")
    return value


@dataclass(frozen=True, slots=True)
class _Position:
    bar_index: int
    time: int
    signal_time: int
    price: float
    quantity: float
    fee: float
    cost: float

    def mark(self, price: float) -> float:
        if price == self.price:
            return self.cost - self.fee
        return _checked(self.quantity * price)

    def summary(self, closing: float) -> JsonObject:
        return {
            "entryTime": self.time,
            "entrySignalTime": self.signal_time,
            "entryPrice": self.price,
            "quantity": self.quantity,
            "entryFee": self.fee,
            "unrealizedPnl": self.mark(closing) - self.cost,
        }


@dataclass(slots=True)
class _Account:
    cash: float
    settings: BacktestSettings
    position: _Position | None = None

    def buy(self, raw_price: float, time: int, index: int, signal_time: int) -> None:
        budget = self.cash * self.settings.allocation
        if budget == 0:
            return
        price = _checked(raw_price + raw_price * self.settings.slippage_rate)
        principal = budget / (1 + self.settings.fee_rate)
        quantity = _checked(principal / price, nonzero=True)
        self.position = _Position(
            index, time, signal_time, price, quantity, principal * self.settings.fee_rate, budget
        )
        self.cash -= budget

    def sell(
        self,
        raw_price: float,
        time: int,
        index: int,
        reason: RiskExit | ScheduledExit | Literal["end"],
        signal_time: int | None = None,
        *,
        bars_held: int | None = None,
    ) -> JsonObject:
        position = self.position
        assert position is not None
        price = raw_price - raw_price * self.settings.slippage_rate
        gross = position.mark(price)
        fee = gross * self.settings.fee_rate
        proceeds = gross - fee
        pnl = proceeds - position.cost
        self.cash = _checked(self.cash + proceeds)
        self.position = None
        return {
            "entryTime": position.time,
            "entrySignalTime": position.signal_time,
            "exitTime": time,
            "exitSignalTime": signal_time,
            "entryPrice": position.price,
            "exitPrice": price,
            "quantity": position.quantity,
            "entryFee": position.fee,
            "exitFee": fee,
            "pnl": pnl,
            "returnPct": _checked(pnl / position.cost * 100),
            "barsHeld": (index - position.bar_index + 1) if bars_held is None else bars_held,
            "reason": reason,
        }

    def equity(self, closing: float) -> float:
        if self.position is None:
            return self.cash
        return _checked(self.cash + self.position.mark(closing))


def _risk_levels(position: _Position, settings: BacktestSettings) -> tuple[float, float]:
    price = position.price
    stop = price - price * settings.stop_rate if settings.stop_rate else 0.0
    target = price + price * settings.take_rate if settings.take_rate else math.inf
    return stop, target


def simulate(
    bars: list[JsonObject],
    settings: BacktestSettings,
    start: int,
    end: int,
    *,
    expected_step: int | None = None,
    periods_per_year: float | None = None,
) -> JsonObject:
    """Simulate a half-open window over sorted bars with valid, positive OHLC.

    Set expected_step in seconds to require adjacent bars for a crossover.
    """
    first = bisect_left(bars, start, key=itemgetter("time"))
    limit = bisect_left(bars, end, lo=first, key=itemgetter("time"))
    if limit - first < 2:
        raise ApiError(422, "insufficient_bars", "Seçilen aralıkta en az iki kapalı bar gerekli.")

    initial = settings.initial_capital
    account = _Account(initial, settings)
    benchmark = _Account(initial, settings)
    start_bar = bars[first]
    benchmark.buy(start_bar["open"], start_bar["time"], first, start_bar["time"])
    trades: list[JsonObject] = []
    curve: list[JsonObject] = []
    order: tuple[Literal["entry"] | ScheduledExit, int] | None = None
    exposed_bars = ambiguous_bars = unavailable_signals = 0
    high_equity = initial
    max_drawdown = 0.0

    for index in range(first, limit):
        bar = bars[index]
        time, opening, closing = bar["time"], bar["open"], bar["close"]
        entered_this_bar = False
        if order and order[0] == "entry":
            account.buy(opening, time, index, order[1])
            entered_this_bar = account.position is not None
        if (position := account.position) is not None:
            stop, target = _risk_levels(position, settings)
            if not entered_this_bar and opening <= stop:
                trades.append(
                    account.sell(opening, time, index, "stop", bars_held=index - position.bar_index)
                )
            elif not entered_this_bar and opening >= target:
                trades.append(
                    account.sell(
                        opening, time, index, "target", bars_held=index - position.bar_index
                    )
                )
            elif not entered_this_bar and order and (order[0] == "rule" or order[0] == "time"):
                reason: ScheduledExit = "rule" if order[0] == "rule" else "time"
                trades.append(
                    account.sell(
                        opening,
                        time,
                        index,
                        reason,
                        order[1],
                        bars_held=index - position.bar_index,
                    )
                )
            else:
                exposed_bars += 1
                if entered_this_bar:
                    if bar["low"] < opening and bar["low"] <= stop:
                        ambiguous_bars += bar["high"] >= target
                        trades.append(account.sell(min(opening, stop), time, index, "stop"))
                    elif bar["high"] > opening and bar["high"] >= target:
                        trades.append(account.sell(target, time, index, "target"))
                elif bar["low"] <= stop:
                    ambiguous_bars += bar["high"] >= target
                    trades.append(account.sell(stop, time, index, "stop"))
                elif bar["high"] >= target:
                    trades.append(account.sell(target, time, index, "target"))

        order = None
        if index < limit - 1:
            previous = bars[index - 1] if index else None
            if (
                expected_step is not None
                and previous is not None
                and time - previous["time"] != expected_step
            ):
                previous = None
            position = account.position
            group = settings.exit if position is not None else settings.entry
            match = group.evaluate(bar, previous)
            unavailable_signals += match is None
            if match is True:
                order = ("rule" if position is not None else "entry", time)
            elif position is not None and 0 < settings.max_bars <= index - position.bar_index + 1:
                order = ("time", time)

        if index == limit - 1 and settings.close_at_end:
            if account.position is not None:
                trades.append(account.sell(closing, time, index, "end"))
            benchmark.sell(closing, time, index, "end")

        equity = account.equity(closing)
        benchmark_equity = benchmark.equity(closing)
        high_equity = max(high_equity, equity)
        drawdown = (equity / high_equity - 1) * 100
        max_drawdown = max(max_drawdown, -drawdown)
        curve.append(
            {"time": time, "equity": equity, "benchmark": benchmark_equity, "drawdownPct": drawdown}
        )

    gains = _checked(sum(trade["pnl"] for trade in trades if trade["pnl"] > 0))
    losses = _checked(-sum(trade["pnl"] for trade in trades if trade["pnl"] < 0))
    wins = sum(trade["pnl"] > 0 for trade in trades)
    loss_count = sum(trade["pnl"] < 0 for trade in trades)
    max_consecutive_losses = 0
    streak = 0
    for trade in trades:
        if trade["pnl"] < 0:
            streak += 1
            if streak > max_consecutive_losses:
                max_consecutive_losses = streak
        else:
            streak = 0

    returns = [
        curve[i]["equity"] / curve[i - 1]["equity"] - 1.0
        for i in range(1, len(curve))
        if curve[i - 1]["equity"] > 0
    ]
    sharpe_ratio: float | None = None
    if len(returns) >= 2:
        mean_ret = math.fsum(returns) / len(returns)
        diffs = [r - mean_ret for r in returns]
        max_diff = max(abs(d) for d in diffs)
        if math.isfinite(max_diff) and max_diff > 1e-12 * max(1.0, abs(mean_ret)):
            # Normalize before squaring so large single-bar moves cannot trigger OverflowError.
            scaled_sq = math.fsum((d / max_diff) ** 2 for d in diffs)
            std = max_diff * math.sqrt(scaled_sq / (len(returns) - 1))
            scale = (
                math.sqrt(periods_per_year)
                if periods_per_year is not None and periods_per_year > 0
                else 1.0
            )
            raw_sharpe = mean_ret / std * scale
            if math.isfinite(raw_sharpe):
                sharpe_ratio = _checked(raw_sharpe)

    profit_factor: float | None = None
    if losses > 0:
        raw_pf = gains / losses
        if math.isfinite(raw_pf):
            profit_factor = _checked(raw_pf)

    expectancy_pct: float | None = None
    if trades:
        expectancy_pct = _checked(math.fsum(trade["returnPct"] for trade in trades) / len(trades))

    fees = sum(trade["entryFee"] + trade["exitFee"] for trade in trades)
    open_position = None
    if account.position is not None:
        open_position = account.position.summary(closing)
        fees += account.position.fee
    return {
        "metrics": {
            "initialCapital": initial,
            "finalEquity": equity,
            "netReturnPct": _checked((equity / initial - 1) * 100),
            "benchmarkReturnPct": _checked((benchmark_equity / initial - 1) * 100),
            "maxDrawdownPct": max_drawdown,
            "closedTrades": len(trades),
            "winRatePct": wins / len(trades) * 100 if trades else None,
            "profitFactor": profit_factor,
            "avgWin": _checked(gains / wins) if wins else None,
            "avgLoss": _checked(losses / loss_count) if loss_count else None,
            "expectancy": _checked((gains - losses) / len(trades)) if trades else None,
            "expectancyPct": expectancy_pct,
            "maxConsecutiveLosses": max_consecutive_losses,
            "sharpeRatio": sharpe_ratio,
            "fees": _checked(fees),
            "realizedPnl": gains - losses,
            "exposurePct": exposed_bars / (limit - first) * 100,
            "ambiguousBars": ambiguous_bars,
            "unavailableSignals": unavailable_signals,
        },
        "curve": curve,
        "trades": trades,
        "openPosition": open_position,
    }
