import assert from 'node:assert/strict';
import test from 'node:test';
import { findBarIndex, findByTime, lowerBound } from '../../src/binary-search';
import { amount, barsUrl, livePrice, percent, price, shortSymbol, timestamp } from '../../src/data';
import { createStudyInstance } from '../../src/indicators/types';
import { INDICATOR_MAP } from '../../src/indicators/catalog';
import { resetStudioStorage, SHARED_STORAGE_KEYS, validateStored } from '../../src/storage-validators';

test('validateStored validates and sanitizes all 17+ storage keys', () => {
  assert.equal(validateStored('mode', 'stock', 'live'), 'stock');
  assert.equal(validateStored('mode', 'invalid-mode', 'live'), 'live');

  assert.equal(validateStored('preference', 'lake', 'auto'), 'lake');
  assert.equal(validateStored('source-preference', 'bad', 'auto'), 'auto');

  assert.equal(validateStored('layout', 4, 1), 4);
  assert.equal(validateStored('layout', 999, 1), 1);

  const slotFallback = [{ symbol: 'binance:BTCUSDT', interval: '1h' }];
  const cleanSlots = validateStored(
    'live-slots',
    [{ symbol: 'binance:ETHUSDT', interval: '15m' }, { symbol: '', interval: '1m' }, { symbol: 'X', interval: 'bad' }],
    slotFallback,
  );
  assert.deepEqual(cleanSlots, [{ symbol: 'binance:ETHUSDT', interval: '15m' }]);
  assert.deepEqual(validateStored('stock-slots', 'not-an-array', slotFallback), slotFallback);
  assert.deepEqual(validateStored('lake-slots', [], slotFallback), slotFallback);

  assert.deepEqual(validateStored('watch-live', ['NVDA', 'NVDA', '\x00bad', 'AAPL'], []), ['NVDA', 'AAPL']);
  assert.deepEqual(validateStored('watch-stock', { bad: true }, ['MSFT']), ['MSFT']);
  assert.deepEqual(validateStored('watch-lake', ['binance:BTCUSDT'], []), ['binance:BTCUSDT']);

  const presets = validateStored('presets', [
    { name: '  Desk 1  ', mode: 'live', layout: 2, slots: [{ symbol: 'binance:BTCUSDT', interval: '1h' }] },
    { name: '', mode: 'live', layout: 2, slots: [{ symbol: 'binance:BTCUSDT', interval: '1h' }] },
    { name: 'BadLayout', mode: 'live', layout: 7, slots: [{ symbol: 'binance:BTCUSDT', interval: '1h' }] },
  ], []);
  assert.deepEqual(presets, [{ name: 'Desk 1', mode: 'live', layout: 2, slots: [{ symbol: 'binance:BTCUSDT', interval: '1h' }] }]);

  const drawings = validateStored<Record<string, unknown[]>>('drawings', {
    'live:binance:BTCUSDT': [
      { tool: 'trend', a: { time: 100, price: 50 }, b: { time: 200, price: 55 }, color: '#85f0d4', width: 2 },
      { tool: 'bogus', a: { time: 100, price: 50 } },
      { tool: 'price', a: { time: Number.NaN, price: 50 } },
    ],
  }, {});
  assert.equal(Object.keys(drawings).length, 1);
  assert.equal(drawings['live:binance:BTCUSDT'].length, 1);

  const rules = validateStored('rules', [
    { id: 'r1', symbol: 'binance:BTCUSDT', price: 100, direction: 'up' },
    { id: 'r2', symbol: 'binance:BTCUSDT', price: -5, direction: 'up' },
  ], []);
  assert.deepEqual(rules, [{ id: 'r1', symbol: 'binance:BTCUSDT', price: 100, direction: 'up' }]);

  assert.deepEqual(validateStored('flow-settings', { levels: 24, periodMinutes: 15.9, archiveSource: 'ok' }, {}), {
    levels: 24,
    periodMinutes: 15,
    archiveSource: 'ok',
  });
  assert.deepEqual(validateStored('flow-settings', { levels: 99, periodMinutes: -1, archiveSource: 5 }, {}), {
    levels: 16,
    periodMinutes: 60,
    archiveSource: '',
  });

  assert.equal(validateStored('chart-type', 'heikin', 'candles'), 'heikin');
  assert.equal(validateStored('chart-type', 'unknown', 'candles'), 'candles');
  assert.equal(validateStored('extended-hours-v2', false, true), false);
  assert.equal(validateStored('extended-hours-v2', 'false', true), true);

  const study = createStudyInstance(INDICATOR_MAP.rsi, { id: 'rsi-1' });
  const normalized = validateStored('studies', [study, { broken: true }], []);
  assert.equal(Array.isArray(normalized) && normalized.length, 1);

  assert.deepEqual(validateStored('favorite-studies', ['rsi', 'rsi', '', 'ema'], []), ['rsi', 'ema']);
  assert.equal(validateStored('unknown-key', 123, 'fallback'), 'fallback');
  assert.ok(SHARED_STORAGE_KEYS.has('chart-type') && SHARED_STORAGE_KEYS.has('studies'));
});

test('resetStudioStorage clears only crocodile.studio.* keys', () => {
  const store = new Map<string, string>([
    ['crocodile.studio.v1.mode', '"live"'],
    ['crocodile.studio.v1.layout', '4'],
    ['unrelated.key', 'keep'],
  ]);
  const mockStorage: Storage = {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem(key) { return store.get(key) ?? null; },
    key(index) { return [...store.keys()][index] ?? null; },
    removeItem(key) { store.delete(key); },
    setItem(key, val) { store.set(key, val); },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: mockStorage });
  try {
    resetStudioStorage();
    assert.deepEqual([...store.keys()], ['unrelated.key']);
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete (globalThis as Record<string, unknown>).localStorage;
  }
});

test('binary-search helpers handle empty, duplicate, and exact matches', () => {
  const rows = [{ time: 10 }, { time: 20 }, { time: 20 }, { time: 40 }];
  assert.equal(lowerBound([] as { time: number }[], 15, x => x.time), 0);
  assert.equal(lowerBound(rows, 5, x => x.time), 0);
  assert.equal(lowerBound(rows, 20, x => x.time), 1);
  assert.equal(lowerBound(rows, 50, x => x.time), 4);
  assert.equal(findByTime(rows, 40), 3);
  assert.equal(findByTime(rows, 25), -1);
  assert.equal(findBarIndex(undefined, 10), undefined);
  assert.equal(findBarIndex(rows, 20), 1);
  assert.equal(findBarIndex(rows, 99), undefined);
});

test('data formatters and barsUrl handle bounds and symbols safely', () => {
  assert.equal(timestamp(undefined), '—');
  assert.equal(timestamp(0), '—');
  assert.equal(timestamp(Number.NaN), '—');
  assert.equal(timestamp(9e12), '—');
  assert.notEqual(timestamp(1_700_000_000, true), '—');

  assert.equal(price(undefined), '—');
  assert.equal(livePrice(Infinity), '—');
  assert.equal(amount(null), '—');
  assert.ok(percent(1.25).startsWith('+'));
  assert.equal(percent(-2), '-2,00%');
  assert.equal(shortSymbol('binance:BTCUSDT'), 'BTC/USDT');
  assert.equal(shortSymbol('THYAO@XIST'), 'THYAO');
  assert.equal(shortSymbol('yahoo_chart:AAPL'), 'AAPL');

  const url = barsUrl('stock', 'NVDA', '1m', 1700000000, 300, true, true);
  assert.ok(url.includes('mode=stock'));
  assert.ok(url.includes('symbol=NVDA'));
  assert.ok(url.includes('before=1700000000'));
  assert.ok(!url.includes('includeOpen=1'));
  assert.ok(url.includes('extended=1'));
});
