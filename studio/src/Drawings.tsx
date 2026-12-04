import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Trash2 } from 'lucide-react';
import { type IChartApi, type IPrimitivePaneRenderer, type ISeriesApi, type ISeriesPrimitive, type Logical, type SeriesType, type UTCTimestamp } from 'lightweight-charts';
import { livePrice, price, type Bar, type Drawing, type DrawingTool, type Interval, type Point } from './data';
import { lowerBound } from './binary-search';
import { projectedChartSteps, projectedChartTime, projectedTimeLabel } from './chart-time';
import { drawingTools, type DrawingMode } from './SharedDrawingBar';
import './drawings.css';

type TimeContext = {
  bars: readonly Bar[];
  interval: Interval;
  stock: boolean;
  futureSessions?: number[];
};

type Props = TimeContext & {
  chart: IChartApi;
  series: ISeriesApi<SeriesType>;
  host: HTMLDivElement;
  drawings: Drawing[];
  onChange: (drawings: Drawing[]) => void;
  mode: DrawingMode;
  onModeChange: (next: DrawingMode) => void;
  magnet: boolean;
  readOnly?: boolean;
};

type XY = { x: number; y: number };
type Anchor = 'a' | 'b' | 'c' | 'd' | 'e';
type Path = { points: XY[]; fill?: number; color?: string; closed?: boolean; dash?: boolean };
type Tag = {
  at: XY; text: string; align?: CanvasTextAlign; plate?: boolean;
  color?: string; fill?: string; border?: string; big?: boolean; subtext?: string;
};
type Geometry = { anchors: Partial<Record<Anchor, XY>>; paths: Path[]; tags: Tag[] };
type Paint = { drawings: Drawing[]; selected?: number; preview?: Drawing; draft?: Drawing; cursor?: XY };
type Drag = { pointer: number; index: number; anchor?: Anchor; start: XY; drawing: Drawing };
type RulerDrag = { pointer: number; start: XY; anchor: Point; finishing: boolean };
type RulerResult = { isUp: boolean; percentText: string; detailText: string };

const isTextDrawing = (tool: DrawingTool) => tool === 'label' || tool === 'callout';
const anchorKeys: Anchor[] = ['a', 'b', 'c', 'd', 'e'];
const levels = [0, .236, .382, .5, .618, .786, 1];
const measurementPercent = new Intl.NumberFormat('tr-TR', {
  minimumFractionDigits: 2, maximumFractionDigits: 4, signDisplay: 'exceptZero',
});
const scientificPrice = new Intl.NumberFormat('tr-TR', {
  notation: 'scientific', maximumSignificantDigits: 6, signDisplay: 'exceptZero',
});
const font = '12px "Segoe UI Variable", "Segoe UI", sans-serif';
const bigFont = '700 15px "Segoe UI Variable", "Segoe UI", sans-serif';
const subFont = '11px "Segoe UI Variable", "Segoe UI", sans-serif';
const defaultColor = (tool: DrawingTool) => drawingTools[tool]?.color ?? '#efc87c';
const isDashed = (drawing: Drawing) => drawing.dash ?? ['price', 'fib'].includes(drawing.tool);
const xy = (x: number, y: number): XY => ({ x, y });
const finite = (value: number | null | undefined): value is number => value != null && Number.isFinite(value);

function logicalForTime(chart: IChartApi, ctx: TimeContext, time: number): number | undefined {
  const scale = chart.timeScale();
  const exact = scale.timeToIndex(time as UTCTimestamp);
  if (exact !== null) return exact;
  const { bars, interval, stock, futureSessions } = ctx;
  if (!bars.length) return undefined;
  const firstBar = bars[0];
  const lastBar = bars[bars.length - 1];
  if (time > lastBar.time) {
    const lastIdx = scale.timeToIndex(lastBar.time as UTCTimestamp);
    return lastIdx === null ? undefined : lastIdx + projectedChartSteps(lastBar.time, time, interval, stock, futureSessions);
  }
  if (time < firstBar.time) {
    const firstIdx = scale.timeToIndex(firstBar.time as UTCTimestamp);
    return firstIdx === null ? undefined : firstIdx + projectedChartSteps(firstBar.time, time, interval, stock);
  }
  const idx = lowerBound(bars, time, bar => bar.time);
  const lo = bars.length < 2 ? 0 : idx >= bars.length - 1 ? bars.length - 2 : bars[idx].time === time ? idx : Math.max(0, idx - 1);
  const hi = Math.min(bars.length - 1, lo + 1);
  const loIdx = scale.timeToIndex(bars[lo].time as UTCTimestamp);
  const hiIdx = scale.timeToIndex(bars[hi].time as UTCTimestamp);
  if (loIdx === null || hiIdx === null) return undefined;
  const span = bars[hi].time - bars[lo].time;
  return loIdx + (span > 0 ? (time - bars[lo].time) / span : 0) * (hiIdx - loIdx);
}

function xForTime(chart: IChartApi, ctx: TimeContext, time: number): number | undefined {
  const logical = logicalForTime(chart, ctx, time);
  if (logical === undefined || !Number.isFinite(logical)) return undefined;
  const scale = chart.timeScale();
  const floor = Math.floor(logical);
  const frac = logical - floor;
  const x0 = scale.logicalToCoordinate(floor as Logical);
  if (!finite(x0)) return undefined;
  if (frac === 0) return x0;
  const x1 = scale.logicalToCoordinate((floor + 1) as Logical);
  return finite(x1) ? x0 + frac * (x1 - x0) : x0;
}

function floatLogicalAt(chart: IChartApi, x: number): number | undefined {
  const scale = chart.timeScale();
  const approx = scale.coordinateToLogical(x);
  if (approx === null) return undefined;
  const i0 = Math.floor(approx);
  const x0 = scale.logicalToCoordinate(i0 as Logical);
  const x1 = scale.logicalToCoordinate((i0 + 1) as Logical);
  if (!finite(x0) || !finite(x1) || x1 === x0) return approx;
  return i0 + (x - x0) / (x1 - x0);
}

function timeForLogical(chart: IChartApi, ctx: TimeContext, logical: number): number | undefined {
  const { bars, interval, stock, futureSessions } = ctx;
  if (!bars.length || !Number.isFinite(logical)) return undefined;
  const scale = chart.timeScale();
  const firstBar = bars[0];
  const lastBar = bars[bars.length - 1];
  const firstIdx = scale.timeToIndex(firstBar.time as UTCTimestamp);
  const lastIdx = scale.timeToIndex(lastBar.time as UTCTimestamp);
  if (lastIdx !== null && logical >= lastIdx) {
    const delta = logical - lastIdx;
    const step = Math.floor(delta);
    const frac = delta - step;
    const t0 = projectedChartTime(lastBar.time, step, interval, stock, futureSessions);
    if (frac === 0) return t0;
    const t1 = projectedChartTime(lastBar.time, step + 1, interval, stock, futureSessions);
    return Math.round(t0 + frac * (t1 - t0));
  }
  if (firstIdx !== null && logical <= firstIdx) {
    const delta = logical - firstIdx;
    const step = Math.floor(delta);
    const frac = delta - step;
    const t0 = projectedChartTime(firstBar.time, step, interval, stock);
    if (frac === 0) return t0;
    const t1 = projectedChartTime(firstBar.time, step + 1, interval, stock);
    return Math.round(t0 + frac * (t1 - t0));
  }
  if (firstIdx === null || lastIdx === null) return undefined;
  let lo = 0;
  let hi = bars.length - 1;
  let loIdx = firstIdx;
  let hiIdx = lastIdx;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    const midIdx = scale.timeToIndex(bars[mid].time as UTCTimestamp);
    if (midIdx === null) return undefined;
    if (midIdx <= logical) {
      lo = mid;
      loIdx = midIdx;
    } else {
      hi = mid;
      hiIdx = midIdx;
    }
  }
  const span = hiIdx - loIdx;
  return span > 0 ? Math.round(bars[lo].time + ((logical - loIdx) / span) * (bars[hi].time - bars[lo].time)) : bars[lo].time;
}

function timeAt(chart: IChartApi, series: ISeriesApi<SeriesType>, ctx: TimeContext, x: number) {
  const scale = chart.timeScale();
  const index = scale.coordinateToLogical(x);
  if (index === null) return undefined;
  const bar = series.dataByIndex(index);
  if (typeof bar?.time === 'number') return bar.time;
  const { bars, interval, stock, futureSessions } = ctx;
  if (!bars.length) return undefined;
  const lastBar = bars[bars.length - 1];
  const lastIdx = scale.timeToIndex(lastBar.time as UTCTimestamp);
  if (lastIdx !== null && index > lastIdx) {
    return projectedChartTime(lastBar.time, Math.round(index - lastIdx), interval, stock, futureSessions);
  }
  const firstBar = bars[0];
  const firstIdx = scale.timeToIndex(firstBar.time as UTCTimestamp);
  if (firstIdx !== null && index < firstIdx) {
    return projectedChartTime(firstBar.time, Math.round(index - firstIdx), interval, stock);
  }
  if (firstIdx !== null && lastIdx !== null && lastIdx > firstIdx && index >= firstIdx && index <= lastIdx) {
    const pos = Math.round(((index - firstIdx) / (lastIdx - firstIdx)) * (bars.length - 1));
    return bars[Math.max(0, Math.min(bars.length - 1, pos))]?.time;
  }
  return undefined;
}

function project(chart: IChartApi, series: ISeriesApi<SeriesType>, ctx: TimeContext, point: Point) {
  const x = xForTime(chart, ctx, point.time);
  const y = series.priceToCoordinate(point.price);
  return finite(x) && finite(y) ? xy(x, y) : undefined;
}

function box(a: XY, b: XY): XY[] {
  return [a, xy(b.x, a.y), b, xy(a.x, b.y)];
}

function arrow(from: XY, to: XY): XY[] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const size = Math.min(7, Math.hypot(to.x - from.x, to.y - from.y));
  const tip = (offset: number) => xy(to.x - size * Math.cos(angle + offset), to.y - size * Math.sin(angle + offset));
  return [tip(-.55), to, tip(.55)];
}

function clipLine(a: XY, b: XY, width: number, height: number, ray: boolean): XY[] {
  let low = ray ? 0 : -Infinity;
  let high = Infinity;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx === 0 && dy === 0) return [a, b];
  for (const [start, delta, size] of [[a.x, dx, width], [a.y, dy, height]]) {
    if (delta === 0) {
      if (start < 0 || start > size) return [];
      continue;
    }
    const t1 = -start / delta;
    const t2 = (size - start) / delta;
    low = Math.max(low, Math.min(t1, t2));
    high = Math.min(high, Math.max(t1, t2));
  }
  return low <= high ? [xy(a.x + low * dx, a.y + low * dy), xy(a.x + high * dx, a.y + high * dy)] : [];
}

function duration(seconds: number) {
  const count = Math.abs(seconds);
  const parts = [[86400, 'g'], [3600, 'sa'], [60, 'dk'], [1, 'sn']] as const;
  return parts.map(([unit, label], index) => {
    const value = Math.floor(count % (parts[index - 1]?.[0] ?? Infinity) / unit);
    return value ? `${value} ${label}` : '';
  }).filter(Boolean).join(' ') || '0 sn';
}

export function formatMeasureParts(a: Point, b: Point) {
  const delta = b.price - a.price;
  const isUp = delta >= 0;
  const magnitude = Math.abs(delta);
  const deltaText = magnitude > 0 && magnitude < 1e-10
    ? scientificPrice.format(delta)
    : (delta > 0 ? '+' : '') + (magnitude < 1 ? livePrice(delta) : price(delta));
  const relative = a.price === 0 ? NaN : (delta / a.price) * 100;
  let percentText = '';
  if (Number.isFinite(relative)) {
    const formatted = Math.abs(relative) > 0 && Math.abs(relative) < 1e-8
      ? scientificPrice.format(relative)
      : measurementPercent.format(relative);
    percentText = `${formatted}%`;
  }
  return { isUp, percentText, deltaText };
}

function dateChange(chart: IChartApi, ctx: TimeContext, a: Point, b: Point) {
  const start = logicalForTime(chart, ctx, a.time);
  const end = logicalForTime(chart, ctx, b.time);
  const elapsed = duration(b.time - a.time);
  return start === undefined || end === undefined ? elapsed : elapsed + ' · ' + Math.round(Math.abs(end - start)) + ' mum';
}

function isPositionDrawing(tool: DrawingTool) {
  return tool === 'risk' || tool === 'longPosition' || tool === 'shortPosition';
}

function geometry(chart: IChartApi, series: ISeriesApi<SeriesType>, ctx: TimeContext, drawing: Drawing, width: number, height: number): Geometry {
  const { tool } = drawing;
  const frame: Geometry = { anchors: {}, paths: [], tags: [] };
  const { anchors, paths, tags } = frame;
  const point = (p?: Point) => p && project(chart, series, ctx, p);
  let a = point(drawing.a);
  const b = point(drawing.b);
  const c = point(drawing.c);
  const d = point(drawing.d);
  const e = point(drawing.e);
  const line = (...points: XY[]) => paths.push({ points });
  const fillBox = (a: XY, b: XY, fill = .10, color?: string) => paths.push({ points: box(a, b), fill, color, closed: true });
  const centeredTag = (x: number, y: number, text: string, opts?: Partial<Tag>) => {
    const margin = Math.min(width / 2, Math.max(text.length, opts?.subtext?.length ?? 0) * 3.8 + 10);
    tags.push({
      at: xy(Math.max(margin, Math.min(width - margin, x)), Math.max(18, Math.min(height - 16, y))),
      text, align: 'center', plate: true, ...opts,
    });
  };
  const doubleArrow = (start: XY, end: XY, color?: string) => {
    paths.push({ points: [start, end], color });
    paths.push({ points: arrow(start, end), color });
    paths.push({ points: arrow(end, start), color });
  };

  if (tool === 'crossLine') {
    const y = series.priceToCoordinate(drawing.a.price);
    const x = xForTime(chart, ctx, drawing.a.time);
    if (finite(y)) {
      line(xy(0, y), xy(width, y));
      tags.push({ at: xy(width - 6, y - 10), text: livePrice(drawing.a.price), align: 'right', plate: true });
    }
    if (finite(x)) line(xy(x, 0), xy(x, height));
  } else if (tool === 'price') {
    const y = series.priceToCoordinate(drawing.a.price);
    if (finite(y)) {
      a = xy(a && a.x >= 8 && a.x <= width - 8 ? a.x : width / 2, y);
      line(xy(0, y), xy(width, y));
      tags.push({ at: xy(width - 6, y - 10), text: price(drawing.a.price), align: 'right', plate: true });
    }
  } else if (tool === 'vertical') {
    const x = xForTime(chart, ctx, drawing.a.time);
    if (finite(x)) {
      a = xy(x, a && a.y >= 8 && a.y <= height - 8 ? a.y : height / 2);
      line(xy(x, 0), xy(x, height));
    }
  } else if (a) {
    if (tool === 'priceRay' && a.x <= width) {
      line(a, xy(width, a.y));
      tags.push({ at: xy(width - 6, a.y - 10), text: price(drawing.a.price), align: 'right', plate: true });
    } else if (tool === 'label') {
      line(a, xy(a.x + 7, a.y - 7));
      tags.push({ at: xy(a.x + 9, a.y - 13), text: drawing.text || 'Etiket', plate: true });
    } else if (b && drawing.b) {
      switch (tool) {
        case 'trend':
          line(a, b);
          break;
        case 'arrow':
          line(a, b);
          line(...arrow(a, b));
          break;
        case 'doubleArrow':
          doubleArrow(a, b);
          break;
        case 'ray':
        case 'extended': {
          const edge = clipLine(a, b, width, height, tool === 'ray');
          if (edge.length === 2) {
            line(...edge);
            if (tool === 'ray') line(...arrow(edge[0], edge[1]));
          }
          break;
        }
        case 'rect':
          fillBox(a, b);
          break;
        case 'triangle':
          if (c) paths.push({ points: [a, b, c], closed: true, fill: .10 });
          else line(a, b);
          break;
        case 'ellipse': {
          const start = a;
          const rx = (b.x - a.x) / 2;
          const ry = (b.y - a.y) / 2;
          const points = Array.from({ length: 48 }, (_, index) => {
            const angle = index * Math.PI / 24;
            return xy(start.x + rx + rx * Math.cos(angle), start.y + ry + ry * Math.sin(angle));
          });
          paths.push({ points, closed: true, fill: .10 });
          break;
        }
        case 'fib':
        case 'fibExtension': {
          const extension = tool === 'fibExtension';
          if (extension) line(a, b);
          if (extension && (!c || !drawing.c)) break;
          const right = extension ? width : Math.max(a.x, b.x);
          const left = extension ? c!.x : Math.min(a.x, b.x);
          const delta = drawing.b.price - drawing.a.price;
          const origin = extension ? drawing.c!.price : drawing.a.price;
          for (const level of extension ? [0, .618, 1, 1.272, 1.618, 2, 2.618] : levels) {
            const value = origin + delta * level;
            const y = series.priceToCoordinate(value);
            if (!finite(y)) continue;
            line(xy(left, y), xy(right, y));
            tags.push({ at: xy(right - 4, y - 9), text: `${price(level * 100)}%  ${price(value)}`, align: 'right', plate: true });
          }
          break;
        }
        case 'fibTime':
          for (const level of [0, 1, 2, 3, 5, 8, 13, 21, 34]) {
            const x = a.x + (b.x - a.x) * level;
            if (x < 0 || x > width) continue;
            line(xy(x, 0), xy(x, height));
            tags.push({ at: xy(x + 4, height - 12), text: String(level), plate: true });
          }
          break;
        case 'fibFan':
          line(a, b);
          for (const ratio of [.382, .5, .618, .786]) {
            const y = series.priceToCoordinate(drawing.a.price + (drawing.b.price - drawing.a.price) * ratio);
            if (!finite(y)) continue;
            const edge = clipLine(a, xy(b.x, y), width, height, true);
            if (edge.length === 2) line(...edge);
            tags.push({ at: xy(b.x, y - 7), text: price(ratio * 100) + '%', plate: true });
          }
          break;
        case 'fibChannel': {
          line(a, b);
          if (!c || a.x === b.x) break;
          const offset = c.y - (a.y + (b.y - a.y) * (c.x - a.x) / (b.x - a.x));
          for (const ratio of [.236, .382, .5, .618, .786, 1, 1.618]) {
            const origin = a.y + offset * ratio;
            const end = b.y + offset * ratio;
            const edge = clipLine(xy(a.x, origin), xy(b.x, end), width, height, false);
            if (edge.length === 2) line(...edge);
            if (ratio === 1) paths.push({
              points: [a, b, xy(b.x, end), xy(a.x, origin)], closed: true, fill: .08,
            });
            tags.push({
              at: xy(b.x, end - 8), text: price(100 * ratio) + '%', align: 'center', plate: true,
            });
          }
          break;
        }
        case 'gannBox':
          fillBox(a, b, .05);
          line(a, b);
          line(xy(a.x, b.y), xy(b.x, a.y));
          for (const ratio of [.25, .5, .75]) {
            const x = a.x + (b.x - a.x) * ratio;
            const y = series.priceToCoordinate(drawing.a.price + (drawing.b.price - drawing.a.price) * ratio);
            if (!finite(y)) continue;
            line(xy(x, a.y), xy(x, b.y));
            line(xy(a.x, y), xy(b.x, y));
            centeredTag(x, Math.max(a.y, b.y) + 12, String(ratio * 100) + '%');
          }
          break;
        case 'fork': {
          if (!c) { line(a, b); break; }
          const midpoint = xy((b.x + c.x) / 2, (b.y + c.y) / 2);
          const vector = xy(midpoint.x - a.x, midpoint.y - a.y);
          line(b, c);
          for (const origin of [a, b, c]) {
            const edge = clipLine(origin, xy(origin.x + vector.x, origin.y + vector.y), width, height, true);
            if (edge.length === 2) line(...edge);
          }
          break;
        }
        case 'measure': {
          const { isUp, percentText, deltaText } = formatMeasureParts(drawing.a, drawing.b);
          const mColor = isUp ? '#69dbc1' : '#fa91a4';
          const mFill = isUp ? '#0d2e2af2' : '#35141ef2';
          const topY = Math.min(a.y, b.y);
          const botY = Math.max(a.y, b.y);
          const topPrice = Math.max(drawing.a.price, drawing.b.price);
          const botPrice = Math.min(drawing.a.price, drawing.b.price);
          fillBox(a, b, .17, mColor);
          paths.push({ points: [xy(0, topY), xy(width, topY)], color: mColor, dash: true });
          paths.push({ points: [xy(0, botY), xy(width, botY)], color: mColor, dash: true });
          tags.push({ at: xy(width - 6, Math.max(12, topY - 10)), text: livePrice(topPrice), align: 'right', plate: true, color: mColor, fill: mFill, border: mColor });
          tags.push({ at: xy(width - 6, Math.min(height - 12, botY + 10)), text: livePrice(botPrice), align: 'right', plate: true, color: mColor, fill: mFill, border: mColor });
          doubleArrow(a, b, mColor);
          centeredTag(
            (a.x + b.x) / 2,
            isUp ? topY - 22 : botY + 22,
            percentText || deltaText,
            { big: true, subtext: `${deltaText} · ${dateChange(chart, ctx, drawing.a, drawing.b)}`, color: mColor, fill: mFill, border: mColor },
          );
          break;
        }
        case 'priceRange': {
          const { isUp, percentText, deltaText } = formatMeasureParts(drawing.a, drawing.b);
          const mColor = isUp ? '#69dbc1' : '#fa91a4';
          const mFill = isUp ? '#0d2e2af2' : '#35141ef2';
          const topY = Math.min(a.y, b.y);
          const botY = Math.max(a.y, b.y);
          const topPrice = Math.max(drawing.a.price, drawing.b.price);
          const botPrice = Math.min(drawing.a.price, drawing.b.price);
          fillBox(a, b, .16, mColor);
          paths.push({ points: [xy(0, topY), xy(width, topY)], color: mColor, dash: true });
          paths.push({ points: [xy(0, botY), xy(width, botY)], color: mColor, dash: true });
          tags.push({ at: xy(width - 6, Math.max(12, topY - 10)), text: livePrice(topPrice), align: 'right', plate: true, color: mColor, fill: mFill, border: mColor });
          tags.push({ at: xy(width - 6, Math.min(height - 12, botY + 10)), text: livePrice(botPrice), align: 'right', plate: true, color: mColor, fill: mFill, border: mColor });
          const x = (a.x + b.x) / 2;
          doubleArrow(xy(x, a.y), xy(x, b.y), mColor);
          centeredTag(x, isUp ? topY - 22 : botY + 22, percentText || deltaText, {
            big: true, subtext: deltaText, color: mColor, fill: mFill, border: mColor,
          });
          break;
        }
        case 'dateRange': {
          fillBox(xy(a.x, 0), xy(b.x, height), .08);
          const y = Math.max(18, height - 34);
          doubleArrow(xy(a.x, y), xy(b.x, y));
          centeredTag((a.x + b.x) / 2, y - 12, dateChange(chart, ctx, drawing.a, drawing.b));
          break;
        }
        case 'longPosition':
        case 'shortPosition':
        case 'risk': {
          const targetDelta = drawing.b.price - drawing.a.price;
          const targetPct = drawing.a.price ? measurementPercent.format((targetDelta / drawing.a.price) * 100) + '%' : '';
          fillBox(a, b, .20, '#69dbc1');
          if (c && drawing.c) {
            const stopDelta = drawing.c.price - drawing.a.price;
            const stopPct = drawing.a.price ? measurementPercent.format((stopDelta / drawing.a.price) * 100) + '%' : '';
            fillBox(a, xy(b.x, c.y), .18, '#fa91a4');
            const multiple = stopDelta ? ` · R:R ${price(Math.abs(targetDelta / stopDelta))}` : '';
            const kindTag = tool === 'shortPosition' ? 'Short' : tool === 'longPosition' ? 'Long' : 'Giriş';
            centeredTag((a.x + b.x) / 2, a.y - 12, `${kindTag} ${livePrice(drawing.a.price)}${multiple}`, {
              color: '#ecf3fb', fill: '#122238f2', border: '#4c6788',
            });
            centeredTag((a.x + b.x) / 2, c.y + (c.y > a.y ? 12 : -12), `Stop ${livePrice(drawing.c.price)} ${stopPct}`, {
              color: '#fa91a4', fill: '#35141ef2', border: '#fa91a4',
            });
          }
          paths.push({ points: [a, xy(b.x, a.y)], color: '#d8e6f8' });
          centeredTag((a.x + b.x) / 2, b.y + (b.y < a.y ? -12 : 12), `Hedef ${livePrice(drawing.b.price)} ${targetPct}`, {
            color: '#69dbc1', fill: '#0d2e2af2', border: '#69dbc1',
          });
          break;
        }
        case 'channel': {
          if (c && b.x !== a.x) {
            const offset = c.y - (a.y + (b.y - a.y) * (c.x - a.x) / (b.x - a.x));
            paths.push({ points: [a, b, xy(b.x, b.y + offset), xy(a.x, a.y + offset)], closed: true, fill: .09 });
          } else line(a, b);
          break;
        }
        case 'abcd':
        case 'xabcd': {
          const points = [a, b];
          if (c) points.push(c);
          if (c && d) points.push(d);
          if (c && d && e) points.push(e);
          const names = tool === 'abcd' ? 'ABCD' : 'XABCD';
          if (tool === 'xabcd' && c) paths.push({ points: [a, b, c], closed: true, fill: .07 });
          if (tool === 'xabcd' && c && d && e) paths.push({ points: [c, d, e], closed: true, fill: .07 });
          line(...points);
          points.forEach((point, i) => {
            const neighbor = points[i > 0 ? i - 1 : i + 1];
            centeredTag(point.x, point.y + (neighbor && neighbor.y < point.y ? 12 : -12), names[i]);
          });
          break;
        }
        case 'cycleLines': {
          const spacing = Math.abs(b.x - a.x);
          if (spacing < .01) break;
          const start = Math.min(a.x, b.x);
          const step = spacing * Math.max(1, Math.ceil(4 / spacing));
          for (let x = start - Math.floor(start / step) * step; x <= width; x += step) line(xy(x, 0), xy(x, height));
          break;
        }
        case 'callout':
          line(a, b);
          line(...arrow(b, a));
          tags.push({ at: b, text: drawing.text || 'Not', align: b.x > width / 2 ? 'right' : 'left', plate: true });
          break;
      }
    }
  }
  if (a) anchors.a = a;
  if (b) anchors.b = b;
  if (c) anchors.c = c;
  if (d) anchors.d = d;
  if (e) anchors.e = e;
  return frame;
}

function paintAnchors(context: CanvasRenderingContext2D, drawing: Drawing, frame: Geometry, radius: number) {
  context.setLineDash([]);
  context.strokeStyle = drawing.color ?? defaultColor(drawing.tool);
  context.lineWidth = 1.5;
  context.fillStyle = '#121f32';
  for (const point of Object.values(frame.anchors)) {
    context.beginPath();
    context.arc(point.x, point.y, radius, 0, Math.PI * 2);
    context.fill();
    context.stroke();
  }
}

function paintFrame(context: CanvasRenderingContext2D, drawing: Drawing, frame: Geometry, preview = false) {
  const color = drawing.color ?? defaultColor(drawing.tool);
  const opacity = preview ? .78 : 1;
  context.save();
  context.globalAlpha = opacity;
  context.lineWidth = drawing.width ?? 1;
  context.lineJoin = 'round';
  for (const path of frame.paths) {
    if (!path.points.length) continue;
    context.setLineDash(path.dash || preview || isDashed(drawing) ? [5, 4] : []);
    context.beginPath();
    context.moveTo(path.points[0].x, path.points[0].y);
    for (const point of path.points.slice(1)) context.lineTo(point.x, point.y);
    if (path.closed) context.closePath();
    if (path.fill) {
      context.fillStyle = path.color ?? color;
      context.globalAlpha = opacity * path.fill;
      context.fill();
      context.globalAlpha = opacity;
    }
    context.strokeStyle = path.color ?? color;
    context.stroke();
  }
  context.textBaseline = 'middle';
  for (const tag of frame.tags) {
    const { at, text, align = 'left' } = tag;
    context.textAlign = align;
    context.font = tag.big ? bigFont : font;
    const primaryW = context.measureText(text).width;
    let subW = 0;
    if (tag.subtext) {
      context.font = subFont;
      subW = context.measureText(tag.subtext).width;
      context.font = tag.big ? bigFont : font;
    }
    const maxW = Math.max(primaryW, subW);
    const boxH = tag.subtext ? 36 : (tag.big ? 22 : 17);
    if (tag.plate) {
      const left = at.x - (align === 'right' ? maxW : align === 'center' ? maxW / 2 : 0);
      context.fillStyle = tag.fill ?? '#101c2def';
      context.fillRect(left - 6, at.y - boxH / 2, maxW + 12, boxH);
      if (tag.border) {
        context.setLineDash([]);
        context.strokeStyle = tag.border;
        context.lineWidth = 1;
        context.strokeRect(left - 6, at.y - boxH / 2, maxW + 12, boxH);
      }
    }
    context.fillStyle = tag.color ?? color;
    if (tag.subtext) {
      context.font = tag.big ? bigFont : font;
      context.fillText(text, at.x, at.y - 7);
      context.font = subFont;
      context.fillStyle = '#d7e6f9';
      context.fillText(tag.subtext, at.x, at.y + 9);
    } else {
      context.font = tag.big ? bigFont : font;
      context.fillText(text, at.x, at.y);
    }
  }
  if (preview || drawing.tool === 'label') paintAnchors(context, drawing, frame, 2.75);
  context.restore();
}

function paintCrosshairGuides(
  context: CanvasRenderingContext2D,
  chart: IChartApi,
  series: ISeriesApi<SeriesType>,
  ctx: TimeContext,
  cursor: XY,
  width: number,
  height: number,
) {
  if (cursor.x < 0 || cursor.x > width || cursor.y < 0 || cursor.y > height) return;
  context.save();
  context.strokeStyle = '#9bb2ce';
  context.lineWidth = 1;
  context.setLineDash([4, 4]);
  context.beginPath();
  context.moveTo(0, cursor.y);
  context.lineTo(width, cursor.y);
  context.moveTo(cursor.x, 0);
  context.lineTo(cursor.x, height);
  context.stroke();

  context.setLineDash([]);
  context.font = subFont;
  context.textBaseline = 'middle';
  const cursorPrice = series.coordinateToPrice(cursor.y);
  if (finite(cursorPrice)) {
    const pText = livePrice(cursorPrice);
    const pw = context.measureText(pText).width;
    context.fillStyle = '#334964';
    context.fillRect(Math.max(0, width - pw - 10), Math.max(0, cursor.y - 9), pw + 10, 18);
    context.fillStyle = '#f1f7ff';
    context.textAlign = 'right';
    context.fillText(pText, width - 4, cursor.y);
  }
  const cursorTime = timeAt(chart, series, ctx, cursor.x);
  if (cursorTime !== undefined) {
    const tText = projectedTimeLabel(cursorTime, ctx.interval, ctx.stock);
    const tw = context.measureText(tText).width;
    const clampedX = Math.max(tw / 2 + 6, Math.min(width - tw / 2 - 6, cursor.x));
    context.fillStyle = '#334964';
    context.fillRect(clampedX - tw / 2 - 5, Math.max(0, height - 18), tw + 10, 18);
    context.fillStyle = '#f1f7ff';
    context.textAlign = 'center';
    context.fillText(tText, clampedX, Math.max(9, height - 9));
  }
  context.restore();
}

function distanceFromLine(p: XY, a: XY, b: XY) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
}

function pathHit(p: XY, path: Path) {
  const { points } = path;
  let inside = false;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (i === points.length - 1 && !path.closed) break;
    if (distanceFromLine(p, a, b) <= 8) return true;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < a.x + (b.x - a.x) * (p.y - a.y) / (b.y - a.y)) inside = !inside;
  }
  return !!path.fill && inside;
}

function hitDrawing(frame: Geometry, p: XY, textContext: CanvasRenderingContext2D | null) {
  return frame.paths.some(path => pathHit(p, path)) || frame.tags.some(({ at, text, align }) => {
    const width = textContext?.measureText(text).width ?? text.length * 7;
    const left = at.x - (align === 'right' ? width : align === 'center' ? width / 2 : 0);
    return Math.abs(at.y - p.y) <= 12 && p.x >= left - 6 && p.x <= left + width + 6;
  });
}

function valid(drawing: Drawing) {
  const { a, b, c, d, e, tool } = drawing;
  if (!b) return true;
  const sameTime = b.time === a.time;
  const samePrice = b.price === a.price;
  if (sameTime && samePrice) return false;
  if (sameTime && !['measure', 'priceRange', 'doubleArrow', 'triangle', 'callout'].includes(tool)) return false;
  if (samePrice && ['rect', 'ellipse', 'fib', 'fibExtension', 'fibFan', 'gannBox', 'priceRange'].includes(tool)) return false;
  if (isPositionDrawing(tool)) {
    const target = b.price - a.price;
    if (!target || (tool === 'longPosition' && target < 0) || (tool === 'shortPosition' && target > 0)) return false;
    return !c || target * (c.price - a.price) < 0;
  }
  if (tool === 'triangle' && c) {
    return (c.time !== a.time || c.price !== a.price) && (c.time !== b.time || c.price !== b.price);
  }
  if (tool === 'abcd' || tool === 'xabcd') {
    const direction = Math.sign(b.time - a.time);
    return (!c || (c.time - b.time) * direction > 0)
      && (!c || !d || (d.time - c.time) * direction > 0)
      && (!d || !e || (e.time - d.time) * direction > 0);
  }
  return true;
}

function fromPoints(tool: DrawingTool, [a, b, c, d, e]: Point[]): Drawing {
  const text = tool === 'label' ? 'Etiket' : tool === 'callout' ? 'Not' : undefined;
  return { tool, a, b, c, ...(d && { d }), ...(e && { e }), ...(text && { text }) };
}

function movedDrawing(chart: IChartApi, series: ISeriesApi<SeriesType>, ctx: TimeContext, drag: Drag, point: XY) {
  const { drawing, anchor, start } = drag;
  const dx = point.x - start.x;
  const dy = point.y - start.y;
  const next = { ...drawing };
  let bodyDeltaLogical: number | undefined;
  if (!anchor && dx !== 0 && drawing.tool !== 'price') {
    const startLogical = floatLogicalAt(chart, start.x);
    const endLogical = floatLogicalAt(chart, start.x + dx);
    if (startLogical === undefined || endLogical === undefined) return undefined;
    bodyDeltaLogical = endLogical - startLogical;
  }
  for (const key of anchorKeys) {
    const from = drawing[key];
    if (!from || (anchor && anchor !== key)) continue;
    const moveX = dx !== 0 && drawing.tool !== 'price' && !(isPositionDrawing(drawing.tool) && anchor === 'c');
    const moveY = dy !== 0 && !['vertical', 'dateRange', 'cycleLines'].includes(drawing.tool);
    let { time, price } = from;
    if (moveX) {
      let targetLogical: number | undefined;
      if (bodyDeltaLogical !== undefined) {
        const fromLogical = logicalForTime(chart, ctx, time);
        if (fromLogical !== undefined) targetLogical = fromLogical + bodyDeltaLogical;
      } else {
        const x = xForTime(chart, ctx, time);
        if (finite(x)) targetLogical = floatLogicalAt(chart, x + dx);
      }
      const updated = targetLogical === undefined ? undefined : timeForLogical(chart, ctx, targetLogical);
      if (updated === undefined) return undefined;
      time = updated;
    }
    if (moveY) {
      const y = series.priceToCoordinate(price);
      const updated = finite(y) ? series.coordinateToPrice(y + dy) : null;
      if (!finite(updated)) return undefined;
      price = updated;
    }
    next[key] = { time, price };
  }
  if (isPositionDrawing(next.tool) && next.b && next.c) next.c = { ...next.c, time: next.b.time };
  return valid(next) ? next : undefined;
}

export function Drawings({
  chart, series, host, drawings, onChange, mode, onModeChange, magnet,
  bars, interval, stock, futureSessions, readOnly = false,
}: Props) {
  const [selected, setSelected] = useState<number>();
  const [anchors, setAnchors] = useState<Point[]>([]);
  const [message, setMessage] = useState<string>();
  const [rulerResult, setRulerResult] = useState<RulerResult>();
  const [labelDraft, setLabelDraft] = useState('');
  const [colorDraft, setColorDraft] = useState<string>();
  const colorTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    if (colorTimer.current !== undefined) window.clearTimeout(colorTimer.current);
  }, []);
  const [history, setHistory] = useState<{ undo: Drawing[][]; redo: Drawing[][] }>({ undo: [], redo: [] });
  const paint = useRef<Paint>({ drawings });
  const timeCtx = useRef<TimeContext>({ bars, interval, stock, futureSessions });
  timeCtx.current = { bars, interval, stock, futureSessions };
  const redraw = useRef<() => void>(undefined);
  const drag = useRef<Drag>(undefined);
  const rulerDrag = useRef<RulerDrag>(undefined);
  const gate = useRef<HTMLDivElement>(null);
  const geometryCache = useRef(new WeakMap<Drawing, { key: string; frame: Geometry }>());
  const textContext = useRef<CanvasRenderingContext2D | null>(null);
  const drawing = selected === undefined ? undefined : drawings[selected];
  const active = !readOnly && mode !== 'cursor';
  const rulerFinished = mode === 'cursor' && rulerResult !== undefined;

  const primitive = useMemo<ISeriesPrimitive>(() => {
    const annotations: IPrimitivePaneRenderer = {
      draw(target) {
        target.useMediaCoordinateSpace(({ context, mediaSize: { width, height } }) => {
          const { drawings, selected, draft } = paint.current;
          drawings.forEach((saved, index) => {
            const item = index === selected && draft ? draft : saved;
            paintFrame(context, item, geometry(chart, series, timeCtx.current, item, width, height));
          });
        });
      },
    };
    const interaction: IPrimitivePaneRenderer = {
      draw(target) {
        target.useMediaCoordinateSpace(({ context, mediaSize: { width, height } }) => {
          const { drawings, selected, draft, preview, cursor } = paint.current;
          if (cursor) paintCrosshairGuides(context, chart, series, timeCtx.current, cursor, width, height);
          if (selected !== undefined && drawings[selected]) {
            const item = draft ?? drawings[selected];
            paintAnchors(context, item, geometry(chart, series, timeCtx.current, item, width, height), 4.5);
          }
          if (preview) paintFrame(context, preview, geometry(chart, series, timeCtx.current, preview, width, height), true);
        });
      },
    };
    const views = [{ renderer: () => annotations }, { zOrder: () => 'top' as const, renderer: () => interaction }];
    return {
      paneViews: () => views,
      attached: ({ requestUpdate }) => { redraw.current = requestUpdate; },
      detached: () => { redraw.current = undefined; },
    };
  }, [chart, series]);

  useLayoutEffect(() => {
    const element = chart.chartElement();
    series.attachPrimitive(primitive);
    if (!textContext.current) {
      textContext.current = document.createElement('canvas').getContext('2d');
      if (textContext.current) textContext.current.font = font;
    }
    return () => {
      if (host.contains(element)) series.detachPrimitive(primitive);
      else redraw.current = undefined;
    };
  }, [chart, series, host, primitive]);

  useEffect(() => {
    setAnchors([]);
    setMessage(undefined);
    if (mode !== 'edit') {
      paint.current.selected = undefined;
      setSelected(undefined);
    }
    if (mode !== 'cursor') setRulerResult(undefined);
    paint.current.preview = undefined;
    paint.current.draft = undefined;
    paint.current.cursor = undefined;
    drag.current = undefined;
    rulerDrag.current = undefined;
    redraw.current?.();
  }, [mode]);

  useLayoutEffect(() => {
    paint.current.drawings = drawings;
    if (selected !== undefined && !drawings[selected]) {
      paint.current.selected = undefined;
      paint.current.draft = undefined;
      drag.current = undefined;
      setSelected(undefined);
    } else {
      paint.current.selected = !readOnly && (mode === 'edit' || mode === 'cursor') ? selected : undefined;
    }
    redraw.current?.();
  }, [chart, drawings, mode, readOnly, selected, bars, interval, stock, futureSessions]);

  useLayoutEffect(() => {
    const overlay = gate.current;
    if (!active || !overlay) return;
    const element = chart.chartElement();
    const scale = chart.timeScale();
    let frame = 0;
    let last = '';
    function align() {
      frame = 0;
      if (!host.contains(element) || !overlay) return;
      const { width, height } = chart.paneSize(0);
      const left = chart.priceScale('left').width();
      const layout = `${left}/${width}/${height}`;
      if (layout !== last) {
        overlay.style.left = `${left}px`;
        overlay.style.width = `${width}px`;
        overlay.style.height = `${height}px`;
        last = layout;
      }
    }
    function scheduleAlign() {
      if (!frame) frame = window.requestAnimationFrame(align);
    }
    align();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleAlign) : undefined;
    observer?.observe(host);
    scale.subscribeSizeChange(scheduleAlign);
    return () => {
      observer?.disconnect();
      scale.unsubscribeSizeChange(scheduleAlign);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [active, chart, host]);

  useLayoutEffect(() => {
    if (!rulerFinished) return;
    function dismissRuler() {
      setRulerResult(undefined);
      paint.current.preview = undefined;
      redraw.current?.();
    }
    host.addEventListener('pointerdown', dismissRuler, true);
    host.addEventListener('wheel', dismissRuler, { capture: true, passive: true });
    return () => {
      host.removeEventListener('pointerdown', dismissRuler, true);
      host.removeEventListener('wheel', dismissRuler, true);
    };
  }, [host, rulerFinished]);

  useEffect(() => {
    if (readOnly && mode !== 'cursor') onModeChange('cursor');
  }, [readOnly, mode, onModeChange]);

  function clearDraft() {
    setAnchors([]);
    setMessage(undefined);
    setRulerResult(undefined);
    paint.current.preview = undefined;
    paint.current.draft = undefined;
    paint.current.cursor = undefined;
    drag.current = undefined;
    rulerDrag.current = undefined;
    redraw.current?.();
  }

  function changeMode(next: DrawingMode) {
    onModeChange(next);
    if (next !== 'edit') {
      paint.current.selected = undefined;
      setSelected(undefined);
    }
    clearDraft();
  }

  function select(index?: number) {
    if (colorTimer.current !== undefined) {
      window.clearTimeout(colorTimer.current);
      colorTimer.current = undefined;
    }
    paint.current.selected = !readOnly && (mode === 'edit' || mode === 'cursor') ? index : undefined;
    setSelected(index);
    setLabelDraft(index === undefined ? '' : paint.current.drawings[index]?.text ?? 'Etiket');
    setColorDraft(undefined);
    redraw.current?.();
  }

  function commit(next: Drawing[]) {
    const previous = paint.current.drawings;
    setHistory(history => ({ undo: [...history.undo.slice(-39), previous], redo: [] }));
    paint.current.drawings = next;
    onChange(next);
    redraw.current?.();
  }

  function stepHistory(direction: 'undo' | 'redo') {
    const next = history[direction].at(-1);
    if (!next) return;
    const previous = paint.current.drawings;
    setHistory(direction === 'undo'
      ? { undo: history.undo.slice(0, -1), redo: [...history.redo, previous] }
      : { undo: [...history.undo, previous], redo: history.redo.slice(0, -1) });
    select();
    clearDraft();
    paint.current.drawings = next;
    onChange(next);
    redraw.current?.();
  }

  function update(index: number, patch: Partial<Drawing>) {
    const current = paint.current.drawings[index];
    if (!current || Object.entries(patch).every(([key, value]) => current[key as keyof Drawing] === value)) return;
    commit(paint.current.drawings.map((item, i) => i === index ? { ...item, ...patch } : item));
  }

  function remove() {
    if (selected === undefined) return;
    commit(paint.current.drawings.filter((_, index) => index !== selected));
    select();
    clearDraft();
  }

  const stepHistoryRef = useRef<(direction: 'undo' | 'redo') => void>(undefined);
  stepHistoryRef.current = stepHistory;
  const hasUndo = history.undo.length > 0;
  const hasRedo = history.redo.length > 0;

  useEffect(() => {
    if (readOnly || (!hasUndo && !hasRedo)) return;
    function undoRedo(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || (!event.ctrlKey && !event.metaKey)) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable], dialog[open]')) return;
      const key = event.key.toLowerCase();
      if (key === 'z' || key === 'y') {
        const direction = key === 'y' || event.shiftKey ? 'redo' : 'undo';
        if ((direction === 'undo' && hasUndo) || (direction === 'redo' && hasRedo)) {
          event.preventDefault();
          stepHistoryRef.current?.(direction);
        }
      }
    }
    window.addEventListener('keydown', undoRedo);
    return () => window.removeEventListener('keydown', undoRedo);
  }, [readOnly, hasUndo, hasRedo]);

  function shortcuts(event: KeyboardEvent<HTMLElement>) {
    if ((event.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return;
    if (event.key.toLowerCase() === 'delete' && mode === 'edit' && selected !== undefined) {
      event.preventDefault();
      remove();
    }
  }

  function pointInPane(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return xy(event.clientX - rect.left, event.clientY - rect.top);
  }

  function placement(tool: DrawingTool, cursor: XY, placed = anchors): Drawing | undefined {
    const coordinatePrice = series.coordinateToPrice(cursor.y);
    const time = isPositionDrawing(tool) && placed.length === 2 ? placed[1].time : timeAt(chart, series, timeCtx.current, cursor.x);
    if (time === undefined || !finite(coordinatePrice)) return undefined;
    let value: number = coordinatePrice;
    if (magnet) {
      const index = chart.timeScale().timeToIndex(time as UTCTimestamp);
      const candle = index === null ? undefined : series.dataByIndex(index);
      const fields = candle as Record<string, unknown> | undefined;
      const candidates = ['open', 'high', 'low', 'close', 'value']
        .map(field => fields?.[field]).filter((item): item is number => typeof item === 'number');
      const nearest = candidates.reduce((best, item) => Math.abs(item - coordinatePrice) < Math.abs(best - coordinatePrice) ? item : best, Infinity);
      const y = Number.isFinite(nearest) ? series.priceToCoordinate(nearest) : null;
      if (finite(y) && Math.abs(y - cursor.y) <= 15) value = nearest;
    }
    // Single-click TradingView Long/Short position templates
    if ((tool === 'longPosition' || tool === 'shortPosition') && placed.length === 0) {
      const paneH = chart.paneSize(0).height || 320;
      const topP = series.coordinateToPrice(0);
      const botP = series.coordinateToPrice(paneH);
      const span = finite(topP) && finite(botP) && Math.abs(topP - botP) > 0
        ? Math.abs(topP - botP) * 0.14 : Math.max(value * 0.02, 1e-6);
      const riskSpan = span * 0.5;
      const rightTime = projectedChartTime(time, 14, timeCtx.current.interval, timeCtx.current.stock, timeCtx.current.futureSessions);
      const targetPrice = tool === 'longPosition' ? value + span : Math.max(value * 0.0001, value - span);
      const stopPrice = tool === 'longPosition' ? Math.max(value * 0.0001, value - riskSpan) : value + riskSpan;
      return {
        tool,
        a: { time, price: value },
        b: { time: rightTime, price: targetPrice },
        c: { time: rightTime, price: stopPrice },
      };
    }
    return fromPoints(tool, [...placed, { time, price: value }]);
  }

  function rulerPreview(anchor: Point, cursor: XY) {
    const candidate = placement('measure', cursor, [anchor]);
    const measured = candidate?.b && valid(candidate) ? candidate : undefined;
    paint.current.preview = measured ?? fromPoints('measure', [anchor]);
    if (measured?.b) {
      const { isUp, percentText, deltaText } = formatMeasureParts(anchor, measured.b);
      setRulerResult({
        isUp,
        percentText: percentText || deltaText,
        detailText: `${deltaText} · ${dateChange(chart, timeCtx.current, anchor, measured.b)}`,
      });
    } else {
      setRulerResult(undefined);
    }
    redraw.current?.();
    return Boolean(measured);
  }

  function hit(cursor: XY) {
    const { width, height } = chart.paneSize(0);
    const items = paint.current.drawings;
    const activeIndex = paint.current.selected;
    const range = chart.timeScale().getVisibleLogicalRange();
    const probe = series.coordinateToPrice(0);
    const geomKey = `${width}x${height}:${range?.from ?? ''}:${range?.to ?? ''}:${timeCtx.current.bars.length}:${timeCtx.current.interval}:${timeCtx.current.stock}:${probe ?? ''}`;
    const cache = geometryCache.current;
    function frameFor(item: Drawing) {
      const cached = cache.get(item);
      if (cached && cached.key === geomKey) return cached.frame;
      const frame = geometry(chart, series, timeCtx.current, item, width, height);
      cache.set(item, { key: geomKey, frame });
      return frame;
    }
    function nearestHandle(frame: Geometry) {
      let best: { key: Anchor; dist: number } | undefined;
      for (const key of anchorKeys) {
        const pt = frame.anchors[key];
        if (!pt) continue;
        const dist = Math.hypot(cursor.x - pt.x, cursor.y - pt.y);
        if (dist <= 9 && (!best || dist < best.dist)) best = { key, dist };
      }
      return best;
    }
    if (activeIndex !== undefined && items[activeIndex]) {
      const frame = frameFor(items[activeIndex]);
      const nearest = nearestHandle(frame);
      if (nearest) {
        const { a, b } = frame.anchors;
        if (a && b && Math.hypot(a.x - b.x, a.y - b.y) < 24) {
          const midDist = Math.hypot(cursor.x - (a.x + b.x) / 2, cursor.y - (a.y + b.y) / 2);
          if (midDist < nearest.dist) return { index: activeIndex };
        }
        return { index: activeIndex, anchor: nearest.key };
      }
      if (hitDrawing(frame, cursor, textContext.current)) return { index: activeIndex };
    }
    for (let index = items.length - 1; index >= 0; index--) {
      if (index === activeIndex) continue;
      const frame = frameFor(items[index]);
      if (hitDrawing(frame, cursor, textContext.current) || nearestHandle(frame)) return { index };
    }
    return undefined;
  }

  const selectRef = useRef(select);
  selectRef.current = select;
  const updateRef = useRef(update);
  updateRef.current = update;
  const removeRef = useRef(remove);
  removeRef.current = remove;
  const hitRef = useRef(hit);
  hitRef.current = hit;

  useEffect(() => {
    if (readOnly || selected === undefined || (mode !== 'cursor' && mode !== 'edit')) return;
    function deleteKey(event: globalThis.KeyboardEvent) {
      if (event.defaultPrevented || (event.key !== 'Delete' && event.key !== 'Backspace')) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('textarea, [contenteditable], dialog[open], input:not([type="color"]):not([type="button"])')) return;
      event.preventDefault();
      removeRef.current();
    }
    window.addEventListener('keydown', deleteKey);
    return () => window.removeEventListener('keydown', deleteKey);
  }, [readOnly, selected, mode]);

  useEffect(() => {
    if (readOnly || mode !== 'cursor') return;
    const setHostCursor = (state: '' | 'hover' | 'anchor' | 'dragging') => {
      host.classList.toggle('drawing-hover', state === 'hover');
      host.classList.toggle('drawing-hover-anchor', state === 'anchor');
      host.classList.toggle('drawing-dragging', state === 'dragging');
    };
    const paneOffset = (clientX: number, clientY: number) => {
      const rect = host.getBoundingClientRect();
      const left = chart.priceScale('left').width();
      return { point: xy(clientX - rect.left - left, clientY - rect.top), size: chart.paneSize(0) };
    };
    const panePoint = (clientX: number, clientY: number): XY | undefined => {
      const { point, size: { width, height } } = paneOffset(clientX, clientY);
      return point.x >= 0 && point.x <= width && point.y >= 0 && point.y <= height ? point : undefined;
    };
    const insideIgnoredUi = (target: EventTarget | null) =>
      target instanceof Element && Boolean(target.closest('.drawing-inspector, .chart-legend, .axis-alarm, .chart-latest, .chart-corner-tools, .chart-context-menu, button, select, input'));

    let hoverFrame = 0;
    let pendingHover: { clientX: number; clientY: number; target: EventTarget | null } | undefined;
    const cancelHover = () => {
      if (hoverFrame) {
        window.cancelAnimationFrame(hoverFrame);
        hoverFrame = 0;
      }
      pendingHover = undefined;
    };
    const startDragWindowListeners = () => {
      window.addEventListener('pointermove', onWindowPointerMove);
      window.addEventListener('pointerup', onWindowPointerUp);
      window.addEventListener('pointercancel', onWindowPointerCancel);
    };
    const stopDragWindowListeners = () => {
      window.removeEventListener('pointermove', onWindowPointerMove);
      window.removeEventListener('pointerup', onWindowPointerUp);
      window.removeEventListener('pointercancel', onWindowPointerCancel);
    };

    function onHostPointerDown(event: globalThis.PointerEvent) {
      if (event.button !== 0 || !event.isPrimary || insideIgnoredUi(event.target)) return;
      const cursor = panePoint(event.clientX, event.clientY);
      if (!cursor) return;
      const match = hitRef.current(cursor);
      if (match) {
        cancelHover();
        event.preventDefault();
        event.stopPropagation();
        selectRef.current(match.index);
        drag.current = { ...match, pointer: event.pointerId, start: cursor, drawing: paint.current.drawings[match.index] };
        setHostCursor('dragging');
        startDragWindowListeners();
        try { host.setPointerCapture(event.pointerId); } catch {}
      } else if (paint.current.selected !== undefined) {
        selectRef.current(undefined);
      }
    }
    function blockChartPan(event: MouseEvent | TouchEvent) {
      if (drag.current) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if ('button' in event && event.button !== 0) return;
      if ('touches' in event && event.touches.length !== 1) return;
      if (insideIgnoredUi(event.target) || !paint.current.drawings.length) return;
      const clientX = 'touches' in event ? event.touches[0].clientX : event.clientX;
      const clientY = 'touches' in event ? event.touches[0].clientY : event.clientY;
      const cursor = panePoint(clientX, clientY);
      if (cursor && hitRef.current(cursor)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
    function blockChartDragMove(event: MouseEvent | TouchEvent) {
      if (drag.current) event.stopPropagation();
    }
    function onHostHoverMove(event: globalThis.PointerEvent) {
      if (!event.isPrimary || drag.current) return;
      if (insideIgnoredUi(event.target) || !paint.current.drawings.length) {
        cancelHover();
        setHostCursor('');
        return;
      }
      pendingHover = { clientX: event.clientX, clientY: event.clientY, target: event.target };
      if (!hoverFrame) {
        hoverFrame = window.requestAnimationFrame(() => {
          hoverFrame = 0;
          const next = pendingHover;
          pendingHover = undefined;
          if (!next || drag.current) return;
          if (!(next.target instanceof Node) || !host.contains(next.target)) {
            setHostCursor('');
            return;
          }
          const cursor = panePoint(next.clientX, next.clientY);
          const match = cursor ? hitRef.current(cursor) : undefined;
          setHostCursor(match?.anchor ? 'anchor' : match ? 'hover' : '');
        });
      }
    }
    function onWindowPointerMove(event: globalThis.PointerEvent) {
      if (!event.isPrimary) return;
      const movement = drag.current;
      if (movement?.pointer === event.pointerId) {
        const cursor = paneOffset(event.clientX, event.clientY).point;
        const next = movedDrawing(chart, series, timeCtx.current, movement, cursor);
        if (next) paint.current.draft = next;
        redraw.current?.();
      }
    }
    function finishDrag(event: globalThis.PointerEvent, save: boolean) {
      const movement = drag.current;
      if (movement?.pointer !== event.pointerId) return;
      stopDragWindowListeners();
      const draft = paint.current.draft;
      if (save && draft && anchorKeys.some(key => {
        const before = movement.drawing[key];
        const after = draft[key];
        return before?.price !== after?.price || before?.time !== after?.time;
      })) updateRef.current(movement.index, draft);
      paint.current.draft = undefined;
      drag.current = undefined;
      try { if (host.hasPointerCapture(event.pointerId)) host.releasePointerCapture(event.pointerId); } catch {}
      const cursor = panePoint(event.clientX, event.clientY);
      const match = cursor ? hitRef.current(cursor) : undefined;
      setHostCursor(match?.anchor ? 'anchor' : match ? 'hover' : '');
      redraw.current?.();
    }
    function onWindowPointerUp(event: globalThis.PointerEvent) { finishDrag(event, true); }
    function onWindowPointerCancel(event: globalThis.PointerEvent) { finishDrag(event, false); }
    function onHostLeave() {
      cancelHover();
      if (!drag.current) setHostCursor('');
    }

    host.addEventListener('pointerdown', onHostPointerDown, true);
    host.addEventListener('pointermove', onHostHoverMove);
    host.addEventListener('mousedown', blockChartPan, true);
    host.addEventListener('touchstart', blockChartPan, { capture: true, passive: false });
    host.addEventListener('pointerleave', onHostLeave);
    window.addEventListener('mousemove', blockChartDragMove, true);
    window.addEventListener('touchmove', blockChartDragMove, true);
    return () => {
      cancelHover();
      stopDragWindowListeners();
      host.removeEventListener('pointerdown', onHostPointerDown, true);
      host.removeEventListener('pointermove', onHostHoverMove);
      host.removeEventListener('mousedown', blockChartPan, true);
      host.removeEventListener('touchstart', blockChartPan, true);
      host.removeEventListener('pointerleave', onHostLeave);
      window.removeEventListener('mousemove', blockChartDragMove, true);
      window.removeEventListener('touchmove', blockChartDragMove, true);
      setHostCursor('');
    };
  }, [chart, series, host, mode, readOnly]);

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || event.target !== event.currentTarget || !event.isPrimary || mode === 'cursor') return;
    event.currentTarget.focus({ preventScroll: true });
    const cursor = pointInPane(event);
    paint.current.cursor = cursor;
    if (mode === 'ruler') {
      const anchor = anchors[0] ?? placement('measure', cursor, [])?.a;
      if (!anchor) {
        setMessage('Bir mumun üzerinde başlangıç seç');
        return;
      }
      rulerDrag.current = { pointer: event.pointerId, start: cursor, anchor, finishing: anchors.length > 0 };
      setMessage(undefined);
      setAnchors([anchor]);
      rulerPreview(anchor, cursor);
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
      return;
    }
    if (mode === 'edit') {
      const match = hit(cursor);
      select(match?.index);
      if (match) {
        drag.current = { ...match, pointer: event.pointerId, start: cursor, drawing: paint.current.drawings[match.index] };
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
        event.currentTarget.style.cursor = 'grabbing';
      }
      return;
    }
    const candidate = placement(mode, cursor);
    if (!candidate || !valid(candidate)) {
      setMessage(candidate ? 'Geçerli bir fiyat ve zaman noktası seç' : 'Bir fiyat barının üzerinde nokta seç');
      return;
    }
    const next = anchorKeys.flatMap(key => candidate[key] ?? []);
    const isOneClickPosition = mode === 'longPosition' || mode === 'shortPosition';
    if (!isOneClickPosition && next.length < drawingTools[mode].steps.length) {
      setAnchors(next);
      setMessage(undefined);
      paint.current.preview = candidate;
      redraw.current?.();
      return;
    }
    const index = paint.current.drawings.length;
    commit([...paint.current.drawings, candidate]);
    changeMode('cursor');
    select(index);
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || !event.isPrimary || mode === 'cursor') return;
    const cursor = pointInPane(event);
    paint.current.cursor = cursor;
    if (mode === 'ruler') {
      const anchor = rulerDrag.current?.anchor ?? anchors[0];
      if (anchor) rulerPreview(anchor, cursor);
      else redraw.current?.();
      return;
    }
    if (mode === 'edit') {
      const movement = drag.current;
      if (movement?.pointer === event.pointerId) {
        const next = movedDrawing(chart, series, timeCtx.current, movement, cursor);
        if (next) paint.current.draft = next;
        redraw.current?.();
      } else {
        const match = hit(cursor);
        event.currentTarget.style.cursor = match?.anchor ? 'crosshair' : match ? 'grab' : 'default';
        redraw.current?.();
      }
      return;
    }
    const candidate = placement(mode, cursor);
    paint.current.preview = candidate && valid(candidate) ? candidate : anchors.length ? fromPoints(mode, anchors) : undefined;
    redraw.current?.();
  }

  function pointerEnd(event: PointerEvent<HTMLDivElement>, save: boolean) {
    const gesture = rulerDrag.current;
    if (gesture?.pointer === event.pointerId) {
      rulerDrag.current = undefined;
      if (!save) {
        clearDraft();
        return;
      }
      const cursor = pointInPane(event);
      const dragged = Math.hypot(cursor.x - gesture.start.x, cursor.y - gesture.start.y) >= 4;
      if ((dragged || gesture.finishing) && rulerPreview(gesture.anchor, cursor)) {
        setAnchors([]);
        paint.current.cursor = undefined;
        onModeChange('cursor');
      }
      return;
    }
    const movement = drag.current;
    if (movement?.pointer !== event.pointerId) return;
    const draft = paint.current.draft;
    if (save && draft && anchorKeys.some(key => {
      const before = movement.drawing[key];
      const after = draft[key];
      return before?.price !== after?.price || before?.time !== after?.time;
    })) update(movement.index, draft);
    paint.current.draft = undefined;
    drag.current = undefined;
    event.currentTarget.style.cursor = 'grab';
    redraw.current?.();
  }

  function pointerLeave() {
    paint.current.cursor = undefined;
    if (mode === 'cursor' || mode === 'edit') {
      redraw.current?.();
      return;
    }
    if (mode === 'ruler') {
      if (rulerDrag.current) return;
      setRulerResult(undefined);
    }
    paint.current.preview = anchors.length ? fromPoints(mode === 'ruler' ? 'measure' : mode, anchors) : undefined;
    redraw.current?.();
  }

  if (readOnly) return null;
  const currentTool = mode === 'cursor' || mode === 'edit' || mode === 'ruler' ? undefined : drawingTools[mode];
  const inspector = (mode === 'edit' || (mode === 'cursor' && selected !== undefined && !!drawing)) && <div
    className={`drawing-inspector${mode === 'cursor' ? ' drawing-inspector-floating' : ''}`}
    onPointerDown={event => event.stopPropagation()}
    onMouseDown={event => event.stopPropagation()}
    onContextMenu={event => event.stopPropagation()}>
    <select aria-label="Düzenlenecek çizim" value={selected ?? ''} onChange={event => select(event.target.value === '' ? undefined : Number(event.target.value))}>
      <option value="">Çizim seç</option>
      {drawings.map((item, index) => <option key={index} value={index}>{drawingTools[item.tool]?.label ?? 'Çizim'} {index + 1}</option>)}
    </select>
    {drawing && selected !== undefined && <>
      <input className="drawing-color" type="color" title="Çizim rengi" aria-label="Çizim rengi" value={colorDraft ?? drawing.color ?? defaultColor(drawing.tool)} onChange={event => {
        const nextColor = event.target.value;
        setColorDraft(nextColor);
        paint.current.draft = { ...(paint.current.draft ?? drawing), color: nextColor };
        redraw.current?.();
        if (colorTimer.current !== undefined) window.clearTimeout(colorTimer.current);
        colorTimer.current = window.setTimeout(() => {
          colorTimer.current = undefined;
          paint.current.draft = undefined;
          update(selected, { color: nextColor });
          setColorDraft(undefined);
        }, 150);
      }} onBlur={() => {
        if (colorTimer.current !== undefined) {
          window.clearTimeout(colorTimer.current);
          colorTimer.current = undefined;
        }
        if (colorDraft !== undefined) {
          paint.current.draft = undefined;
          update(selected, { color: colorDraft });
          setColorDraft(undefined);
        }
      }} />
      <select title="Çizgi kalınlığı" aria-label="Çizgi kalınlığı" value={drawing.width ?? 1} onChange={event => update(selected, { width: Number(event.target.value) as 1 | 2 | 3 })}>
        <option value={1}>1 px</option><option value={2}>2 px</option><option value={3}>3 px</option>
      </select>
      <button type="button" title="Kesikli çizgi" aria-label="Kesikli çizgi" aria-pressed={isDashed(drawing)} onClick={() => update(selected, { dash: !isDashed(drawing) })}><span className="drawing-dash" /></button>
      {isTextDrawing(drawing.tool) && <input className="drawing-label" aria-label="Etiket metni" value={labelDraft} maxLength={72} onChange={event => setLabelDraft(event.target.value)} onBlur={() => update(selected, { text: labelDraft.trim() || 'Etiket' })} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />}
      <button type="button" className="drawing-delete" title="Çizimi sil" aria-label="Çizimi sil" onClick={remove}><Trash2 size={15} /></button>
    </>}
  </div>;

  return <>
    {rulerFinished && rulerResult && <div className={`drawing-tip drawing-ruler-result drawing-ruler-finished ${rulerResult.isUp ? 'is-up' : 'is-down'}`} role="status">
      <strong className="ruler-big-pct">{rulerResult.percentText}</strong><span>{rulerResult.detailText}</span>
    </div>}
    {mode === 'cursor' && inspector}
    {active && <div ref={gate} tabIndex={-1} className={`drawing-gate${mode === 'edit' ? ' drawing-gate-edit' : ''}`} aria-label="Grafik çizim alanı"
      onKeyDown={shortcuts} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerLeave={pointerLeave} onPointerUp={event => pointerEnd(event, true)} onPointerCancel={event => pointerEnd(event, false)} onLostPointerCapture={event => pointerEnd(event, false)}>
      {currentTool && <div className="drawing-tip" role="status"><strong>{currentTool.label}</strong><span>{message ?? currentTool.steps[anchors.length]}</span></div>}
      {mode === 'ruler' && <div className={`drawing-tip drawing-ruler-result ${rulerResult ? (rulerResult.isUp ? 'is-up' : 'is-down') : ''}`} role="status" aria-live="off">
        {rulerResult
          ? <><strong className="ruler-big-pct">{rulerResult.percentText}</strong><span>{rulerResult.detailText}</span></>
          : <><strong>Cetvel</strong><span>{message ?? (anchors.length ? 'Bitişi seç' : 'Sürükle veya iki nokta seç')}</span></>}
      </div>}
      {mode === 'edit' && inspector}
    </div>}
  </>;
}
