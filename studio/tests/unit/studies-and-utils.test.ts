import assert from 'node:assert/strict';
import test from 'node:test';
import { projectedChartSteps, projectedChartTime, projectedTimeLabel } from '../../src/chart-time';
import type { Bar } from '../../src/data';
import { binanceSpot, feedLabel, sameFeed, type FeedIdentity } from '../../src/feed-identity';
import { LiveStudyProjection } from '../../src/live-studies';
import { presetRules, serializeRules } from '../../src/strategy-model';

test('LiveStudyProjection computes live indicators and reuses unchanged tail objects', () => {
  const proj = new LiveStudyProjection();
  const history: Bar[] = Array.from({ length: 60 }, (_, i) => ({
    time: 1_700_000_000 + i * 60,
    open: 100 + i * 0.1,
    high: 101 + i * 0.1,
    low: 99 + i * 0.1,
    close: 100 + i * 0.2,
    volume: 500,
    closed: true,
  }));
  const live1: Bar[] = [
    { time: 1_700_000_000 + 60 * 60, open: 112, high: 113, low: 111, close: 112.5, volume: 100, closed: false },
    { time: 1_700_000_000 + 61 * 60, open: 112.5, high: 114, low: 112, close: 113.5, volume: 80, closed: false },
  ];
  const out1 = proj.project(history, live1);
  assert.equal(out1.length, 2);
  assert.ok(Number.isFinite(out1[0].ema20!));
  assert.ok(Number.isFinite(out1[0].sma50!));
  assert.ok(Number.isFinite(out1[0].rsi14!));
  assert.ok(Number.isFinite(out1[0].upper!) && out1[0].upper! > out1[0].lower!);

  // Second bar updated, first bar reference unchanged -> first output object is reused
  const live2: Bar[] = [
    live1[0],
    { ...live1[1], close: 114.0 },
  ];
  const out2 = proj.project(history, live2);
  assert.equal(out2[0], out1[0]);
  assert.notEqual(out2[1], out1[1]);
  assert.equal(out2[1].close, 114.0);
});

test('feed identity comparison and labels work for Binance, Yahoo, and Alpaca', () => {
  const yahoo: FeedIdentity = {
    id: 'yahoo_chart:regular', provider: 'yahoo_chart', scope: 'regular',
    transport: 'poll', session: 'regular', adjustment: 'raw',
  };
  const alpaca: FeedIdentity = {
    id: 'alpaca:iex', provider: 'alpaca', scope: 'iex',
    transport: 'stream', session: 'unknown', adjustment: 'raw',
  };
  assert.equal(sameFeed(binanceSpot, { ...binanceSpot, transport: 'poll' }), true);
  assert.equal(sameFeed(binanceSpot, yahoo), false);
  assert.equal(feedLabel(binanceSpot), 'Binance Spot');
  assert.equal(feedLabel(yahoo), 'Yahoo Chart');
  assert.equal(feedLabel(alpaca), 'Alpaca IEX');
  assert.equal(feedLabel(null), undefined);
});

test('projectedChartTime and projectedChartSteps skip weekends on stock daily charts', () => {
  // 2026-11-27 is Friday UTC midnight
  const friday = Math.floor(Date.UTC(2026, 10, 27) / 1000);
  const monday = Math.floor(Date.UTC(2026, 10, 30) / 1000);
  assert.equal(projectedChartTime(friday, 1, '1d', true), monday);
  assert.equal(projectedChartSteps(friday, monday, '1d', true), 1);

  // Explicit futureSessions list takes precedence
  const tuesday = Math.floor(Date.UTC(2026, 11, 1) / 1000);
  const thursday = Math.floor(Date.UTC(2026, 11, 3) / 1000); // holiday on Wednesday
  const sessions = [friday, monday, tuesday, thursday];
  assert.equal(projectedChartTime(tuesday, 1, '1d', true, sessions), thursday);
  assert.equal(projectedChartSteps(tuesday, thursday, '1d', true, sessions), 1);

  // Stock weekly labels format as UTC calendar dates including pre-1970 timestamps
  assert.equal(projectedTimeLabel(monday, '1w', true), '30.11.2026');
  assert.equal(projectedTimeLabel(Math.floor(Date.UTC(1927, 11, 30) / 1000), '1d', true), '30.12.1927');
});

test('strategy presets serialize cleanly to API rule payloads', () => {
  const rsi = presetRules('rsi');
  const serialized = serializeRules(rsi.entry);
  assert.equal(serialized.match, 'all');
  assert.deepEqual(serialized.conditions, [{ field: 'rsi14', operator: 'cross-up', target: 30 }]);

  const avg = serializeRules(presetRules('average').exit);
  assert.deepEqual(avg.conditions, [{ field: 'ema20', operator: 'cross-down', target: 'sma50' }]);
});
