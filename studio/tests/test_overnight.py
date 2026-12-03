"""Verify optional BOATS authentication, entitlement fallback and bar provenance."""

from __future__ import annotations

from datetime import datetime
from typing import Any

import pytest
from studio import overnight


def _at(time: str) -> int:
    return int(datetime.fromisoformat(f"2026-11-24T{time}Z").timestamp())


def _bar(time: str) -> dict[str, Any]:
    return {"t": f"2026-11-24T{time}Z", "o": 10, "h": 12, "l": 9, "c": 11, "v": 8}


class Response:
    def __init__(self, status: int, body: dict[str, Any] | None) -> None:
        self.status = status
        self.body = body

    async def __aenter__(self) -> Response:
        return self

    async def __aexit__(self, *args: object) -> None:
        pass

    async def json(self) -> dict[str, Any] | None:
        return self.body


class Session:
    def __init__(self, *responses: Response) -> None:
        self.responses = iter(responses)
        self.calls: list[tuple[str, dict[str, Any], dict[str, Any], bool]] = []

    def get(
        self,
        url: str,
        *,
        headers: dict[str, Any],
        params: dict[str, Any],
        allow_redirects: bool,
    ) -> Response:
        self.calls.append((url, headers, params.copy(), allow_redirects))
        return next(self.responses)


async def test_overnight_missing_credentials_returns_status_without_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("ALPACA_API_KEY", raising=False)
    monkeypatch.delenv("ALPACA_API_SECRET", raising=False)
    session: Any = Session()

    result = await overnight.overnight_bars(session, "NVDA", "1m", _at("01:00:00"), _at("08:00:00"))

    assert result == overnight.OvernightBars([], "not-configured")
    assert session.calls == []


async def test_overnight_delayed_fallback_uses_native_interval_and_excludes_other_sessions(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ALPACA_API_KEY", "test-key")
    monkeypatch.setenv("ALPACA_API_SECRET", "test-secret")
    monkeypatch.setattr(overnight, "now_ns", lambda: _at("09:05:00") * 1_000_000_000)
    session: Any = Session(
        Response(403, None),
        Response(200, {"bars": [_bar("00:59:00"), _bar("01:00:00")], "next_page_token": "next"}),
        Response(200, {"bars": [_bar("08:45:00"), _bar("08:50:00"), _bar("09:00:00")]}),
    )

    result = await overnight.overnight_bars(
        session, "NVDA@XNAS", "15m", _at("00:00:00"), _at("09:05:00")
    )

    assert result.status == "available"
    assert result.delay_seconds == 900
    assert [bar["time"] for bar in result.bars] == [_at("01:00:00"), _at("08:45:00")]
    first, latest = result.bars
    assert first["feed"]["id"] == "alpaca:boats"
    assert first["sourceTimeNs"] == str(_at("01:00:00") * 1_000_000_000)
    assert first["closed"] and not latest["closed"]
    url, _, first_params, redirects = session.calls[0]
    assert url.endswith("/v2/stocks/NVDA/bars")
    assert first_params["timeframe"] == "15Min" and not redirects
    assert first_params["feed"] == "boats" and first_params["adjustment"] == "raw"
    assert session.calls[1][2]["end"] == "2026-11-24T08:49:59+00:00"
    assert session.calls[2][2]["page_token"] == "next"


async def test_overnight_old_window_does_not_imply_realtime_or_nonempty(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ALPACA_API_KEY", "test-key")
    monkeypatch.setenv("ALPACA_API_SECRET", "test-secret")
    monkeypatch.setattr(overnight, "now_ns", lambda: _at("12:00:00") * 1_000_000_000)
    session: Any = Session(Response(200, {"bars": None}))

    result = await overnight.overnight_bars(session, "NVDA", "1m", _at("08:00:00"), _at("09:00:00"))

    assert result == overnight.OvernightBars([], "available")
