import type { Bar } from '../data';
import type { SourceType } from './types';

function cleanLen(length: number, min = 1): number {
  return Number.isFinite(length) ? Math.max(min, Math.round(length)) : min;
}

export function extractSource(bars: readonly Bar[], source: SourceType = 'close'): number[] {
  switch (source) {
    case 'open': return bars.map(b => b.open);
    case 'high': return bars.map(b => b.high);
    case 'low': return bars.map(b => b.low);
    case 'hl2': return bars.map(b => (b.high + b.low) / 2);
    case 'hlc3': return bars.map(b => (b.high + b.low + b.close) / 3);
    case 'ohlc4': return bars.map(b => (b.open + b.high + b.low + b.close) / 4);
    default: return bars.map(b => b.close);
  }
}

function exactWindowSum(values: readonly (number | null)[], end: number, len: number): number {
  // Compensated Neumaier summation avoids residual drift after extreme spikes exit the window.
  let sum = 0;
  let comp = 0;
  for (let j = end - len + 1; j <= end; j++) {
    const x = values[j]!;
    const t = sum + x;
    comp += Math.abs(sum) >= Math.abs(x) ? (sum - t) + x : (x - t) + sum;
    sum = t;
  }
  return sum + comp;
}

export function sma(values: readonly (number | null)[], length: number): (number | null)[] {
  const len = cleanLen(length);
  const out: (number | null)[] = new Array(values.length).fill(null);
  let sum = 0;
  let valid = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v != null && Number.isFinite(v)) {
      sum += v;
      valid++;
    }
    let forceExact = false;
    if (i >= len) {
      const old = values[i - len];
      if (old != null && Number.isFinite(old)) {
        if (Math.abs(old) > Math.abs(sum) * 0.25) forceExact = true;
        sum -= old;
        valid--;
      }
    }
    if (i >= len - 1 && valid === len) {
      if (len <= 64 || forceExact || (i - len + 1) % 64 === 0) {
        sum = exactWindowSum(values, i, len);
      }
      out[i] = sum / len;
    }
  }
  return out;
}

export function ema(values: readonly (number | null)[], length: number): (number | null)[] {
  const len = cleanLen(length);
  const alpha = 2 / (len + 1);
  const out: (number | null)[] = new Array(values.length).fill(null);
  let prev: number | null = null;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null || !Number.isFinite(v)) continue;
    prev = prev === null ? v : prev + (v - prev) * alpha;
    out[i] = prev;
  }
  return out;
}

export function rma(values: readonly (number | null)[], length: number): (number | null)[] {
  const len = cleanLen(length);
  const alpha = 1 / len;
  const out: (number | null)[] = new Array(values.length).fill(null);
  let prev: number | null = null;
  let seedSum = 0;
  let seedCount = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null || !Number.isFinite(v)) {
      if (prev === null) {
        seedSum = 0;
        seedCount = 0;
      }
      continue;
    }
    if (prev === null) {
      seedSum += v;
      seedCount++;
      if (seedCount === len) {
        prev = seedSum / len;
        out[i] = prev;
      }
    } else {
      prev = prev + (v - prev) * alpha;
      out[i] = prev;
    }
  }
  return out;
}

export function wma(values: readonly (number | null)[], length: number): (number | null)[] {
  const len = cleanLen(length);
  const denom = (len * (len + 1)) / 2;
  const out: (number | null)[] = new Array(values.length).fill(null);
  for (let i = len - 1; i < values.length; i++) {
    let sum = 0;
    let ok = true;
    for (let j = 0; j < len; j++) {
      const v = values[i - len + 1 + j];
      if (v == null || !Number.isFinite(v)) { ok = false; break; }
      sum += v * (j + 1);
    }
    if (ok) out[i] = sum / denom;
  }
  return out;
}

export function hma(values: readonly (number | null)[], length: number): (number | null)[] {
  const len = cleanLen(length);
  const half = Math.max(1, Math.floor(len / 2));
  const sqrtLen = Math.max(1, Math.round(Math.sqrt(len)));
  const w1 = wma(values, half);
  const w2 = wma(values, len);
  const diff = values.map((_, i) => (w1[i] !== null && w2[i] !== null ? 2 * w1[i]! - w2[i]! : null));
  return wma(diff, sqrtLen);
}

export function dema(values: readonly (number | null)[], length: number): (number | null)[] {
  const e1 = ema(values, length);
  const e2 = ema(e1, length);
  return values.map((_, i) => (e1[i] !== null && e2[i] !== null ? 2 * e1[i]! - e2[i]! : null));
}

export function tema(values: readonly (number | null)[], length: number): (number | null)[] {
  const e1 = ema(values, length);
  const e2 = ema(e1, length);
  const e3 = ema(e2, length);
  return values.map((_, i) => (e1[i] !== null && e2[i] !== null && e3[i] !== null ? 3 * (e1[i]! - e2[i]!) + e3[i]! : null));
}

export function vwma(values: readonly (number | null)[], volumes: readonly (number | null)[], length: number): (number | null)[] {
  const len = cleanLen(length);
  const pv = values.map((v, i) => {
    const vol = volumes[i];
    return v != null && Number.isFinite(v) && vol != null && Number.isFinite(vol) ? v * vol : null;
  });
  const pvSma = sma(pv, len);
  const vSma = sma(volumes, len);
  return values.map((_, i) => (pvSma[i] !== null && vSma[i] !== null && vSma[i]! > 0 ? pvSma[i]! / vSma[i]! : null));
}

export function alma(values: readonly (number | null)[], length: number, offset = 0.85, sigma = 6): (number | null)[] {
  const len = cleanLen(length);
  const safeOffset = Number.isFinite(offset) ? Math.max(0, Math.min(1, offset)) : 0.85;
  const safeSigma = Number.isFinite(sigma) ? Math.max(0.1, sigma) : 6;
  const m = safeOffset * (len - 1);
  const s = len / safeSigma;
  const weights: number[] = [];
  let norm = 0;
  for (let j = 0; j < len; j++) {
    const w = Math.exp(-((j - m) ** 2) / (2 * s * s));
    weights.push(w);
    norm += w;
  }
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (!(norm > 0) || !Number.isFinite(norm)) return out;
  for (let i = len - 1; i < values.length; i++) {
    let sum = 0;
    let ok = true;
    for (let j = 0; j < len; j++) {
      const v = values[i - len + 1 + j];
      if (v == null || !Number.isFinite(v)) { ok = false; break; }
      sum += v * weights[j];
    }
    if (ok) out[i] = sum / norm;
  }
  return out;
}

export function lsma(values: readonly (number | null)[], length: number): (number | null)[] {
  const len = cleanLen(length, 2);
  const out: (number | null)[] = new Array(values.length).fill(null);
  const sumX = (len * (len - 1)) / 2;
  const sumX2 = ((len - 1) * len * (2 * len - 1)) / 6;
  const denom = len * sumX2 - sumX * sumX;
  for (let i = len - 1; i < values.length; i++) {
    let sumY = 0;
    let sumXY = 0;
    let ok = true;
    for (let j = 0; j < len; j++) {
      const v = values[i - len + 1 + j];
      if (v == null || !Number.isFinite(v)) { ok = false; break; }
      sumY += v;
      sumXY += j * v;
    }
    if (!ok) continue;
    const slope = (len * sumXY - sumX * sumY) / denom;
    const intercept = (sumY - slope * sumX) / len;
    out[i] = intercept + slope * (len - 1);
  }
  return out;
}

export function ma(
  values: readonly (number | null)[],
  length: number,
  type: string,
  volumes?: readonly (number | null)[],
): (number | null)[] {
  switch (type) {
    case 'EMA': return ema(values, length);
    case 'WMA': return wma(values, length);
    case 'RMA': return rma(values, length);
    case 'HMA': return hma(values, length);
    case 'VWMA': return volumes ? vwma(values, volumes, length) : sma(values, length);
    case 'NONE': return new Array(values.length).fill(null);
    default: return sma(values, length);
  }
}

export function rollingStd(values: readonly (number | null)[], length: number, ddof = 0): (number | null)[] {
  const len = cleanLen(length);
  const denom = Math.max(1, len - Math.max(0, Math.min(ddof, len - 1)));
  const out: (number | null)[] = new Array(values.length).fill(null);
  for (let i = len - 1; i < values.length; i++) {
    let sum = 0;
    let ok = true;
    for (let j = i - len + 1; j <= i; j++) {
      const v = values[j];
      if (v == null || !Number.isFinite(v)) { ok = false; break; }
      sum += v;
    }
    if (!ok) continue;
    const mean = sum / len;
    let sq = 0;
    for (let j = i - len + 1; j <= i; j++) {
      const d = values[j]! - mean;
      sq += d * d;
    }
    out[i] = Math.sqrt(sq / denom);
  }
  return out;
}

export function rollingHighest(values: readonly (number | null)[], length: number): (number | null)[] {
  const len = cleanLen(length);
  const out: (number | null)[] = new Array(values.length).fill(null);
  for (let i = len - 1; i < values.length; i++) {
    let best = -Infinity;
    let ok = true;
    for (let j = i - len + 1; j <= i; j++) {
      const v = values[j];
      if (v == null || !Number.isFinite(v)) { ok = false; break; }
      if (v > best) best = v;
    }
    if (ok) out[i] = best;
  }
  return out;
}

export function rollingLowest(values: readonly (number | null)[], length: number): (number | null)[] {
  const len = cleanLen(length);
  const out: (number | null)[] = new Array(values.length).fill(null);
  for (let i = len - 1; i < values.length; i++) {
    let best = Infinity;
    let ok = true;
    for (let j = i - len + 1; j <= i; j++) {
      const v = values[j];
      if (v == null || !Number.isFinite(v)) { ok = false; break; }
      if (v < best) best = v;
    }
    if (ok) out[i] = best;
  }
  return out;
}

export function trueRange(bars: readonly Bar[]): number[] {
  return bars.map((bar, i) => {
    if (!Number.isFinite(bar.high) || !Number.isFinite(bar.low) || !Number.isFinite(bar.close)) return NaN;
    if (i === 0) return Math.max(0, bar.high - bar.low);
    const prev = bars[i - 1].close;
    if (!Number.isFinite(prev)) return Math.max(0, bar.high - bar.low);
    return Math.max(bar.high - bar.low, Math.abs(bar.high - prev), Math.abs(bar.low - prev));
  });
}

export function atr(bars: readonly Bar[], length: number, smoothing = 'RMA'): (number | null)[] {
  return ma(trueRange(bars), length, smoothing);
}

export function rsiValues(values: readonly (number | null)[], length: number): (number | null)[] {
  const len = cleanLen(length);
  const gains: (number | null)[] = new Array(values.length).fill(null);
  const losses: (number | null)[] = new Array(values.length).fill(null);
  for (let i = 1; i < values.length; i++) {
    const cur = values[i];
    const prev = values[i - 1];
    if (cur == null || prev == null || !Number.isFinite(cur) || !Number.isFinite(prev)) continue;
    const diff = cur - prev;
    gains[i] = diff > 0 ? diff : 0;
    losses[i] = diff < 0 ? -diff : 0;
  }
  const avgGain = rma(gains, len);
  const avgLoss = rma(losses, len);
  return values.map((_, i) => {
    const g = avgGain[i];
    const l = avgLoss[i];
    if (g === null || l === null) return null;
    if (l === 0) return g === 0 ? 50 : 100;
    return 100 - 100 / (1 + g / l);
  });
}

export function roc(values: readonly (number | null)[], length: number): (number | null)[] {
  const len = cleanLen(length);
  return values.map((v, i) => {
    if (i < len || v == null || !Number.isFinite(v)) return null;
    const prev = values[i - len];
    if (prev == null || !Number.isFinite(prev) || prev === 0) return null;
    return ((v - prev) / prev) * 100;
  });
}
