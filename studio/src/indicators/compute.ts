import { projectedChartTime } from '../chart-time';
import { seconds, type Bar, type Interval } from '../data';
import {
  alma, atr, dema, ema, extractSource, hma, lsma, ma, rma, roc, rollingHighest, rollingLowest,
  rollingStd, rsiValues, sma, tema, trueRange, vwma, wma,
} from './math';
import type { SourceType, StudyInstance } from './types';

export type FuturePoint = {
  time: number;
  value: number;
};

export type ComputedStudy = {
  plots: Record<string, (number | null)[]>;
  dirs?: Record<string, (1 | -1 | null)[]>;
  future?: Record<string, FuturePoint[]>;
};

export type ComputeContext = {
  vwapTimeZone?: string;
  interval: Interval;
  stock: boolean;
  futureSessions?: number[];
  sessionHours?: number;
};

type BarColumns = {
  closes: number[];
  highs: number[];
  lows: number[];
  volumes: (number | null)[];
};

function extractBarColumns(bars: readonly Bar[]): BarColumns {
  return {
    closes: bars.map(b => b.close),
    highs: bars.map(b => b.high),
    lows: bars.map(b => b.low),
    volumes: bars.map(b => (b.volume !== null && Number.isFinite(b.volume) && b.volume >= 0 ? b.volume : null)),
  };
}

const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : fallback);
const src = (v: unknown, fallback: SourceType = 'close') => str(v, fallback) as SourceType;

function nulls(n: number): (number | null)[] {
  return new Array(n).fill(null);
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function resolveTimeZone(timeZone?: string): string {
  const candidate = timeZone?.trim() || 'UTC';
  if (dtfCache.has(candidate)) return candidate;
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: candidate,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
    });
    dtfCache.set(candidate, fmt);
    return candidate;
  } catch {
    if (!dtfCache.has('UTC')) {
      dtfCache.set('UTC', new Intl.DateTimeFormat('en-CA', {
        timeZone: 'UTC',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        weekday: 'short',
      }));
    }
    return 'UTC';
  }
}

const WEEKDAY_OFFSET: Record<string, number> = {
  Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6,
};

function datePartsInZone(epochSec: number, tz: string): { year: number; month: number; day: number; dow: number } {
  const fmt = dtfCache.get(tz)!;
  const parts = fmt.formatToParts(epochSec * 1000);
  let year = 1970, month = 1, day = 1, dow = 0;
  for (const part of parts) {
    if (part.type === 'year') year = Number(part.value);
    else if (part.type === 'month') month = Number(part.value);
    else if (part.type === 'day') day = Number(part.value);
    else if (part.type === 'weekday') dow = WEEKDAY_OFFSET[part.value] ?? 0;
  }
  return { year, month, day, dow };
}

function sessionBuckets(bars: readonly Bar[], anchor: string, timeZone = 'UTC'): string[] {
  const tz = resolveTimeZone(timeZone);
  if (anchor === 'year') {
    return bars.map(b => String(datePartsInZone(b.time, tz).year));
  }
  if (anchor === 'month') {
    return bars.map(b => {
      const p = datePartsInZone(b.time, tz);
      return `${p.year}-${String(p.month).padStart(2, '0')}`;
    });
  }
  if (anchor === 'week') {
    return bars.map(b => {
      const p = datePartsInZone(b.time, tz);
      const mon = new Date(Date.UTC(p.year, p.month - 1, p.day - p.dow));
      return `${mon.getUTCFullYear()}-${String(mon.getUTCMonth() + 1).padStart(2, '0')}-${String(mon.getUTCDate()).padStart(2, '0')}`;
    });
  }
  return bars.map(b => {
    const p = datePartsInZone(b.time, tz);
    return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  });
}

function isCryptoUtcBoundary(epochSec: number, anchor: string): boolean {
  if (anchor === 'week') {
    // Unix epoch 1970-01-01 was Thursday; +4 days anchors Monday 00:00 UTC.
    const shifted = epochSec - 4 * 86400;
    return ((shifted % 604800) + 604800) % 604800 === 0;
  }
  if (anchor === 'month') {
    if (((epochSec % 86400) + 86400) % 86400 !== 0) return false;
    return new Date(epochSec * 1000).getUTCDate() === 1;
  }
  return ((epochSec % 86400) + 86400) % 86400 === 0;
}

function projectTail(
  values: readonly (number | null)[],
  bars: readonly Bar[],
  offset: number,
  ctx: ComputeContext,
): FuturePoint[] {
  const n = bars.length;
  if (n === 0 || offset <= 0) return [];
  const anchor = bars[n - 1].time;
  const out: FuturePoint[] = [];
  for (let k = 1; k <= offset; k++) {
    const idx = n - offset - 1 + k;
    if (idx < 0 || idx >= n) continue;
    const v = values[idx];
    if (v === null || !Number.isFinite(v)) continue;
    out.push({
      time: projectedChartTime(anchor, k, ctx.interval, ctx.stock, ctx.futureSessions),
      value: v,
    });
  }
  return out;
}

function defaultSessionHours(tz: string): number {
  if (tz === 'Europe/Istanbul') return 8;
  if (tz === 'Europe/London') return 8.5;
  if (tz === 'Asia/Tokyo') return 5;
  return 6.5;
}

export function computeIndicator(
  bars: readonly Bar[],
  instance: StudyInstance,
  ctx: ComputeContext,
  cols?: BarColumns,
): ComputedStudy {
  const n = bars.length;
  const inp = instance.inputs;
  const { closes, highs, lows, volumes } = cols ?? extractBarColumns(bars);

  switch (instance.type) {
    // ── Moving Averages ──
    case 'sma': return { plots: { value: sma(extractSource(bars, src(inp.source)), num(inp.length, 20)) } };
    case 'ema': return { plots: { value: ema(extractSource(bars, src(inp.source)), num(inp.length, 20)) } };
    case 'wma': return { plots: { value: wma(extractSource(bars, src(inp.source)), num(inp.length, 20)) } };
    case 'rma': return { plots: { value: rma(extractSource(bars, src(inp.source)), num(inp.length, 14)) } };
    case 'hma': return { plots: { value: hma(extractSource(bars, src(inp.source)), num(inp.length, 9)) } };
    case 'dema': return { plots: { value: dema(extractSource(bars, src(inp.source)), num(inp.length, 9)) } };
    case 'tema': return { plots: { value: tema(extractSource(bars, src(inp.source)), num(inp.length, 9)) } };
    case 'vwma': return { plots: { value: vwma(extractSource(bars, src(inp.source)), volumes, num(inp.length, 20)) } };
    case 'alma': return {
      plots: { value: alma(extractSource(bars, src(inp.source)), num(inp.length, 9), num(inp.offset, 0.85), num(inp.sigma, 6)) },
    };
    case 'lsma': return { plots: { value: lsma(extractSource(bars, src(inp.source)), num(inp.length, 25)) } };

    // ── Trend & Channels ──
    case 'supertrend': {
      const atrVals = atr(bars, num(inp.atrLength, 10), 'RMA');
      const factor = num(inp.factor, 3);
      const out = nulls(n);
      const dirArr: (1 | -1 | null)[] = new Array(n).fill(null);
      let prevUpper = 0;
      let prevLower = 0;
      let dir: 1 | -1 = 1;
      let started = false;
      for (let i = 0; i < n; i++) {
        const a = atrVals[i];
        if (a === null) continue;
        const hl2 = (bars[i].high + bars[i].low) / 2;
        const basicUpper = hl2 + factor * a;
        const basicLower = hl2 - factor * a;
        if (!started) {
          prevUpper = basicUpper;
          prevLower = basicLower;
          dir = bars[i].close >= hl2 ? 1 : -1;
          started = true;
        } else {
          const prevClose = bars[i - 1].close;
          const finalUpper = basicUpper < prevUpper || prevClose > prevUpper ? basicUpper : prevUpper;
          const finalLower = basicLower > prevLower || prevClose < prevLower ? basicLower : prevLower;
          if (dir === 1 && bars[i].close < finalLower) dir = -1;
          else if (dir === -1 && bars[i].close > finalUpper) dir = 1;
          prevUpper = finalUpper;
          prevLower = finalLower;
        }
        out[i] = dir === 1 ? prevLower : prevUpper;
        dirArr[i] = dir;
      }
      return { plots: { value: out }, dirs: { value: dirArr } };
    }

    case 'ichimoku': {
      const convLen = num(inp.conversionPeriods, 9);
      const baseLen = num(inp.basePeriods, 26);
      const spanBLen = num(inp.laggingSpan2Periods, 52);
      const disp = Math.max(0, Math.round(num(inp.displacement, 26)) - 1);

      const donchianMid = (len: number) => {
        const hi = rollingHighest(highs, len);
        const lo = rollingLowest(lows, len);
        return hi.map((h, i) => (h !== null && lo[i] !== null ? (h + lo[i]!) / 2 : null));
      };
      const conversion = donchianMid(convLen);
      const base = donchianMid(baseLen);
      const leadB = donchianMid(spanBLen);
      const leadA = conversion.map((c, i) => (c !== null && base[i] !== null ? (c + base[i]!) / 2 : null));

      const spanA = nulls(n);
      const spanB = nulls(n);
      const chikou = nulls(n);
      for (let i = 0; i < n; i++) {
        if (i - disp >= 0) {
          spanA[i] = leadA[i - disp];
          spanB[i] = leadB[i - disp];
        }
        if (i + disp < n) chikou[i] = closes[i + disp];
      }
      const futureSpanA = projectTail(leadA, bars, disp, ctx);
      const futureSpanB = projectTail(leadB, bars, disp, ctx);
      const future = (futureSpanA.length || futureSpanB.length)
        ? { ...(futureSpanA.length ? { spanA: futureSpanA } : {}), ...(futureSpanB.length ? { spanB: futureSpanB } : {}) }
        : undefined;
      return { plots: { conversion, base, chikou, spanA, spanB }, ...(future ? { future } : {}) };
    }

    case 'psar': {
      const rawStart = num(inp.start, 0.02);
      const inc = Math.max(0, num(inp.increment, 0.02));
      const maxAf = Math.max(0.0001, num(inp.maximum, 0.2));
      const start = Math.min(Math.max(0.0001, rawStart), maxAf);
      const out = nulls(n);
      const dirArr: (1 | -1 | null)[] = new Array(n).fill(null);
      if (n >= 2) {
        let up = bars[1].close >= bars[0].close;
        let af = start;
        let ep = up ? bars[1].high : bars[1].low;
        let sar = up ? bars[0].low : bars[0].high;
        if (up) {
          if (bars[1].low <= sar) {
            up = false;
            sar = Math.max(bars[0].high, bars[1].high);
            ep = bars[1].low;
            af = start;
          } else if (bars[1].high > bars[0].high) {
            af = Math.min(maxAf, start + inc);
          }
        } else if (bars[1].high >= sar) {
          up = true;
          sar = Math.min(bars[0].low, bars[1].low);
          ep = bars[1].high;
          af = start;
        } else if (bars[1].low < bars[0].low) {
          af = Math.min(maxAf, start + inc);
        }
        out[1] = sar;
        dirArr[1] = up ? 1 : -1;
        for (let i = 2; i < n; i++) {
          sar = sar + af * (ep - sar);
          if (up) {
            sar = Math.min(sar, bars[i - 1].low, bars[i - 2].low);
            if (bars[i].low <= sar) {
              up = false;
              sar = Math.max(ep, bars[i].high, bars[i - 1].high);
              ep = bars[i].low;
              af = start;
            } else if (bars[i].high > ep) {
              ep = bars[i].high;
              af = Math.min(maxAf, af + inc);
            }
          } else {
            sar = Math.max(sar, bars[i - 1].high, bars[i - 2].high);
            if (bars[i].high >= sar) {
              up = true;
              sar = Math.min(ep, bars[i].low, bars[i - 1].low);
              ep = bars[i].high;
              af = start;
            } else if (bars[i].low < ep) {
              ep = bars[i].low;
              af = Math.min(maxAf, af + inc);
            }
          }
          out[i] = sar;
          dirArr[i] = up ? 1 : -1;
        }
      }
      return { plots: { value: out }, dirs: { value: dirArr } };
    }

    case 'alligator': {
      const hl2 = extractSource(bars, 'hl2');
      const shift = (arr: (number | null)[], offset: number) =>
        arr.map((_, i) => (i - offset >= 0 ? arr[i - offset] : null));
      const rawJaw = rma(hl2, num(inp.jawLength, 13));
      const rawTeeth = rma(hl2, num(inp.teethLength, 8));
      const rawLips = rma(hl2, num(inp.lipsLength, 5));
      const fJaw = projectTail(rawJaw, bars, 8, ctx);
      const fTeeth = projectTail(rawTeeth, bars, 5, ctx);
      const fLips = projectTail(rawLips, bars, 3, ctx);
      const future = (fJaw.length || fTeeth.length || fLips.length)
        ? {
          ...(fJaw.length ? { jaw: fJaw } : {}),
          ...(fTeeth.length ? { teeth: fTeeth } : {}),
          ...(fLips.length ? { lips: fLips } : {}),
        }
        : undefined;
      return {
        plots: {
          jaw: shift(rawJaw, 8),
          teeth: shift(rawTeeth, 5),
          lips: shift(rawLips, 3),
        },
        ...(future ? { future } : {}),
      };
    }

    case 'pivotPoints': {
      const anchor = ctx.interval === '1w' ? 'year' : ctx.interval === '1d' ? 'month' : 'day';
      const keys = sessionBuckets(bars, anchor, ctx.vwapTimeZone || 'UTC');
      const p = nulls(n), r1 = nulls(n), s1 = nulls(n), r2 = nulls(n), s2 = nulls(n);
      const showSR2 = bool(inp.showSR2, true);
      let prevHi = -Infinity, prevLo = Infinity, prevCl = 0, hasPrev = false;
      let curHi = -Infinity, curLo = Infinity, curCl = 0;
      let curSession = '';
      let active: { p: number; r1: number; s1: number; r2: number; s2: number } | null = null;
      for (let i = 0; i < n; i++) {
        if (keys[i] !== curSession) {
          if (curSession !== '') {
            prevHi = curHi; prevLo = curLo; prevCl = curCl; hasPrev = true;
            const pv = (prevHi + prevLo + prevCl) / 3;
            const range = prevHi - prevLo;
            active = { p: pv, r1: 2 * pv - prevLo, s1: 2 * pv - prevHi, r2: pv + range, s2: pv - range };
          }
          curSession = keys[i];
          curHi = bars[i].high;
          curLo = bars[i].low;
          curCl = bars[i].close;
        } else {
          curHi = Math.max(curHi, bars[i].high);
          curLo = Math.min(curLo, bars[i].low);
          curCl = bars[i].close;
        }
        if (hasPrev && active) {
          p[i] = active.p;
          r1[i] = active.r1;
          s1[i] = active.s1;
          if (showSR2) {
            r2[i] = active.r2;
            s2[i] = active.s2;
          }
        }
      }
      return { plots: { p, r1, s1, r2, s2 } };
    }

    case 'vwap': {
      const anchor = str(inp.anchor, 'day');
      const showBands = bool(inp.showBands, true);
      const mult = num(inp.mult, 1);
      const tz = resolveTimeZone(ctx.vwapTimeZone);
      const keys = sessionBuckets(bars, anchor, tz);
      const vwap = nulls(n), upper = nulls(n), lower = nulls(n);
      let session = '';
      let mean = 0, m2 = 0, vol = 0;
      let complete = true;
      for (let i = 0; i < n; i++) {
        if (keys[i] !== session) {
          complete = session !== '' || (tz === 'UTC' && !ctx.stock ? isCryptoUtcBoundary(bars[i].time, anchor) : true);
          session = keys[i];
          mean = 0; m2 = 0; vol = 0;
        }
        const v = volumes[i];
        if (v === null) { complete = false; continue; }
        if (!complete) continue;
        const tp = (bars[i].high + bars[i].low + bars[i].close) / 3;
        if (!Number.isFinite(tp)) { complete = false; continue; }
        const nextVol = vol + v;
        if (nextVol > 0) {
          // Weighted Welford update preserves band variance precision at large asset prices.
          const delta = tp - mean;
          mean += (v / nextVol) * delta;
          m2 += v * delta * (tp - mean);
          vol = nextVol;
          const std = Math.sqrt(Math.max(0, m2 / vol));
          vwap[i] = mean;
          if (showBands) {
            upper[i] = mean + mult * std;
            lower[i] = mean - mult * std;
          }
        }
      }
      return { plots: { vwap, upper, lower } };
    }

    // ── Volatility & Bands ──
    case 'bb': {
      const len = num(inp.length, 20);
      const mult = num(inp.mult, 2);
      const s = extractSource(bars, src(inp.source));
      const basis = sma(s, len);
      const std = rollingStd(s, len);
      return {
        plots: {
          basis,
          upper: basis.map((b, i) => (b !== null && std[i] !== null ? b + mult * std[i]! : null)),
          lower: basis.map((b, i) => (b !== null && std[i] !== null ? b - mult * std[i]! : null)),
        },
      };
    }

    case 'kc': {
      const len = num(inp.length, 20);
      const mult = num(inp.mult, 2);
      const s = extractSource(bars, src(inp.source));
      const basis = bool(inp.useEma, true) ? ema(s, len) : sma(s, len);
      const a = atr(bars, num(inp.atrLength, 10), 'RMA');
      return {
        plots: {
          basis,
          upper: basis.map((b, i) => (b !== null && a[i] !== null ? b + mult * a[i]! : null)),
          lower: basis.map((b, i) => (b !== null && a[i] !== null ? b - mult * a[i]! : null)),
        },
      };
    }

    case 'dc': {
      const len = num(inp.length, 20);
      const upper = rollingHighest(highs, len);
      const lower = rollingLowest(lows, len);
      const basis = upper.map((u, i) => (u !== null && lower[i] !== null ? (u + lower[i]!) / 2 : null));
      return { plots: { basis, upper, lower } };
    }

    case 'envelopes': {
      const len = num(inp.length, 20);
      const pct = num(inp.percent, 5) / 100;
      const s = extractSource(bars, src(inp.source));
      const basis = bool(inp.useEma, false) ? ema(s, len) : sma(s, len);
      return {
        plots: {
          basis,
          upper: basis.map(b => (b !== null ? b * (1 + pct) : null)),
          lower: basis.map(b => (b !== null ? b * (1 - pct) : null)),
        },
      };
    }

    case 'bbw': {
      const len = num(inp.length, 20);
      const mult = num(inp.mult, 2);
      const s = extractSource(bars, src(inp.source));
      const basis = sma(s, len);
      const std = rollingStd(s, len);
      return {
        plots: {
          value: basis.map((b, i) => (b !== null && b !== 0 && std[i] !== null ? (2 * mult * std[i]! / b) * 100 : null)),
        },
      };
    }

    case 'bbp': {
      const len = num(inp.length, 20);
      const mult = num(inp.mult, 2);
      const s = extractSource(bars, src(inp.source));
      const basis = sma(s, len);
      const std = rollingStd(s, len);
      return {
        plots: {
          value: basis.map((b, i) => {
            if (b === null || std[i] === null) return null;
            const upper = b + mult * std[i]!;
            const lower = b - mult * std[i]!;
            return upper === lower ? 0.5 : (s[i] - lower) / (upper - lower);
          }),
        },
      };
    }

    case 'atr': return { plots: { value: atr(bars, num(inp.length, 14), str(inp.smoothing, 'RMA')) } };

    case 'natr': {
      const a = atr(bars, num(inp.length, 14), 'RMA');
      return { plots: { value: a.map((v, i) => (v !== null && closes[i] > 0 ? (v / closes[i]) * 100 : null)) } };
    }

    case 'hv': {
      const len = Math.max(2, Math.round(num(inp.length, 10)));
      const logRet = closes.map((c, i) => (i > 0 && c > 0 && closes[i - 1] > 0 && Number.isFinite(c) && Number.isFinite(closes[i - 1])
        ? Math.log(c / closes[i - 1]) : null));
      const std = rollingStd(logRet, len, 1);
      const barSec = seconds[ctx.interval];
      const tz = resolveTimeZone(ctx.vwapTimeZone);
      const hours = ctx.sessionHours && Number.isFinite(ctx.sessionHours) && ctx.sessionHours > 0
        ? ctx.sessionHours : defaultSessionHours(tz);
      const barsPerYear = ctx.interval === '1w'
        ? 52
        : ctx.interval === '1d'
          ? (ctx.stock ? 252 : 365)
          : (ctx.stock ? 252 * hours * 3600 : 365 * 86400) / barSec;
      const annual = Math.sqrt(barsPerYear);
      return { plots: { value: std.map(v => (v !== null ? v * annual * 100 : null)) } };
    }

    case 'chop': {
      const len = Math.max(2, Math.round(num(inp.length, 14)));
      const tr = trueRange(bars);
      const hi = rollingHighest(highs, len);
      const lo = rollingLowest(lows, len);
      const out = nulls(n);
      const logLen = Math.log10(len);
      for (let i = len - 1; i < n; i++) {
        if (hi[i] === null || lo[i] === null) continue;
        let sumTr = 0;
        let ok = true;
        for (let j = i - len + 1; j <= i; j++) {
          if (!Number.isFinite(tr[j])) { ok = false; break; }
          sumTr += tr[j];
        }
        if (!ok) continue;
        const span = hi[i]! - lo[i]!;
        out[i] = span > 0 && sumTr > 0 ? (100 * Math.log10(sumTr / span)) / logLen : 50;
      }
      return { plots: { value: out } };
    }

    // ── Momentum & Oscillators ──
    case 'rsi': {
      const len = num(inp.length, 14);
      const s = extractSource(bars, src(inp.source));
      const rsi = rsiValues(s, len);
      const maType = str(inp.maType, 'SMA');
      const maLen = num(inp.maLength, 14);
      return { plots: { value: rsi, ma: ma(rsi, maLen, maType) } };
    }

    case 'macd': {
      const s = extractSource(bars, src(inp.source));
      const fast = ema(s, num(inp.fastLength, 12));
      const slow = ema(s, num(inp.slowLength, 26));
      const macdLine = fast.map((f, i) => (f !== null && slow[i] !== null ? f - slow[i]! : null));
      const signal = ema(macdLine, num(inp.signalLength, 9));
      const hist = macdLine.map((m, i) => (m !== null && signal[i] !== null ? m - signal[i]! : null));
      return { plots: { hist, macd: macdLine, signal } };
    }

    case 'stoch': {
      const kLen = num(inp.kLength, 14);
      const hi = rollingHighest(highs, kLen);
      const lo = rollingLowest(lows, kLen);
      const raw = closes.map((c, i) => {
        if (hi[i] === null || lo[i] === null) return null;
        return hi[i]! > lo[i]! ? (100 * (c - lo[i]!)) / (hi[i]! - lo[i]!) : 50;
      });
      const k = sma(raw, num(inp.kSmooth, 3));
      const d = sma(k, num(inp.dSmooth, 3));
      return { plots: { value: k, d } };
    }

    case 'stochRsi': {
      const rsi = rsiValues(extractSource(bars, src(inp.source)), num(inp.rsiLength, 14));
      const sLen = num(inp.stochLength, 14);
      const hi = rollingHighest(rsi, sLen);
      const lo = rollingLowest(rsi, sLen);
      const raw = rsi.map((r, i) => {
        if (r === null || hi[i] === null || lo[i] === null) return null;
        return hi[i]! > lo[i]! ? (100 * (r - lo[i]!)) / (hi[i]! - lo[i]!) : 50;
      });
      const k = sma(raw, num(inp.kSmooth, 3));
      const d = sma(k, num(inp.dSmooth, 3));
      return { plots: { value: k, d } };
    }

    case 'cci': {
      const len = Math.max(1, Math.round(num(inp.length, 20)));
      const s = extractSource(bars, src(inp.source, 'hlc3'));
      const basis = sma(s, len);
      const out = nulls(n);
      for (let i = len - 1; i < n; i++) {
        if (basis[i] === null) continue;
        let dev = 0;
        for (let j = i - len + 1; j <= i; j++) dev += Math.abs(s[j] - basis[i]!);
        dev /= len;
        out[i] = dev === 0 ? 0 : (s[i] - basis[i]!) / (0.015 * dev);
      }
      return { plots: { value: out } };
    }

    case 'mfi': {
      const len = Math.max(1, Math.round(num(inp.length, 14)));
      const pos = nulls(n), neg = nulls(n);
      for (let i = 1; i < n; i++) {
        const v = volumes[i];
        if (v === null) continue;
        const tp = (bars[i].high + bars[i].low + bars[i].close) / 3;
        const prevTp = (bars[i - 1].high + bars[i - 1].low + bars[i - 1].close) / 3;
        const flow = tp * v;
        pos[i] = tp > prevTp ? flow : 0;
        neg[i] = tp < prevTp ? flow : 0;
      }
      const pSma = sma(pos, len);
      const nSma = sma(neg, len);
      const out = pSma.map((p, i) => {
        const ng = nSma[i];
        if (p === null || ng === null) return null;
        return ng === 0 ? (p === 0 ? 50 : 100) : 100 - 100 / (1 + p / ng);
      });
      return { plots: { value: out } };
    }

    case 'willr': {
      const len = num(inp.length, 14);
      const hi = rollingHighest(highs, len);
      const lo = rollingLowest(lows, len);
      return {
        plots: {
          value: closes.map((c, i) => (hi[i] !== null && lo[i] !== null
            ? (hi[i]! > lo[i]! ? (-100 * (hi[i]! - c)) / (hi[i]! - lo[i]!) : -50)
            : null)),
        },
      };
    }

    case 'adx': {
      const diLen = Math.max(1, Math.round(num(inp.diLength, 14)));
      const adxLen = Math.max(1, Math.round(num(inp.adxLength, 14)));
      const tr: (number | null)[] = trueRange(bars);
      if (tr.length > 0) tr[0] = null;
      const pdm = nulls(n), mdm = nulls(n);
      for (let i = 1; i < n; i++) {
        const up = bars[i].high - bars[i - 1].high;
        const dn = bars[i - 1].low - bars[i].low;
        pdm[i] = up > dn && up > 0 ? up : 0;
        mdm[i] = dn > up && dn > 0 ? dn : 0;
      }
      const sTr = rma(tr, diLen);
      const sPdm = rma(pdm, diLen);
      const sMdm = rma(mdm, diLen);
      const plusDI = sTr.map((t, i) => (t !== null && sPdm[i] !== null ? (t === 0 ? 0 : (100 * sPdm[i]!) / t) : null));
      const minusDI = sTr.map((t, i) => (t !== null && sMdm[i] !== null ? (t === 0 ? 0 : (100 * sMdm[i]!) / t) : null));
      const dx = plusDI.map((p, i) => {
        const m = minusDI[i];
        if (p === null || m === null) return null;
        return p + m === 0 ? 0 : (100 * Math.abs(p - m)) / (p + m);
      });
      return { plots: { adx: rma(dx, adxLen), plusDI, minusDI } };
    }

    case 'ao': {
      const hl2 = extractSource(bars, 'hl2');
      const f = sma(hl2, num(inp.fastLength, 5));
      const s = sma(hl2, num(inp.slowLength, 34));
      return { plots: { value: f.map((v, i) => (v !== null && s[i] !== null ? v - s[i]! : null)) } };
    }

    case 'ac': {
      const hl2 = extractSource(bars, 'hl2');
      const f = sma(hl2, num(inp.fastLength, 5));
      const s = sma(hl2, num(inp.slowLength, 34));
      const ao = f.map((v, i) => (v !== null && s[i] !== null ? v - s[i]! : null));
      const aoMa = sma(ao, num(inp.signalLength, 5));
      return { plots: { value: ao.map((v, i) => (v !== null && aoMa[i] !== null ? v - aoMa[i]! : null)) } };
    }

    case 'mom': {
      const len = Math.max(1, Math.round(num(inp.length, 10)));
      const s = extractSource(bars, src(inp.source));
      return {
        plots: {
          value: s.map((v, i) => (i >= len && Number.isFinite(v) && Number.isFinite(s[i - len]) ? v - s[i - len] : null)),
        },
      };
    }

    case 'roc': return { plots: { value: roc(extractSource(bars, src(inp.source)), num(inp.length, 9)) } };

    case 'uo': {
      const bp = bars.map((b, i) => {
        const tl = i > 0 ? Math.min(b.low, bars[i - 1].close) : b.low;
        return b.close - tl;
      });
      const tr = trueRange(bars);
      const ratio = (len: number) => {
        const bpS = sma(bp, len);
        const trS = sma(tr, len);
        return bpS.map((b, i) => (b !== null && trS[i] !== null && trS[i]! > 0 ? b / trS[i]! : null));
      };
      const a1 = ratio(num(inp.fastLength, 7));
      const a2 = ratio(num(inp.midLength, 14));
      const a3 = ratio(num(inp.slowLength, 28));
      return {
        plots: {
          value: a1.map((v1, i) => (v1 !== null && a2[i] !== null && a3[i] !== null
            ? (100 * (4 * v1 + 2 * a2[i]! + a3[i]!)) / 7 : null)),
        },
      };
    }

    case 'cmo': {
      const len = Math.max(1, Math.round(num(inp.length, 9)));
      const s = extractSource(bars, src(inp.source));
      const up = nulls(n), dn = nulls(n);
      for (let i = 1; i < n; i++) {
        const d = s[i] - s[i - 1];
        up[i] = d > 0 ? d : 0;
        dn[i] = d < 0 ? -d : 0;
      }
      const sUp = sma(up, len), sDn = sma(dn, len);
      return {
        plots: {
          value: sUp.map((u, i) => {
            const d = sDn[i];
            if (u === null || d === null) return null;
            return u + d === 0 ? 0 : (100 * (u - d)) / (u + d);
          }),
        },
      };
    }

    case 'tsi': {
      const mom = closes.map((c, i) => (i > 0 ? c - closes[i - 1] : null));
      const absMom = mom.map(m => (m !== null ? Math.abs(m) : null));
      const longLen = num(inp.longLength, 25);
      const shortLen = num(inp.shortLength, 13);
      const dsMom = ema(ema(mom, longLen), shortLen);
      const dsAbs = ema(ema(absMom, longLen), shortLen);
      const tsi = dsMom.map((m, i) => (m !== null && dsAbs[i] !== null && dsAbs[i]! !== 0 ? (100 * m) / dsAbs[i]! : null));
      return { plots: { value: tsi, signal: ema(tsi, num(inp.signalLength, 13)) } };
    }

    case 'trix': {
      const len = num(inp.length, 18);
      const e3 = ema(ema(ema(closes.map(c => (c > 0 ? Math.log(c) : null)), len), len), len);
      const trix = e3.map((v, i) => (i > 0 && v !== null && e3[i - 1] !== null ? (v - e3[i - 1]!) * 10000 : null));
      return { plots: { value: trix, signal: ema(trix, num(inp.signalLength, 9)) } };
    }

    case 'aroon': {
      const len = Math.max(1, Math.round(num(inp.length, 14)));
      const up = nulls(n), down = nulls(n);
      for (let i = len; i < n; i++) {
        let hiIdx = i - len, loIdx = i - len;
        for (let j = i - len + 1; j <= i; j++) {
          if (highs[j] >= highs[hiIdx]) hiIdx = j;
          if (lows[j] <= lows[loIdx]) loIdx = j;
        }
        up[i] = ((len - (i - hiIdx)) / len) * 100;
        down[i] = ((len - (i - loIdx)) / len) * 100;
      }
      return { plots: { up, down } };
    }

    case 'vortex': {
      const len = Math.max(1, Math.round(num(inp.length, 14)));
      const tr = trueRange(bars);
      const vmPlus = nulls(n), vmMinus = nulls(n);
      for (let i = 1; i < n; i++) {
        vmPlus[i] = Math.abs(bars[i].high - bars[i - 1].low);
        vmMinus[i] = Math.abs(bars[i].low - bars[i - 1].high);
      }
      const sTr = sma(tr, len), sP = sma(vmPlus, len), sM = sma(vmMinus, len);
      return {
        plots: {
          plus: sP.map((p, i) => (p !== null && sTr[i] !== null && sTr[i]! > 0 ? p / sTr[i]! : null)),
          minus: sM.map((m, i) => (m !== null && sTr[i] !== null && sTr[i]! > 0 ? m / sTr[i]! : null)),
        },
      };
    }

    case 'fisher': {
      const len = Math.max(2, Math.round(num(inp.length, 9)));
      const hl2 = extractSource(bars, 'hl2');
      const hi = rollingHighest(hl2, len);
      const lo = rollingLowest(hl2, len);
      const fish = nulls(n), trigger = nulls(n);
      let val = 0, prevFish = 0;
      for (let i = len - 1; i < n; i++) {
        if (hi[i] === null || lo[i] === null) continue;
        const norm = hi[i]! > lo[i]! ? 2 * ((hl2[i] - lo[i]!) / (hi[i]! - lo[i]!) - 0.5) : 0;
        val = Math.max(-0.999, Math.min(0.999, 0.33 * norm + 0.67 * val));
        const cur = 0.5 * Math.log((1 + val) / (1 - val)) + 0.5 * prevFish;
        trigger[i] = i > len - 1 ? prevFish : null;
        fish[i] = cur;
        prevFish = cur;
      }
      return { plots: { value: fish, trigger } };
    }

    case 'kst': {
      const r1 = sma(roc(closes, 10), 10);
      const r2 = sma(roc(closes, 15), 10);
      const r3 = sma(roc(closes, 20), 10);
      const r4 = sma(roc(closes, 30), 15);
      const value = r1.map((v1, i) => (v1 !== null && r2[i] !== null && r3[i] !== null && r4[i] !== null
        ? v1 + 2 * r2[i]! + 3 * r3[i]! + 4 * r4[i]! : null));
      return { plots: { value, signal: sma(value, num(inp.signalLength, 9)) } };
    }

    case 'dpo': {
      const len = Math.max(2, Math.round(num(inp.length, 21)));
      const basis = sma(closes, len);
      const shift = Math.floor(len / 2) + 1;
      return {
        plots: {
          value: closes.map((c, i) => (i >= shift && basis[i - shift] !== null ? c - basis[i - shift]! : null)),
        },
      };
    }

    case 'bop': {
      const raw = bars.map(b => {
        if (!Number.isFinite(b.high) || !Number.isFinite(b.low) || !Number.isFinite(b.open) || !Number.isFinite(b.close)) return null;
        return b.high > b.low ? (b.close - b.open) / (b.high - b.low) : 0;
      });
      const smooth = Math.max(1, Math.round(num(inp.smooth, 1)));
      return { plots: { value: smooth > 1 ? sma(raw, smooth) : raw } };
    }

    case 'coppock': {
      const rLong = roc(closes, num(inp.longRoc, 14));
      const rShort = roc(closes, num(inp.shortRoc, 11));
      const sum = rLong.map((l, i) => (l !== null && rShort[i] !== null ? l + rShort[i]! : null));
      return { plots: { value: wma(sum, num(inp.wmaLength, 10)) } };
    }

    case 'elderRay': {
      const basis = ema(closes, num(inp.length, 13));
      return {
        plots: {
          bull: highs.map((h, i) => (basis[i] !== null ? h - basis[i]! : null)),
          bear: lows.map((l, i) => (basis[i] !== null ? l - basis[i]! : null)),
        },
      };
    }

    case 'smi': {
      const mom = closes.map((c, i) => (i > 0 ? c - closes[i - 1] : null));
      const absM = mom.map(m => (m !== null ? Math.abs(m) : null));
      const sLen = num(inp.shortLength, 5), lLen = num(inp.longLength, 20);
      const eM = ema(ema(mom, lLen), sLen), eA = ema(ema(absM, lLen), sLen);
      const val = eM.map((m, i) => (m !== null && eA[i] !== null && eA[i]! !== 0 ? m / eA[i]! : null));
      const sig = ema(val, num(inp.signalLength, 5));
      const osc = val.map((v, i) => (v !== null && sig[i] !== null ? v - sig[i]! : null));
      return { plots: { value: osc, smi: val, signal: sig } };
    }

    case 'rvi': {
      const len = Math.max(1, Math.round(num(inp.length, 10)));
      const numArr = nulls(n), denArr = nulls(n);
      for (let i = 3; i < n; i++) {
        const co = (j: number) => bars[j].close - bars[j].open;
        const hl = (j: number) => bars[j].high - bars[j].low;
        numArr[i] = (co(i) + 2 * co(i - 1) + 2 * co(i - 2) + co(i - 3)) / 6;
        denArr[i] = (hl(i) + 2 * hl(i - 1) + 2 * hl(i - 2) + hl(i - 3)) / 6;
      }
      const sNum = sma(numArr, len), sDen = sma(denArr, len);
      const val = sNum.map((v, i) => (v !== null && sDen[i] !== null && sDen[i]! !== 0 ? v / sDen[i]! : null));
      const sig = val.map((_, i) => (i >= 3 && val[i] !== null && val[i - 1] !== null && val[i - 2] !== null && val[i - 3] !== null
        ? (val[i]! + 2 * val[i - 1]! + 2 * val[i - 2]! + val[i - 3]!) / 6 : null));
      return { plots: { value: val, signal: sig } };
    }

    // ── Volume ──
    case 'volume': {
      const maArr = bool(inp.showMa, false) ? sma(volumes, num(inp.maLength, 20)) : nulls(n);
      return { plots: { volume: volumes, ma: maArr } };
    }

    case 'delta': {
      const deltaArr = bars.map(b => (
        b.buyVolume != null && b.sellVolume != null && Number.isFinite(b.buyVolume) && Number.isFinite(b.sellVolume)
          ? b.buyVolume - b.sellVolume : null
      ));
      return { plots: { delta: deltaArr } };
    }

    case 'obv': {
      const obv = nulls(n);
      let acc = 0;
      let started = false;
      for (let i = 0; i < n; i++) {
        const v = volumes[i];
        if (v === null) continue;
        if (!started) {
          acc = 0;
          started = true;
        } else if (i > 0) {
          acc += Math.sign(bars[i].close - bars[i - 1].close) * v;
        }
        obv[i] = acc;
      }
      return { plots: { value: obv, ma: ma(obv, num(inp.maLength, 20), str(inp.maType, 'SMA')) } };
    }

    case 'cmf': {
      const len = Math.max(1, Math.round(num(inp.length, 20)));
      const mfv = bars.map((b, i) => {
        const v = volumes[i];
        if (v === null) return null;
        const mfm = b.high > b.low ? ((b.close - b.low) - (b.high - b.close)) / (b.high - b.low) : 0;
        return mfm * v;
      });
      const mfvS = sma(mfv, len), vS = sma(volumes, len);
      return { plots: { value: mfvS.map((m, i) => (m !== null && vS[i] !== null && vS[i]! > 0 ? m / vS[i]! : null)) } };
    }

    case 'adl': {
      const adl = nulls(n);
      let acc = 0;
      for (let i = 0; i < n; i++) {
        const v = volumes[i];
        if (v === null) continue;
        const b = bars[i];
        const mfm = b.high > b.low ? ((b.close - b.low) - (b.high - b.close)) / (b.high - b.low) : 0;
        acc += mfm * v;
        adl[i] = acc;
      }
      return {
        plots: {
          value: adl,
          ma: bool(inp.showMa, false) ? sma(adl, num(inp.maLength, 20)) : nulls(n),
        },
      };
    }

    case 'chaikinOsc': {
      const adl = nulls(n);
      let acc = 0;
      for (let i = 0; i < n; i++) {
        const v = volumes[i];
        if (v === null) continue;
        const b = bars[i];
        const mfm = b.high > b.low ? ((b.close - b.low) - (b.high - b.close)) / (b.high - b.low) : 0;
        acc += mfm * v;
        adl[i] = acc;
      }
      const f = ema(adl, num(inp.fastLength, 3));
      const s = ema(adl, num(inp.slowLength, 10));
      return { plots: { value: f.map((v, i) => (v !== null && s[i] !== null ? v - s[i]! : null)) } };
    }

    case 'efi': {
      const fi = bars.map((b, i) => {
        const v = volumes[i];
        if (i === 0 || v === null) return null;
        return (b.close - bars[i - 1].close) * v;
      });
      return { plots: { value: ema(fi, num(inp.length, 13)) } };
    }

    case 'eom': {
      const divisor = Math.max(1, num(inp.divisor, 10000));
      const emv = bars.map((b, i) => {
        const v = volumes[i];
        if (i === 0 || v === null || v <= 0) return null;
        const dm = ((b.high + b.low) / 2) - ((bars[i - 1].high + bars[i - 1].low) / 2);
        return dm * (b.high - b.low) * (divisor / v);
      });
      return { plots: { value: sma(emv, num(inp.length, 14)) } };
    }

    case 'kvo': {
      const vf = nulls(n);
      let prevTrend = 0;
      let cm = 0;
      for (let i = 1; i < n; i++) {
        const hlc = bars[i].high + bars[i].low + bars[i].close;
        const prevHlc = bars[i - 1].high + bars[i - 1].low + bars[i - 1].close;
        const dm = bars[i].high - bars[i].low;
        const prevDm = bars[i - 1].high - bars[i - 1].low;
        const trend = hlc > prevHlc ? 1 : hlc < prevHlc ? -1 : (prevTrend || 1);
        cm = trend === prevTrend ? cm + dm : prevDm + dm;
        prevTrend = trend;
        const v = volumes[i];
        if (v === null) continue;
        vf[i] = cm !== 0 ? v * Math.abs(2 * (dm / cm) - 1) * trend * 100 : 0;
      }
      const f = ema(vf, num(inp.fastLength, 34));
      const s = ema(vf, num(inp.slowLength, 55));
      const kvo = f.map((v, i) => (v !== null && s[i] !== null ? v - s[i]! : null));
      return { plots: { value: kvo, signal: ema(kvo, num(inp.signalLength, 13)) } };
    }

    case 'pvt': {
      const pvt = nulls(n);
      let acc = 0;
      for (let i = 1; i < n; i++) {
        const v = volumes[i];
        if (v === null || bars[i - 1].close === 0) continue;
        acc += ((bars[i].close - bars[i - 1].close) / bars[i - 1].close) * v;
        pvt[i] = acc;
      }
      return {
        plots: {
          value: pvt,
          ma: bool(inp.showMa, false) ? sma(pvt, num(inp.maLength, 20)) : nulls(n),
        },
      };
    }

    case 'vosc': {
      const f = ema(volumes, num(inp.shortLength, 5));
      const s = ema(volumes, num(inp.longLength, 10));
      return {
        plots: {
          value: f.map((v, i) => (v !== null && s[i] !== null && s[i]! !== 0 ? ((v - s[i]!) / s[i]!) * 100 : null)),
        },
      };
    }

    default:
      return { plots: {} };
  }
}

type CacheEntry = {
  bars: readonly Bar[];
  type: string;
  inputsKey: string;
  timeZone: string;
  interval: Interval;
  stock: boolean;
  sessionHours: number | undefined;
  futureSessions: readonly number[] | undefined;
  result: ComputedStudy;
};

export class StudyComputeCache {
  private readonly cache = new Map<string, CacheEntry>();

  computeAll(
    bars: readonly Bar[],
    instances: readonly StudyInstance[],
    ctx: ComputeContext,
  ): Map<string, ComputedStudy> {
    const activeIds = new Set(instances.map(s => s.id));
    for (const id of this.cache.keys()) {
      if (!activeIds.has(id)) this.cache.delete(id);
    }

    const out = new Map<string, ComputedStudy>();
    const timeZone = ctx.vwapTimeZone ?? '';
    let cols: BarColumns | undefined;
    for (const instance of instances) {
      const inputsKey = JSON.stringify(instance.inputs);
      const cached = this.cache.get(instance.id);
      if (
        cached &&
        cached.bars === bars &&
        cached.type === instance.type &&
        cached.inputsKey === inputsKey &&
        cached.timeZone === timeZone &&
        cached.interval === ctx.interval &&
        cached.stock === ctx.stock &&
        cached.sessionHours === ctx.sessionHours &&
        cached.futureSessions === ctx.futureSessions
      ) {
        out.set(instance.id, cached.result);
        continue;
      }
      cols ??= extractBarColumns(bars);
      const result = computeIndicator(bars, instance, ctx, cols);
      this.cache.set(instance.id, {
        bars,
        type: instance.type,
        inputsKey,
        timeZone,
        interval: ctx.interval,
        stock: ctx.stock,
        sessionHours: ctx.sessionHours,
        futureSessions: ctx.futureSessions,
        result,
      });
      out.set(instance.id, result);
    }
    return out;
  }
}
