import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDownUp, ArrowRightToLine, ArrowUpRight, ChevronRight, Circle, Crosshair, GitCommitHorizontal,
  Layers2, Magnet, Minus, MoveDiagonal, PencilRuler, Redo2, Ruler, Square, Target, Trash2,
  TrendingUp, Type, Undo2, UnfoldVertical, type LucideIcon,
} from 'lucide-react';
import { type IChartApi, type IPrimitivePaneRenderer, type ISeriesApi, type ISeriesPrimitive, type SeriesType, type UTCTimestamp } from 'lightweight-charts';
import { percent, price, type Drawing, type DrawingTool, type Point } from './data';
import './drawings.css';

type Props = {
  chart: IChartApi;
  series: ISeriesApi<SeriesType>;
  toolbar: HTMLDivElement;
  host: HTMLDivElement;
  drawings: Drawing[];
  onChange: (drawings: Drawing[]) => void;
  readOnly?: boolean;
};

type XY = { x: number; y: number };
type Anchor = 'a' | 'b' | 'c';
type Mode = 'cursor' | 'edit' | DrawingTool;
type Path = { points: XY[]; fill?: number; color?: string; closed?: boolean };
type Tag = { at: XY; text: string; align?: CanvasTextAlign; plate?: boolean };
type Geometry = { anchors: Partial<Record<Anchor, XY>>; paths: Path[]; tags: Tag[] };
type Paint = { drawings: Drawing[]; selected?: number; preview?: Drawing; draft?: Drawing };
type Drag = { pointer: number; index: number; anchor?: Anchor; start: XY; drawing: Drawing };

const tools: Record<DrawingTool, { label: string; icon: LucideIcon; steps: string[]; color?: string }> = {
  price: { label: 'Yatay çizgi', icon: Minus, steps: ['Fiyat seviyesini seç'] },
  priceRay: { label: 'Yatay ışın', icon: ArrowRightToLine, steps: ['Başlangıç seviyesini seç'] },
  vertical: { label: 'Dikey çizgi', icon: UnfoldVertical, steps: ['Zamanı seç'] },
  trend: { label: 'Trend çizgisi', icon: TrendingUp, steps: ['Başlangıcı seç', 'Bitişi seç'] },
  ray: { label: 'Trend ışını', icon: ArrowUpRight, steps: ['Başlangıcı seç', 'Yönü seç'] },
  extended: { label: 'Sonsuz çizgi', icon: MoveDiagonal, steps: ['İlk noktayı seç', 'Yönü seç'] },
  rect: { label: 'Dikdörtgen', icon: Square, steps: ['İlk köşeyi seç', 'Karşı köşeyi seç'], color: '#85f0d4' },
  fib: { label: 'Fibonacci', icon: Layers2, steps: ['Başlangıcı seç', 'Bitişi seç'], color: '#cba5ea' },
  label: { label: 'Metin etiketi', icon: Type, steps: ['Etiket konumunu seç'], color: '#c2d8f4' },
  measure: { label: 'Fiyat ve zaman aralığı', icon: Ruler, steps: ['Başlangıcı seç', 'Bitişi seç'], color: '#91bcfa' },
  risk: { label: 'Risk / getiri', icon: Target, steps: ['Giriş seviyesini seç', 'Hedefi seç', 'Girişin karşı tarafında stop seç'], color: '#c2d8f4' },
  channel: { label: 'Paralel kanal', icon: ArrowDownUp, steps: ['İlk noktayı seç', 'Taban çizgisinin sonunu seç', 'Paralel kenarı seç'], color: '#85f0d4' },
  arrow: { label: 'Ok çizgisi', icon: ArrowUpRight, steps: ['Başlangıcı seç', 'Ok ucunu seç'] },
  ellipse: { label: 'Elips', icon: Circle, steps: ['İlk köşeyi seç', 'Karşı köşeyi seç'], color: '#85f0d4' },
  fibExtension: { label: 'Fibonacci uzatma', icon: Layers2, steps: ['Hareketin başını seç', 'Hareketin sonunu seç', 'Projeksiyon başlangıcını seç'], color: '#cba5ea' },
  fibTime: { label: 'Fibonacci zaman bölgeleri', icon: UnfoldVertical, steps: ['Başlangıcı seç', 'İkinci zamanı seç'], color: '#cba5ea' },
  fork: { label: 'Andrews dirgeni', icon: ArrowDownUp, steps: ['Kök noktayı seç', 'Birinci dönüşü seç', 'İkinci dönüşü seç'], color: '#91bcfa' },
};
const groups: [string, DrawingTool[]][] = [
  ['Çizgiler', ['trend', 'ray', 'extended', 'price', 'priceRay', 'vertical', 'arrow']],
  ['Fibonacci', ['fib', 'fibExtension', 'fibTime']],
  ['Şekil ve kanal', ['rect', 'ellipse', 'channel', 'fork']],
  ['Ölçüm ve not', ['risk', 'measure', 'label']],
];
const anchorKeys: Anchor[] = ['a', 'b', 'c'];
const levels = [0, .236, .382, .5, .618, .786, 1];
const font = '12px "Segoe UI Variable", "Segoe UI", sans-serif';
const defaultColor = (tool: DrawingTool) => tools[tool]?.color ?? '#efc87c';
const isDashed = (drawing: Drawing) => drawing.dash ?? ['price', 'fib'].includes(drawing.tool);
const xy = (x: number, y: number): XY => ({ x, y });
const finite = (value: number | null): value is number => value !== null && Number.isFinite(value);

function timeAt(chart: IChartApi, series: ISeriesApi<SeriesType>, x: number) {
  const index = chart.timeScale().coordinateToLogical(x);
  const bar = index === null ? null : series.dataByIndex(index);
  return typeof bar?.time === 'number' ? bar.time : undefined;
}

function project(chart: IChartApi, series: ISeriesApi<SeriesType>, point: Point) {
  const x = chart.timeScale().timeToCoordinate(point.time as UTCTimestamp);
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

function geometry(chart: IChartApi, series: ISeriesApi<SeriesType>, drawing: Drawing, width: number, height: number): Geometry {
  const { tool } = drawing;
  const frame: Geometry = { anchors: {}, paths: [], tags: [] };
  const { anchors, paths, tags } = frame;
  const point = (p?: Point) => p && project(chart, series, p);
  let a = point(drawing.a);
  const b = point(drawing.b);
  const c = point(drawing.c);
  const line = (...points: XY[]) => paths.push({ points });
  const fillBox = (a: XY, b: XY, fill = .10, color?: string) => paths.push({ points: box(a, b), fill, color, closed: true });

  if (tool === 'price') {
    const y = series.priceToCoordinate(drawing.a.price);
    if (finite(y)) {
      a = xy(a && a.x >= 8 && a.x <= width - 8 ? a.x : width / 2, y);
      line(xy(0, y), xy(width, y));
      tags.push({ at: xy(width - 6, y - 10), text: price(drawing.a.price), align: 'right', plate: true });
    }
  } else if (tool === 'vertical') {
    const x = chart.timeScale().timeToCoordinate(drawing.a.time as UTCTimestamp);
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
          fillBox(a, b);
          line(a, b);
          line(...arrow(a, b));
          line(...arrow(b, a));
          const delta = drawing.b.price - drawing.a.price;
          const change = drawing.a.price ? percent(100 * delta / drawing.a.price) : '';
          tags.push({ at: xy((a.x + b.x) / 2, Math.min(a.y, b.y) - 11), text: `${delta > 0 ? '+' : ''}${price(delta)}${change ? ` (${change})` : ''} · ${duration(drawing.b.time - drawing.a.time)}`, align: 'center', plate: true });
          break;
        }
        case 'risk': {
          const target = drawing.b.price - drawing.a.price;
          fillBox(a, b, .18, '#69dbc1');
          if (c && drawing.c) {
            const stop = drawing.c.price - drawing.a.price;
            fillBox(a, xy(b.x, c.y), .16, '#fa91a4');
            const multiple = stop ? ` · ${price(Math.abs(target / stop))}×` : '';
            tags.push({ at: xy((a.x + b.x) / 2, a.y - 11), text: `Giriş ${price(drawing.a.price)}${multiple}`, align: 'center', plate: true });
            tags.push({ at: xy((a.x + b.x) / 2, c.y), text: `Stop ${price(drawing.c.price)}`, align: 'center', plate: true });
          }
          line(a, xy(b.x, a.y));
          tags.push({ at: xy((a.x + b.x) / 2, b.y), text: `Hedef ${price(drawing.b.price)}`, align: 'center', plate: true });
          break;
        }
        case 'channel': {
          if (c && b.x !== a.x) {
            const offset = c.y - (a.y + (b.y - a.y) * (c.x - a.x) / (b.x - a.x));
            paths.push({ points: [a, b, xy(b.x, b.y + offset), xy(a.x, a.y + offset)], closed: true, fill: .09 });
          } else line(a, b);
          break;
        }
      }
    }
  }
  if (a) anchors.a = a;
  if (b) anchors.b = b;
  if (c) anchors.c = c;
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
  const opacity = preview ? .72 : 1;
  context.save();
  context.globalAlpha = opacity;
  context.lineWidth = drawing.width ?? 1;
  context.setLineDash(preview || isDashed(drawing) ? [5, 4] : []);
  context.lineJoin = 'round';
  for (const path of frame.paths) {
    if (!path.points.length) continue;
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
  context.font = font;
  context.textBaseline = 'middle';
  for (const tag of frame.tags) {
    const { at, text, align = 'left' } = tag;
    context.textAlign = align;
    if (tag.plate) {
      const width = context.measureText(text).width;
      const left = at.x - (align === 'right' ? width : align === 'center' ? width / 2 : 0);
      context.fillStyle = '#101c2def';
      context.fillRect(left - 4, at.y - 8, width + 8, 16);
    }
    context.fillStyle = color;
    context.fillText(text, at.x, at.y);
  }
  if (preview || drawing.tool === 'label') paintAnchors(context, drawing, frame, 2.75);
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
    if (distanceFromLine(p, a, b) <= 7) return true;
    if ((a.y > p.y) !== (b.y > p.y) && p.x < a.x + (b.x - a.x) * (p.y - a.y) / (b.y - a.y)) inside = !inside;
  }
  return !!path.fill && inside;
}

function hitDrawing(frame: Geometry, p: XY, textContext: CanvasRenderingContext2D | null) {
  return frame.paths.some(path => pathHit(p, path)) || frame.tags.some(({ at, text, align }) => {
    const width = textContext?.measureText(text).width ?? text.length * 7;
    const left = at.x - (align === 'right' ? width : align === 'center' ? width / 2 : 0);
    return Math.abs(at.y - p.y) <= 9 && p.x >= left - 4 && p.x <= left + width + 4;
  });
}

function valid(drawing: Drawing) {
  const { a, b, c, tool } = drawing;
  if (b && b.time === a.time && (tool !== 'measure' || b.price === a.price)) return false;
  if (b && ['rect', 'ellipse', 'fib', 'fibExtension', 'risk'].includes(tool) && b.price === a.price) return false;
  return tool !== 'risk' || !b || !c || (b.price - a.price) * (c.price - a.price) < 0;
}

function fromPoints(tool: DrawingTool, [a, b, c]: Point[]): Drawing {
  return { tool, a, b, c, ...(tool === 'label' ? { text: 'Etiket' } : {}) };
}

function movedDrawing(chart: IChartApi, series: ISeriesApi<SeriesType>, drag: Drag, point: XY) {
  const { drawing, anchor, start } = drag;
  const dx = point.x - start.x;
  const dy = point.y - start.y;
  const next = { ...drawing };
  for (const key of anchorKeys) {
    const from = drawing[key];
    if (!from || (anchor && anchor !== key)) continue;
    const moveX = dx !== 0 && drawing.tool !== 'price' && !(drawing.tool === 'risk' && anchor === 'c');
    const moveY = dy !== 0 && drawing.tool !== 'vertical';
    let { time, price } = from;
    if (moveX) {
      const x = chart.timeScale().timeToCoordinate(time as UTCTimestamp);
      const updated = finite(x) ? timeAt(chart, series, x + dx) : undefined;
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
  if (next.tool === 'risk' && next.b && next.c) next.c = { ...next.c, time: next.b.time };
  return valid(next) ? next : undefined;
}

export function Drawings({ chart, series, toolbar, host, drawings, onChange, readOnly = false }: Props) {
  const [mode, setMode] = useState<Mode>('cursor');
  const [selected, setSelected] = useState<number>();
  const [menuOpen, setMenuOpen] = useState(false);
  const [magnet, setMagnet] = useState(false);
  const [anchors, setAnchors] = useState<Point[]>([]);
  const [message, setMessage] = useState<string>();
  const [labelDraft, setLabelDraft] = useState('');
  const [history, setHistory] = useState<{ undo: Drawing[][]; redo: Drawing[][] }>({ undo: [], redo: [] });
  const paint = useRef<Paint>({ drawings });
  const redraw = useRef<() => void>(undefined);
  const drag = useRef<Drag>(undefined);
  const gate = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const textContext = useRef<CanvasRenderingContext2D | null>(null);
  const drawing = selected === undefined ? undefined : drawings[selected];
  const active = !readOnly && mode !== 'cursor';

  const primitive = useMemo<ISeriesPrimitive>(() => {
    const annotations: IPrimitivePaneRenderer = {
      draw(target) {
        target.useMediaCoordinateSpace(({ context, mediaSize: { width, height } }) => {
          const { drawings, selected, draft } = paint.current;
          drawings.forEach((saved, index) => {
            const item = index === selected && draft ? draft : saved;
            paintFrame(context, item, geometry(chart, series, item, width, height));
          });
        });
      },
    };
    const interaction: IPrimitivePaneRenderer = {
      draw(target) {
        target.useMediaCoordinateSpace(({ context, mediaSize: { width, height } }) => {
          const { drawings, selected, draft, preview } = paint.current;
          if (selected !== undefined && drawings[selected]) {
            const item = draft ?? drawings[selected];
            paintAnchors(context, item, geometry(chart, series, item, width, height), 4.5);
          }
          if (preview) paintFrame(context, preview, geometry(chart, series, preview, width, height), true);
        });
      },
    };
    // The native screenshot includes the annotations but omits the interactive layer.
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

  useLayoutEffect(() => {
    paint.current.drawings = drawings;
    paint.current.selected = !readOnly && mode === 'edit' ? selected : undefined;
    redraw.current?.();
  }, [chart, drawings, mode, readOnly, selected]);

  useLayoutEffect(() => {
    const overlay = gate.current;
    if (!active || !overlay) return;
    const element = chart.chartElement();
    let frame = 0;
    let last = '';
    function align() {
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
      frame = window.requestAnimationFrame(align);
    }
    align();
    return () => window.cancelAnimationFrame(frame);
  }, [active, chart, host]);

  useEffect(() => {
    if (!readOnly) return;
    changeMode('cursor');
  }, [readOnly]);

  useEffect(() => {
    if (!menuOpen) return;
    function outside(event: globalThis.PointerEvent) {
      if (!menu.current?.contains(event.target as Node)) setMenuOpen(false);
    }
    window.addEventListener('pointerdown', outside);
    return () => window.removeEventListener('pointerdown', outside);
  }, [menuOpen]);

  useEffect(() => {
    if (!active && !menuOpen) return;
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if ((event.target as HTMLElement | null)?.closest('dialog[open], [role="dialog"]')) return;
      if (menuOpen) setMenuOpen(false);
      else changeMode('cursor');
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [active, menuOpen]);

  function changeMode(next: Mode) {
    setMode(next);
    setMenuOpen(false);
    setSelected(undefined);
    clearDraft();
  }

  function clearDraft() {
    setAnchors([]);
    setMessage(undefined);
    paint.current.preview = undefined;
    paint.current.draft = undefined;
    drag.current = undefined;
    redraw.current?.();
  }

  function select(index?: number) {
    setSelected(index);
    setLabelDraft(index === undefined ? '' : paint.current.drawings[index]?.text ?? 'Etiket');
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

  function shortcuts(event: KeyboardEvent<HTMLElement>) {
    if ((event.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (key === 'z' || key === 'y') {
        const direction = key === 'y' || event.shiftKey ? 'redo' : 'undo';
        if (history[direction].length) {
          event.preventDefault();
          stepHistory(direction);
        }
      }
    } else if (key === 'delete' && mode === 'edit' && selected !== undefined) {
      event.preventDefault();
      remove();
    }
  }

  function pointInPane(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return xy(event.clientX - rect.left, event.clientY - rect.top);
  }

  function placement(tool: DrawingTool, cursor: XY) {
    const coordinatePrice = series.coordinateToPrice(cursor.y);
    const time = tool === 'risk' && anchors.length === 2 ? anchors[1].time : timeAt(chart, series, cursor.x);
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
    return fromPoints(tool, [...anchors, { time, price: value }]);
  }

  function hit(cursor: XY) {
    const { width, height } = chart.paneSize(0);
    const items = paint.current.drawings;
    function handles(frame: Geometry) {
      return anchorKeys.find(key => {
        const pt = frame.anchors[key];
        return pt && Math.hypot(cursor.x - pt.x, cursor.y - pt.y) <= 8;
      });
    }
    if (selected !== undefined && items[selected]) {
      const key = handles(geometry(chart, series, items[selected], width, height));
      if (key) return { index: selected, anchor: key };
    }
    for (let index = items.length - 1; index >= 0; index--) {
      const frame = geometry(chart, series, items[index], width, height);
      const key = handles(frame);
      if (key || hitDrawing(frame, cursor, textContext.current)) return { index, anchor: key };
    }
    return undefined;
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || event.target !== event.currentTarget || !event.isPrimary || mode === 'cursor') return;
    event.currentTarget.focus({ preventScroll: true });
    const cursor = pointInPane(event);
    if (mode === 'edit') {
      const match = hit(cursor);
      select(match?.index);
      if (match) {
        drag.current = { ...match, pointer: event.pointerId, start: cursor, drawing: paint.current.drawings[match.index] };
        event.currentTarget.setPointerCapture(event.pointerId);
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
    if (next.length < tools[mode].steps.length) {
      setAnchors(next);
      setMessage(undefined);
      paint.current.preview = candidate;
      redraw.current?.();
      return;
    }
    const index = paint.current.drawings.length;
    commit([...paint.current.drawings, candidate]);
    changeMode(mode === 'label' ? 'edit' : 'cursor');
    if (mode === 'label') select(index);
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || !event.isPrimary || mode === 'cursor') return;
    const cursor = pointInPane(event);
    if (mode === 'edit') {
      const movement = drag.current;
      if (movement?.pointer === event.pointerId) {
        const next = movedDrawing(chart, series, movement, cursor);
        if (next) paint.current.draft = next;
        redraw.current?.();
      } else {
        const match = hit(cursor);
        event.currentTarget.style.cursor = match?.anchor ? 'crosshair' : match ? 'grab' : 'default';
      }
      return;
    }
    const candidate = placement(mode, cursor);
    paint.current.preview = candidate && valid(candidate) ? candidate : anchors.length ? fromPoints(mode, anchors) : undefined;
    redraw.current?.();
  }

  function pointerEnd(event: PointerEvent<HTMLDivElement>, save: boolean) {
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
    if (mode === 'cursor' || mode === 'edit') return;
    paint.current.preview = anchors.length ? fromPoints(mode, anchors) : undefined;
    redraw.current?.();
  }

  if (readOnly) return null;
  const currentTool = mode === 'cursor' || mode === 'edit' ? undefined : tools[mode];
  const ToolIcon = currentTool?.icon ?? PencilRuler;
  return <>
    {createPortal(<div className="drawing-dock" aria-label="Çizim araçları" onKeyDown={shortcuts} onContextMenu={event => event.stopPropagation()}>
      <button className={`tool ${mode === 'cursor' ? 'active' : ''}`} type="button" aria-pressed={mode === 'cursor'} onClick={() => changeMode('cursor')} title="İmleç (Esc)" aria-label="İmleç"><Crosshair size={17} /></button>
      <div className="drawing-picker" ref={menu}>
        <button className={`tool ${currentTool || menuOpen ? 'active' : ''}`} type="button" aria-expanded={menuOpen} aria-controls={menuId} onClick={() => setMenuOpen(open => !open)} title={currentTool?.label ?? 'Çizim araçları'} aria-label="Çizim araçlarını aç"><ToolIcon size={17} /><ChevronRight size={8} className="drawing-picker-arrow" /></button>
        {menuOpen && <div className="drawing-menu" id={menuId} role="group" aria-label="Çizim türleri">
          {groups.map(([name, keys]) => <div key={name} role="group" aria-label={name}>
            <strong>{name}</strong>
            {keys.map(key => {
              const { label, icon: Icon } = tools[key];
              return <button type="button" key={key} aria-pressed={key === mode} onClick={() => changeMode(key)}><Icon size={15} /><span>{label}</span></button>;
            })}
          </div>)}
        </div>}
      </div>
      <button className={`tool ${magnet ? 'active' : ''}`} type="button" aria-pressed={magnet}
        title="Mum fiyatına yakala" aria-label="Mum fiyatına yakala" onClick={() => setMagnet(on => !on)}><Magnet size={17} /></button>
      <button className={`tool ${mode === 'edit' ? 'active' : ''}`} type="button" aria-pressed={mode === 'edit'} disabled={!drawings.length} onClick={() => changeMode(mode === 'edit' ? 'cursor' : 'edit')} title="Çizimleri düzenle" aria-label="Çizimleri düzenle"><GitCommitHorizontal size={18} /></button>
      <div className="drawing-tool-rule" />
      <button className="tool" type="button" onClick={() => stepHistory('undo')} disabled={!history.undo.length} title="Çizim işlemini geri al" aria-label="Çizim işlemini geri al"><Undo2 size={17} /></button>
      <button className="tool" type="button" onClick={() => stepHistory('redo')} disabled={!history.redo.length} title="Çizim işlemini yinele" aria-label="Çizim işlemini yinele"><Redo2 size={17} /></button>
    </div>, toolbar)}
    {active && <div ref={gate} tabIndex={-1} className={`drawing-gate${mode === 'edit' ? ' drawing-gate-edit' : ''}`} aria-label="Grafik çizim alanı"
      onKeyDown={shortcuts} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerLeave={pointerLeave} onPointerUp={event => pointerEnd(event, true)} onPointerCancel={event => pointerEnd(event, false)} onLostPointerCapture={event => pointerEnd(event, false)}>
      {currentTool && <div className="drawing-tip" role="status"><strong>{currentTool.label}</strong><span>{message ?? currentTool.steps[anchors.length]}</span></div>}
      {mode === 'edit' && <div className="drawing-inspector" onContextMenu={event => event.stopPropagation()}>
        <select aria-label="Düzenlenecek çizim" value={selected ?? ''} onChange={event => select(event.target.value === '' ? undefined : Number(event.target.value))}>
          <option value="">Çizim seç</option>
          {drawings.map((item, index) => <option key={index} value={index}>{tools[item.tool]?.label ?? 'Çizim'} {index + 1}</option>)}
        </select>
        {drawing && selected !== undefined && <>
          <input className="drawing-color" type="color" title="Çizim rengi" aria-label="Çizim rengi" value={drawing.color ?? defaultColor(drawing.tool)} onChange={event => update(selected, { color: event.target.value })} />
          <select title="Çizgi kalınlığı" aria-label="Çizgi kalınlığı" value={drawing.width ?? 1} onChange={event => update(selected, { width: Number(event.target.value) as 1 | 2 | 3 })}>
            <option value={1}>1 px</option><option value={2}>2 px</option><option value={3}>3 px</option>
          </select>
          <button type="button" title="Kesikli çizgi" aria-label="Kesikli çizgi" aria-pressed={isDashed(drawing)} onClick={() => update(selected, { dash: !isDashed(drawing) })}><span className="drawing-dash" /></button>
          {drawing.tool === 'label' && <input className="drawing-label" aria-label="Etiket metni" value={labelDraft} maxLength={72} onChange={event => setLabelDraft(event.target.value)} onBlur={() => update(selected, { text: labelDraft.trim() || 'Etiket' })} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} />}
          <button type="button" className="drawing-delete" title="Çizimi sil" aria-label="Çizimi sil" onClick={remove}><Trash2 size={15} /></button>
        </>}
      </div>}
    </div>}
  </>;
}
