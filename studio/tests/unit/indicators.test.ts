import assert from 'node:assert/strict';
import test from 'node:test';
import type { Bar } from '../../src/data';
import { INDICATORS, INDICATOR_MAP, normalizeStudies } from '../../src/indicators/catalog';
import { StudyComputeCache, computeIndicator } from '../../src/indicators/compute';
import {
  alma, atr, dema, ema, hma, rma, rollingStd, rsiValues, sma, tema, vwma, wma,
} from '../../src/indicators/math';
import { createStudyInstance, formatInstanceCaption, hexToRgba } from '../../src/indicators/types';

function makeBars(count: number, startSec = 1_700_000_000, step = 3600): Bar[] {
  const out: Bar[] = [];
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 6) * 4 + i * 0.25;
    const open = 100 + wave;
    const close = 100 + wave + Math.cos(i / 4) * 1.4;
    const high = Math.max(open, close) + 1.2;
    const low = Math.min(open, close) - 1.1;
    out.push({
      time: startSec + i * step,
      open,
      high,
      low,
      close,
      volume: 1000 + (i % 13) * 150,
      buyVolume: 550 + (i % 7) * 80,
      sellVolume: 450 + (i % 5) * 70,
    });
  }
  return out;
}

test('all 63 indicators compute finite arrays across normal, flat, empty, single, and null-volume bars', () => {
  assert.equal(INDICATORS.length, 63);
  const normal = makeBars(140);
  const flat: Bar[] = Array.from({ length: 60 }, (_, i) => ({
    time: 1_700_000_000 + i * 3600,
    open: 50,
    high: 50,
    low: 50,
    close: 50,
    volume: 100,
    buyVolume: 50,
    sellVolume: 50,
  }));
  const nullVol = normal.slice(0, 60).map(b => ({ ...b, volume: null }));
  const empty: Bar[] = [];
  const single = normal.slice(0, 1);

  for (const spec of INDICATORS) {
    const instance = createStudyInstance(spec);
    for (const [label, dataset] of [
      ['normal', normal],
      ['flat', flat],
      ['nullVol', nullVol],
      ['empty', empty],
      ['single', single],
    ] as const) {
      const result = computeIndicator(dataset, instance, {
        interval: '1h',
        stock: false,
        vwapTimeZone: 'UTC',
      });
      for (const plot of spec.plots) {
        const values = result.plots[plot.key];
        assert.ok(Array.isArray(values), `${spec.id}.${plot.key} missing on ${label}`);
        assert.equal(values.length, dataset.length, `${spec.id}.${plot.key} length mismatch on ${label}`);
        for (const v of values) {
          assert.ok(v === null || Number.isFinite(v), `${spec.id}.${plot.key} non-finite value on ${label}: ${v}`);
        }
      }
    }
  }
});

test('moving averages and oscillators match reference math formulas', () => {
  const seq = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19];
  const s3 = sma(seq, 3);
  assert.equal(s3[0], null);
  assert.equal(s3[1], null);
  assert.equal(s3[2], 11);
  assert.equal(s3[9], 18);

  const w3 = wma(seq, 3);
  assert.ok(Math.abs(w3[2]! - (10 + 22 + 36) / 6) < 1e-9);

  const r3 = rma(seq, 3);
  assert.equal(r3[1], null);
  assert.equal(r3[2], 11);
  assert.ok(Math.abs(r3[3]! - (11 + (13 - 11) / 3)) < 1e-9);

  const e3 = ema(seq, 3);
  assert.equal(e3[0], 10);
  assert.ok(Math.abs(e3[1]! - 10.5) < 1e-9);

  const h4 = hma(seq, 4);
  assert.ok(h4.at(-1)! > 18);

  const d3 = dema(seq, 3);
  const t3 = tema(seq, 3);
  assert.ok(Number.isFinite(d3.at(-1)!));
  assert.ok(Number.isFinite(t3.at(-1)!));

  const vw = vwma([10, 20, 30], [1, 2, 3], 3);
  assert.ok(Math.abs(vw[2]! - (10 + 40 + 90) / 6) < 1e-9);

  // Monotonically rising sequence yields RSI 100
  const rsi = rsiValues(seq, 3);
  assert.equal(rsi[2], null);
  assert.equal(rsi[3], 100);

  // Constant sequence yields RSI 50
  const flatRsi = rsiValues([5, 5, 5, 5, 5], 3);
  assert.equal(flatRsi[3], 50);

  const bars = makeBars(30);
  const atrVals = atr(bars, 14, 'RMA');
  assert.equal(atrVals[12], null);
  assert.ok(atrVals[13]! > 0);
});

test('Fisher Transform uses 0.33 * norm + 0.67 * prevVal recurrence and trigger lag', () => {
  // Linearly rising bars guarantee norm = +1.0 on bar index len - 1 (index 8)
  const bars: Bar[] = Array.from({ length: 15 }, (_, i) => {
    const mid = 100 + i;
    return {
      time: 1_700_000_000 + i * 3600,
      open: mid,
      high: mid + 0.5,
      low: mid - 0.5,
      close: mid,
      volume: 100,
    };
  });
  const fisherSpec = INDICATORS.find(s => s.id === 'fisher')!;
  const res = computeIndicator(bars, createStudyInstance(fisherSpec), { interval: '1h', stock: false });
  const expectedFirst = 0.5 * Math.log((1 + 0.33) / (1 - 0.33));
  assert.ok(Math.abs(res.plots.value[8]! - expectedFirst) < 1e-9);
  assert.equal(res.plots.trigger[8], null);
  assert.ok(Math.abs(res.plots.trigger[9]! - res.plots.value[8]!) < 1e-9);
});

test('Historical Volatility (HV) scales properly across intraday and daily intervals', () => {
  const bars = makeBars(40);
  const hvSpec = INDICATORS.find(s => s.id === 'hv')!;
  const inst = createStudyInstance(hvSpec);
  const dailyCrypto = computeIndicator(bars, inst, { interval: '1d', stock: false }).plots.value.at(-1)!;
  const hourlyCrypto = computeIndicator(bars, inst, { interval: '1h', stock: false }).plots.value.at(-1)!;
  assert.ok(Math.abs(hourlyCrypto / dailyCrypto - Math.sqrt(24)) < 1e-6);

  const dailyStock = computeIndicator(bars, inst, { interval: '1d', stock: true }).plots.value.at(-1)!;
  const hourlyStock = computeIndicator(bars, inst, { interval: '1h', stock: true }).plots.value.at(-1)!;
  assert.ok(Math.abs(hourlyStock / dailyStock - Math.sqrt(6.5)) < 1e-6);
});

test('StudyComputeCache returns identical references on cache hit and evicts removed studies', () => {
  const cache = new StudyComputeCache();
  const bars = makeBars(60);
  const rsi = createStudyInstance(INDICATORS.find(s => s.id === 'rsi')!, { id: 'r1' });
  const bb = createStudyInstance(INDICATORS.find(s => s.id === 'bb')!, { id: 'b1' });
  const ctx = { interval: '1h' as const, stock: false, vwapTimeZone: 'UTC' };

  const first = cache.computeAll(bars, [rsi, bb], ctx);
  const second = cache.computeAll(bars, [rsi, bb], ctx);
  assert.equal(first.get('r1'), second.get('r1'));
  assert.equal(first.get('b1'), second.get('b1'));

  const modifiedRsi = { ...rsi, inputs: { ...rsi.inputs, length: 7 } };
  const third = cache.computeAll(bars, [modifiedRsi], ctx);
  assert.notEqual(third.get('r1'), first.get('r1'));
  assert.equal(third.has('b1'), false);
});

test('ADX warmup alignment keeps +DI, -DI, and ADX strictly within [0, 100]', () => {
  const start = 1_700_000_000;
  const bars: Bar[] = Array.from({ length: 30 }, (_, i) => {
    if (i === 0) return { time: start, open: 100, high: 100, low: 100, close: 100, volume: 10 };
    if (i === 1) return { time: start + 3600, open: 100, high: 110, low: 100, close: 110, volume: 10 };
    return { time: start + i * 3600, open: 110, high: 110, low: 110, close: 110, volume: 10 };
  });
  const adx = computeIndicator(bars, createStudyInstance(INDICATOR_MAP.adx), { interval: '1h', stock: false });
  for (const key of ['plusDI', 'minusDI', 'adx'] as const) {
    for (const v of adx.plots[key]) {
      if (v !== null) {
        assert.ok(v >= 0 && v <= 100 + 1e-9, `${key} out of [0,100]: ${v}`);
      }
    }
  }
  assert.equal(adx.plots.plusDI[13], null);
  assert.ok(adx.plots.plusDI[14]! <= 100);
});

test('Parabolic SAR handles bar 1 reversal, outside-bar clamping, and start > maximum', () => {
  const start = 1_700_000_000;
  // Bar 0: 95..100 c=96; Bar 1: c=97 (up=true from close) but low=90 < bar0.low=95 -> bar-1 reversal
  const bar1Flip: Bar[] = [
    { time: start, open: 98, high: 100, low: 95, close: 96, volume: 10 },
    { time: start + 3600, open: 96, high: 102, low: 90, close: 97, volume: 10 },
    { time: start + 7200, open: 95, high: 96, low: 88, close: 90, volume: 10 },
  ];
  const resFlip = computeIndicator(bar1Flip, createStudyInstance(INDICATOR_MAP.psar), { interval: '1h', stock: false });
  assert.equal(resFlip.dirs!.value[1], -1);
  assert.equal(resFlip.plots.value[1], 102);

  // Outside reversal bar: ep stays below bar[i].high on bear flip -> SAR clamped to max(ep, high[i], high[i-1])
  const engulf: Bar[] = [
    { time: start, open: 100, high: 102, low: 98, close: 101, volume: 10 },
    { time: start + 3600, open: 101, high: 103, low: 99, close: 102, volume: 10 },
    { time: start + 7200, open: 102, high: 108, low: 95, close: 96, volume: 10 },
  ];
  const resEngulf = computeIndicator(engulf, createStudyInstance(INDICATOR_MAP.psar), { interval: '1h', stock: false });
  assert.equal(resEngulf.dirs!.value[2], -1);
  assert.ok(resEngulf.plots.value[2]! >= 108);

  // start > maximum should clamp af <= maximum without throwing or inverting
  const weird = createStudyInstance(INDICATOR_MAP.psar, { inputs: { start: 0.5, increment: 0.02, maximum: 0.05 } });
  const resWeird = computeIndicator(makeBars(10), weird, { interval: '1h', stock: false });
  assert.ok(resWeird.plots.value.slice(1).every(v => v !== null && Number.isFinite(v)));
});

test('KVO fixes Volume Force parentheses and preserves flat-bar trend; EOM survives dojis; OBV survives null volume', () => {
  const start = 1_700_000_000;
  // Bar 0 flat (prevDm = 0), Bar 1 breakout (dm = 4, cm = dm -> |2*(dm/cm) - 1| = 1 -> non-zero VF!)
  // Bar 2 flat HLC (106 + 98 + 103 = 307 === prevHlc 104 + 100 + 103) with higher vol & dm=8 -> trend stays +1 and kvo[2] > 0!
  const kvoBars: Bar[] = Array.from({ length: 65 }, (_, i) => {
    if (i === 0) return { time: start, open: 100, high: 100, low: 100, close: 100, volume: 1000 };
    if (i === 1) return { time: start + 3600, open: 100, high: 104, low: 100, close: 103, volume: 1000 };
    if (i === 2) return { time: start + 7200, open: 103, high: 106, low: 98, close: 103, volume: 5000 };
    const p = 103 + i;
    return { time: start + i * 3600, open: p, high: p + 2, low: p - 1, close: p + 1, volume: 1000 };
  });
  const kvo = computeIndicator(kvoBars, createStudyInstance(INDICATOR_MAP.kvo, {
    inputs: { fastLength: 2, slowLength: 4, signalLength: 2 },
  }), { interval: '1h', stock: false });
  assert.equal(kvo.plots.value[1], 0); // first non-null VF seeds both EMAs identically
  assert.ok(kvo.plots.value[2]! > 0, `expected positive KVO preserved on flat-HLC bar 2 (vf[1]=100k, vf[2]=166.7k), got ${kvo.plots.value[2]}`);

  // EOM: inserting a doji (high === low) must NOT null out 14 subsequent bars
  const eomBars = makeBars(30);
  eomBars[20] = { ...eomBars[20], open: 105, high: 105, low: 105, close: 105 };
  const eom = computeIndicator(eomBars, createStudyInstance(INDICATOR_MAP.eom), { interval: '1h', stock: false });
  for (let i = 20; i < 30; i++) {
    assert.ok(eom.plots.value[i] !== null && Number.isFinite(eom.plots.value[i]!), `EOM blackout at bar ${i}`);
  }

  // OBV: mid-series null volume must NOT reset accumulator to 0
  const obvBars: Bar[] = [
    { time: start, open: 10, high: 11, low: 9, close: 10, volume: 100 },
    { time: start + 3600, open: 10, high: 12, low: 10, close: 12, volume: 200 },
    { time: start + 7200, open: 12, high: 13, low: 11, close: 11, volume: null },
    { time: start + 10800, open: 11, high: 14, low: 11, close: 14, volume: 50 },
  ];
  const obv = computeIndicator(obvBars, createStudyInstance(INDICATOR_MAP.obv), { interval: '1h', stock: false });
  assert.equal(obv.plots.value[0], 0);
  assert.equal(obv.plots.value[1], 200);
  assert.equal(obv.plots.value[2], null);
  assert.equal(obv.plots.value[3], 250);
});

test('VWAP uses numerically stable Welford variance, respects timezones/anchors, and handles invalid zones', () => {
  // Large price (~100,000) with symmetric +-1 spread should yield std === 1.0 accurately
  const midnightUtc = 1_704_067_200; // 2024-01-01T00:00:00Z (Monday)
  const btcBars: Bar[] = [
    { time: midnightUtc, open: 100000, high: 100000, low: 99997, close: 100000, volume: 10 }, // tp=99999
    { time: midnightUtc + 3600, open: 100000, high: 100003, low: 100000, close: 100000, volume: 10 }, // tp=100001
  ];
  const vwapRes = computeIndicator(btcBars, createStudyInstance(INDICATOR_MAP.vwap), {
    interval: '1h', stock: false, vwapTimeZone: 'UTC',
  });
  assert.ok(Math.abs(vwapRes.plots.vwap[1]! - 100000) < 1e-6);
  assert.ok(Math.abs((vwapRes.plots.upper[1]! - vwapRes.plots.vwap[1]!) - 1) < 1e-6);

  // Week anchor must NOT treat mid-week midnight (Wednesday) as complete start of crypto week
  const wedMidnight = midnightUtc + 2 * 86400;
  const weekInst = createStudyInstance(INDICATOR_MAP.vwap, { inputs: { anchor: 'week' } });
  const midWeek = computeIndicator([
    { time: wedMidnight, open: 10, high: 11, low: 9, close: 10, volume: 5 },
  ], weekInst, { interval: '1h', stock: false, vwapTimeZone: 'UTC' });
  assert.equal(midWeek.plots.vwap[0], null);

  // Invalid timezone must fall back to UTC instead of throwing RangeError
  const fallback = computeIndicator(btcBars, createStudyInstance(INDICATOR_MAP.vwap), {
    interval: '1h', stock: false, vwapTimeZone: 'Invalid/Zone',
  });
  assert.ok(Number.isFinite(fallback.plots.vwap[1]!));
});

test('Ichimoku & Alligator emit forward projections and Pivot Points adapt anchor to 1d/1w intervals', () => {
  const bars = makeBars(80, 1_704_067_200, 86400);
  const ichi = computeIndicator(bars, createStudyInstance(INDICATOR_MAP.ichimoku), { interval: '1d', stock: false });
  assert.equal(ichi.future?.spanA?.length, 25);
  assert.equal(ichi.future?.spanB?.length, 25);
  assert.ok(ichi.future!.spanA[0].time > bars.at(-1)!.time);

  const gator = computeIndicator(bars, createStudyInstance(INDICATOR_MAP.alligator), { interval: '1d', stock: false });
  assert.equal(gator.future?.jaw?.length, 8);
  assert.equal(gator.future?.teeth?.length, 5);
  assert.equal(gator.future?.lips?.length, 3);

  const pivotsDaily = computeIndicator(bars, createStudyInstance(INDICATOR_MAP.pivotPoints), {
    interval: '1d', stock: false, vwapTimeZone: 'UTC',
  });
  // First month has 31 days; February begins at index 31 -> pivots must be non-null by day 31 & constant across month
  assert.equal(pivotsDaily.plots.p[0], null);
  assert.ok(pivotsDaily.plots.p[31] !== null && pivotsDaily.plots.p[31] === pivotsDaily.plots.p[35]);
});

test('SMA resists 1e15 spike cancellation, HV uses ddof=1 & sessionHours, SMI plots oscillator, and math/catalog sanitize inputs', () => {
  // 1e15 spike entering and exiting SMA must leave zero residual
  const spikeSeries = [1e15, 1, 1, 1, 1, 1];
  const s3 = sma(spikeSeries, 3);
  assert.equal(s3[3], 1);
  assert.equal(s3[5], 1);
  assert.equal(sma([1, 2, 3], Number.NaN)[0], 1);

  // RollingStd ddof=1 and HV Europe/Istanbul 8h / custom sessionHours=16
  assert.ok(Math.abs(rollingStd([2, 4, 6], 3, 1)[2]! - 2) < 1e-12);
  const bars = makeBars(30);
  const hvInst = createStudyInstance(INDICATOR_MAP.hv, { inputs: { length: 10 } });
  const hvDay = computeIndicator(bars, hvInst, { interval: '1d', stock: true, vwapTimeZone: 'Europe/Istanbul' }).plots.value.at(-1)!;
  const hvBist1h = computeIndicator(bars, hvInst, { interval: '1h', stock: true, vwapTimeZone: 'Europe/Istanbul' }).plots.value.at(-1)!;
  assert.ok(Math.abs(hvBist1h / hvDay - Math.sqrt(8)) < 1e-6);
  const hvExt = computeIndicator(bars, hvInst, { interval: '1h', stock: true, sessionHours: 16 }).plots.value.at(-1)!;
  assert.ok(Math.abs(hvExt / hvDay - 4) < 1e-6);

  // SMIO oscillator: value === smi - signal
  const smio = computeIndicator(makeBars(50), createStudyInstance(INDICATOR_MAP.smi), { interval: '1h', stock: false });
  assert.ok(Math.abs(smio.plots.value.at(-1)! - (smio.plots.smi.at(-1)! - smio.plots.signal.at(-1)!)) < 1e-12);

  // ALMA extreme sigma & hexToRgba NaN alpha & createStudyInstance plotColors & caption
  assert.ok(alma([1, 2, 3, 4, 5], 5, 0.85, 1e6).every(v => v === null || Number.isFinite(v)));
  assert.equal(hexToRgba('#2962ff', Number.NaN), 'rgba(41, 98, 255, 1)');
  const macdInst = createStudyInstance(INDICATOR_MAP.macd, { plotColors: { hist: '#123456' } });
  assert.equal(macdInst.plots.hist.color, '#123456');
  const cciDefault = createStudyInstance(INDICATOR_MAP.cci);
  assert.equal(formatInstanceCaption(INDICATOR_MAP.cci, cciDefault), 'CCI 20 100 -100');
  const cciClose = createStudyInstance(INDICATOR_MAP.cci, { inputs: { source: 'close' } });
  assert.equal(formatInstanceCaption(INDICATOR_MAP.cci, cciClose), 'CCI 20 close 100 -100');

  // normalizeStudies clamps extreme/malicious persisted inputs
  const normalized = normalizeStudies([
    {
      id: 'bb-bad',
      type: 'bb',
      visible: 'yes',
      inputs: { length: 999999, mult: -10, source: 'bogus' },
      plots: { basis: { color: 'not-hex', width: 99, lineStyle: 'zigzag' } },
      fill: { opacity: 5 },
    },
    {
      id: 'rsi-clamped',
      type: 'rsi',
      inputs: { upper: 20, lower: 80 },
    },
    {
      id: 'cci-swapped',
      type: 'cci',
      inputs: { upper: -50, lower: 50 },
    },
  ]);
  assert.equal(normalized.length, 3);
  assert.equal(normalized[0].inputs.length, 500);
  assert.equal(normalized[0].inputs.mult, 0.1);
  assert.equal(normalized[0].inputs.source, 'close');
  assert.equal(normalized[0].plots.basis.width, 1);
  assert.equal(normalized[0].plots.basis.lineStyle, 'solid');
  assert.equal(normalized[0].fill!.opacity, 1);
  assert.equal(normalized[1].inputs.upper, 50);
  assert.equal(normalized[1].inputs.lower, 50);
  assert.equal(normalized[2].inputs.upper, 100);
  assert.equal(normalized[2].inputs.lower, -100);
});

test('golden formula bounds & identities hold across remaining indicators and Polars reference equations', () => {
  const bars = makeBars(90);
  const ctx = { interval: '1h' as const, stock: false, vwapTimeZone: 'UTC' };
  const lsmaBars: Bar[] = Array.from({ length: 30 }, (_, i) => ({
    time: 1_700_000_000 + i * 3600,
    open: 50 + 2 * i,
    high: 51 + 2 * i,
    low: 49 + 2 * i,
    close: 50 + 2 * i,
    volume: 100,
  }));
  const lsmaRes = computeIndicator(lsmaBars, createStudyInstance(INDICATOR_MAP.lsma, { inputs: { length: 10 } }), ctx);
  assert.ok(Math.abs(lsmaRes.plots.value.at(-1)! - lsmaBars.at(-1)!.close) < 1e-9);

  // Verify bounded oscillators
  for (const [id, minV, maxV] of [
    ['stoch', 0, 100],
    ['stochRsi', 0, 100],
    ['mfi', 0, 100],
    ['willr', -100, 0],
    ['chop', 0, 100],
    ['uo', 0, 100],
    ['cmo', -100, 100],
    ['tsi', -100, 100],
    ['aroon', 0, 100],
    ['bop', -1, 1],
    ['cmf', -1, 1],
    ['rvi', -1.0001, 1.0001],
  ] as const) {
    const res = computeIndicator(bars, createStudyInstance(INDICATOR_MAP[id]), ctx);
    for (const arr of Object.values(res.plots)) {
      for (const v of arr) {
        if (v !== null) assert.ok(v >= minV - 1e-9 && v <= maxV + 1e-9, `${id} out of [${minV}, ${maxV}]: ${v}`);
      }
    }
  }

  // Exact structural identities: BB symmetry, MACD diff, Polars SMA/EMA/RSI/BB parity
  const closes = bars.map(b => b.close);
  const bb = computeIndicator(bars, createStudyInstance(INDICATOR_MAP.bb), ctx);
  const lastStd = rollingStd(closes, 20, 0).at(-1)!;
  assert.ok(Math.abs((bb.plots.upper.at(-1)! - bb.plots.basis.at(-1)!) - 2 * lastStd) < 1e-9);
  assert.ok(Math.abs(bb.plots.basis.at(-1)! - sma(closes, 20).at(-1)!) < 1e-9);

  const kc = computeIndicator(bars, createStudyInstance(INDICATOR_MAP.kc, { inputs: { useEma: false } }), ctx);
  assert.ok(Math.abs(kc.plots.basis.at(-1)! - sma(closes, 20).at(-1)!) < 1e-9);

  const dc = computeIndicator(bars, createStudyInstance(INDICATOR_MAP.dc), ctx);
  assert.ok(Math.abs(dc.plots.basis.at(-1)! - (dc.plots.upper.at(-1)! + dc.plots.lower.at(-1)!) / 2) < 1e-9);

  const macd = computeIndicator(bars, createStudyInstance(INDICATOR_MAP.macd), ctx);
  assert.ok(Math.abs(macd.plots.macd.at(-1)! - (ema(closes, 12).at(-1)! - ema(closes, 26).at(-1)!)) < 1e-9);
  assert.ok(Math.abs(macd.plots.hist.at(-1)! - (macd.plots.macd.at(-1)! - macd.plots.signal.at(-1)!)) < 1e-9);

  // Spot-check all remaining catalog studies produce finite last values on 90-bar series
  const checked = new Set<string>();
  for (const spec of INDICATORS) {
    const res = computeIndicator(bars, createStudyInstance(spec), ctx);
    const firstPlot = res.plots[spec.plots[0].key];
    if (spec.id !== 'pivotPoints') {
      assert.ok(firstPlot.at(-1) !== null && Number.isFinite(firstPlot.at(-1)!), `${spec.id} last value missing`);
    }
    checked.add(spec.id);
  }
  assert.equal(checked.size, 63);
});
