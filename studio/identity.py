"""Stable source identifiers for observations exposed by Studio."""

from __future__ import annotations

from typing import Literal, TypedDict

type FeedTransport = Literal["stream", "poll", "archive"]
type FeedAdjustment = Literal["raw", "split_adjusted", "unknown"]


class FeedIdentity(TypedDict):
    id: str
    provider: str
    scope: str
    transport: FeedTransport
    session: Literal["continuous", "regular", "extended", "overnight", "unknown"]
    adjustment: FeedAdjustment


def binance_spot_feed(transport: FeedTransport) -> FeedIdentity:
    return {
        "id": "binance:spot",
        "provider": "binance",
        "scope": "spot",
        "transport": transport,
        "session": "continuous",
        "adjustment": "raw",
    }


def yahoo_chart_feed(
    adjustment: FeedAdjustment = "raw",
    *,
    extended: bool = False,
    transport: FeedTransport = "poll",
) -> FeedIdentity:
    session: Literal["regular", "extended"] = "extended" if extended else "regular"
    return {
        "id": f"yahoo_chart:{session}",
        "provider": "yahoo_chart",
        "scope": session,
        "transport": transport,
        "session": session,
        "adjustment": adjustment,
    }


def alpaca_feed(feed: str) -> FeedIdentity:
    if feed not in {"iex", "sip"}:
        raise ValueError("unsupported Alpaca feed")
    return {
        "id": f"alpaca:{feed}",
        "provider": "alpaca",
        "scope": feed,
        "transport": "stream",
        "session": "unknown",
        "adjustment": "raw",
    }
