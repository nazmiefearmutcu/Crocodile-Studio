import assert from 'node:assert/strict';
import test from 'node:test';
import type { Bar } from '../../src/data';
import { binanceSpot } from '../../src/feed-identity';
import {
  LiveCandles, StockLiveCandles, liveBarTime, stockBucketTime, type LiveBar, type LiveTrade, type StockTick,
} from '../../src/live-feed';

function trade(id: number, timeMs: number, price: number, amount: number, side: 'buy' | 'sell'): LiveTrade {
  return {
    type: 'trade',
    id: String(id),
    firstId: id,
    lastId: id,
    time: timeMs,
    eventTime: timeMs,
    receivedAt: timeMs,
    price,
    amount,
    side,
    feed: binanceSpot,
  };
}

function anchor(timeSec: number, lastId: number, close: number, closed = false): LiveBar {
  return {
    type: 'bar',
    lastId,
    eventTime: (timeSec + 1) * 1000,
    receivedAt: (timeSec + 1) * 1000,
    feed: binanceSpot,
    bar: {
      time: timeSec,
      open: 100,
      high: Math.max(100, close),
      low: Math.min(100, close),
      close,
      volume: 10,
      buyVolume: 6,
      sellVolume: 4,
      trades: 5,
      closed,
    },
  };
}

test('liveBarTime aligns 1m, 1h, 1d, and Thursday-anchored 1w buckets', () => {
  assert.equal(liveBarTime(65_000, '1m'), 60);
  assert.equal(liveBarTime(3_665_000, '1h'), 3600);
  assert.equal(liveBarTime(90_000_000, '1d'), 86400);
  // 1970-01-05 is Monday (4 * 86400)
  assert.equal(liveBarTime(4 * 86400 * 1000 + 3600_000, '1w'), 4 * 86400);
});

test('LiveCandles merges anchored trades, ignores duplicates/orphans after reset, and preserves closed bars', () => {
  const candles = new LiveCandles();
  const base: Bar = { time: 600, open: 99, high: 101, low: 98, close: 100, volume: 5, closed: true };

  // Anchor at t=660 with lastId=100, followed by trade 101 and duplicate trade 100
  assert.equal(candles.apply([
    anchor(660, 100, 102, false),
    trade(100, 661_000, 999, 50, 'buy'), // must be ignored (<= lastId)
    trade(101, 662_000, 105, 2.5, 'buy'),
    trade(101, 662_000, 106, 9.0, 'sell'), // duplicate lastId ignored
  ], '1m', base), true);

  let tail = candles.tail(base);
  assert.equal(tail.length, 1);
  assert.equal(tail[0].close, 105);
  assert.equal(tail[0].high, 105);
  assert.equal(tail[0].volume, 12.5);
  assert.equal(tail[0].buyVolume, 8.5);
  assert.equal(tail[0].trades, 6);

  // Closed anchor cannot be overwritten by later trades
  candles.apply([anchor(660, 105, 104, true), trade(106, 663_000, 120, 1, 'buy')], '1m', base);
  tail = candles.tail(base);
  assert.equal(tail[0].closed, true);
  assert.equal(tail[0].close, 104);

  // Reset requires a fresh bar anchor before accepting trades
  candles.reset();
  assert.equal(candles.apply([trade(200, 720_000, 150, 3, 'buy')], '1m', base), false);
  assert.equal(candles.tail(base).length, 0);
  assert.equal(candles.apply([anchor(720, 200, 150, false)], '1m', base), true);
  assert.equal(candles.tail(base).length, 1);
});

test('StockLiveCandles buckets regular/extended sessions and computes dayVolume deltas', () => {
  const sessionStart = 1_795_444_200; // 14:30 UTC
  const baseBars: Bar[] = [
    { time: sessionStart, open: 150, high: 151, low: 149, close: 150.5, volume: 1000, closed: false },
  ];
  assert.equal(stockBucketTime(sessionStart + 75, '1m', baseBars[0], 'regular', sessionStart), sessionStart + 60);

  const stockCandles = new StockLiveCandles();
  const ticks: StockTick[] = [
    {
      type: 'tick', symbol: 'NVDA', price: 151.2, time: (sessionStart + 65) * 1000,
      receivedAt: (sessionStart + 65) * 1000, session: 'regular', dayVolume: 1200,
    },
    {
      type: 'tick', symbol: 'NVDA', price: 152.0, time: (sessionStart + 75) * 1000,
      receivedAt: (sessionStart + 75) * 1000, session: 'regular', dayVolume: 1250,
    },
    {
      type: 'tick', symbol: 'NVDA', price: 140.0, time: (sessionStart + 80) * 1000,
      receivedAt: (sessionStart + 80) * 1000, session: 'post', dayVolume: 1300,
    },
  ];
  // With extended=false, the post-market tick is skipped
  assert.equal(stockCandles.apply(ticks, '1m', baseBars, false, sessionStart), true);
  const merged = stockCandles.merge(baseBars);
  assert.equal(merged.history.length, 1);
  assert.equal(merged.tail.length, 1);
  assert.equal(merged.tail[0].close, 152.0);
  assert.equal(merged.tail[0].volume, 50);

  // Weekly stock ticks bucket to Monday 00:00 UTC or preserve an earlier active weekly bar
  const monday = Math.floor(Date.UTC(2026, 10, 16) / 1000);
  const wednesdayTick = Math.floor(Date.UTC(2026, 10, 18, 16, 0) / 1000);
  assert.equal(stockBucketTime(wednesdayTick, '1w', undefined, 'regular'), monday);
  assert.equal(
    stockBucketTime(wednesdayTick, '1w', { time: monday, open: 1, high: 2, low: 1, close: 2, volume: 1, closed: false }, 'regular'),
    monday,
  );
});
