import { lazy, Suspense, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import {
  AreaSeries, BarSeries, CandlestickSeries, HistogramSeries,
  LineSeries, LineStyle, PriceScaleMode, createChart,
  type IChartApi, type IPaneApi, type IPriceLine, type ISeriesApi, type MouseEventParams, type SeriesType, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import { ChevronsRight, ImageDown, Maximize, Plus } from 'lucide-react';
import { findBarIndex } from './binary-search';
import { baseChartOptions } from './chart-theme';
import { livePrice, price, type Bar, type ChartType, type Drawing, type Interval } from './data';
import { localChartTick, projectedChartTime, projectedTimeLabel } from './chart-time';
import { sessionLabels, StockSessionShading } from './stock-sessions';
import { ChartIndicators, IndicatorLegends, OverlayIndicatorValues, type DeltaPane } from './chart-indicators';
import { StudyComputeCache } from './indicators/compute';
import { hexToRgba, type StudyInstance } from './indicators/types';

const Drawings = lazy(() => import('./Drawings').then(module => ({ default: module.Drawings })));

const up = '#4ec7ae';
const down = '#ef7987';
const seriesOptions = { priceLineVisible: false, lastValueVisible: false };
const time = (value: number) => value as UTCTimestamp;

function pricePoint(bar: Bar, type: ChartType) {
  const t = time(bar.time);
  return type === 'candles' || type === 'bars' ? { open: bar.open, high: bar.high, low: bar.low, close: bar.close, time: t }
    : { time: t, value: bar.close };
}

function volumePoint(bar: Bar, upColor: string, downColor: string) {
  return bar.volume == null ? { time: time(bar.time) } : {
    time: time(bar.time), value: bar.volume, color: bar.close >= bar.open ? upColor : downColor,
  };
}

function deltaPoint(bar: Bar, upColor: string, downColor: string) {
  if (bar.buyVolume == null || bar.sellVolume == null) return { time: time(bar.time) };
  return signedVolumePoint(bar.time, bar.buyVolume - bar.sellVolume, upColor, downColor);
}

function signedVolumePoint(stamp: number, value: number, upColor = up, downColor = down) {
  return { time: time(stamp), value, color: value >= 0 ? upColor : downColor };
}

export const chartTypes: Record<ChartType, string> = {
  candles: 'Mum', bars: 'OHLC', line: 'Çizgi', area: 'Alan', heikin: 'Heikin Ashi',
};

function heikinAshi(bars: Bar[]) {
  let previousOpen = 0;
  let previousClose = 0;
  return bars.map((bar, index) => {
    const close = (bar.open + bar.high + bar.low + bar.close) / 4;
    const open = index ? (previousOpen + previousClose) / 2 : (bar.open + bar.close) / 2;
    previousOpen = open;
    previousClose = close;
    return { time: time(bar.time), open, close, high: Math.max(bar.high, open, close), low: Math.min(bar.low, open, close) };
  });
}

function buildPrice(chart: IChartApi, type: ChartType): ISeriesApi<SeriesType> {
  const priceFormat = { type: 'custom' as const, formatter: livePrice, minMove: .00000001 };
  if (type === 'line') return chart.addSeries(LineSeries, { color: '#85f0d4', lineWidth: 2, priceFormat });
  if (type === 'area') return chart.addSeries(AreaSeries, { lineColor: '#85f0d4', topColor: '#54c5ab6b', bottomColor: '#54c5ab04', lineWidth: 2, priceFormat });
  if (type === 'bars') return chart.addSeries(BarSeries, { upColor: up, downColor: down, priceFormat });
  return chart.addSeries(CandlestickSeries, {
    upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down, priceFormat,
  });
}

type Props = {
  bars: Bar[];
  interval: Interval;
  stock: boolean;
  vwapTimeZone?: string;
  futureSessions?: number[];
  type: ChartType;
  studies: StudyInstance[];
  drawings: Drawing[];
  setDrawings: (drawings: Drawing[]) => void;
  compareBars: Bar[];
  comparison?: string;
  replay: boolean;
  log: boolean;
  section: RefObject<HTMLElement | null>;
  compact: boolean;
  loadOlder?: () => void;
  liveBars?: Bar[];
  liveRevision?: number;
  quoteAxis?: boolean;
  latestPrice?: number;
  archiveDelta?: ReadonlyMap<number, number>;
  deltaCaption?: string;
  alertAt?: (price: number) => void;
  alertPrices?: number[];
  onToggleStudyVisible?: (id: string) => void;
  onConfigureStudy?: (id: string) => void;
  onRemoveStudy?: (id: string) => void;
};

type FutureCursor = { time: number; interval: Interval; x: number; paneLeft: number; bottom: number; width: number };

export function Chart({
  bars, interval, stock, vwapTimeZone, futureSessions, type, studies, drawings, setDrawings,
  compareBars, comparison, replay, log, section, compact, loadOlder, liveBars, liveRevision,
  quoteAxis, latestPrice, archiveDelta, deltaCaption = 'Hacim deltası', alertAt, alertPrices,
  onToggleStudyVisible, onConfigureStudy, onRemoveStudy,
}: Props) {
  const showSeconds = interval === '1s';
  const host = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const api = useRef<IChartApi | null>(null);
  const main = useRef<ISeriesApi<SeriesType> | null>(null);
  const indicators = useRef<ChartIndicators | null>(null);
  const studyCache = useRef<StudyComputeCache | null>(null);
  studyCache.current ??= new StudyComputeCache();
  const volume = useRef<ISeriesApi<'Histogram'> | null>(null);
  const volumeMa = useRef<ISeriesApi<'Line'> | null>(null);
  const delta = useRef<ISeriesApi<'Histogram'> | null>(null);
  const deltaZero = useRef<IPriceLine | null>(null);
  const compare = useRef<ISeriesApi<'Line'> | null>(null);
  const firstTime = useRef<number | undefined>(undefined);
  const renderedBars = useRef<Bar[]>([]);
  const renderedLiveRevision = useRef<number | undefined>(undefined);
  const wasReplay = useRef(false);
  const renderedLive = useRef(new Map<number, Bar>());
  const lastComputedRef = useRef<unknown>(null);
  const lastMergedBarsRef = useRef<readonly Bar[] | null>(null);
  const lastAuxSyncRef = useRef({ len: 0, lastTime: 0, prevBar: undefined as Bar | undefined, structureKey: '', volSig: '', deltaSig: '' });
  const quoteLine = useRef<IPriceLine | null>(null);
  const stockSessions = useRef<StockSessionShading | null>(null);
  const [hover, setHover] = useState<number>();
  const [futureCursor, setFutureCursor] = useState<FutureCursor>();
  const alarmBtnRef = useRef<HTMLButtonElement>(null);
  const alarmPriceRef = useRef<number | null>(null);
  const [scrolledBack, setScrolledBack] = useState(false);

  function hideAlarm() {
    alarmPriceRef.current = null;
    if (alarmBtnRef.current) alarmBtnRef.current.style.display = 'none';
  }
  const [drawingContext, setDrawingContext] = useState<{
    chart: IChartApi; series: ISeriesApi<SeriesType>; toolbar: HTMLDivElement; host: HTMLDivElement; indicators: ChartIndicators; deltaPane?: IPaneApi<Time>;
  }>();
  const loadOlderRef = useRef(loadOlder);
  loadOlderRef.current = loadOlder;
  const studiesRef = useRef(studies);
  studiesRef.current = studies;
  const lastPriceTime = Math.max(bars.at(-1)?.time ?? 0, liveBars?.at(-1)?.time ?? 0);
  const projection = useRef({ lastPriceTime, interval, stock, futureSessions });
  projection.current = { lastPriceTime, interval, stock, futureSessions };
  const timeFormatRef = useRef({ interval, stock });
  timeFormatRef.current = { interval, stock };

  const structureKey = studies.map(s => `${s.id}:${s.type}`).join('|');
  const compareOn = Boolean(comparison);
  const hasArchiveDelta = archiveDelta !== undefined;

  const mergedBars = useMemo(() => {
    if (replay || !liveBars?.length) return bars;
    if (!bars.length) return liveBars;
    const firstLive = liveBars[0].time;
    const cut = bars.findIndex(bar => bar.time >= firstLive);
    return cut === -1 ? [...bars, ...liveBars] : [...bars.slice(0, cut), ...liveBars];
  }, [bars, liveBars, replay]);

  const computed = useMemo(
    () => studyCache.current!.computeAll(mergedBars, studies, { vwapTimeZone, interval, stock, futureSessions }),
    [mergedBars, studies, vwapTimeZone, interval, stock, futureSessions],
  );

  const volumeStudy = studies.find(s => s.type === 'volume');
  const deltaStudy = studies.find(s => s.type === 'delta');

  useEffect(() => {
    if (!host.current) return;
    setHover(undefined);
    setFutureCursor(undefined);
    hideAlarm();
    setScrolledBack(false);
    const activeStudies = studiesRef.current;
    const chart = createChart(host.current, baseChartOptions({
      fontFamily: 'Segoe UI, sans-serif',
      localization: {
        timeFormatter: (value: Time) => projectedTimeLabel(Number(value), timeFormatRef.current.interval, timeFormatRef.current.stock),
      },
      timeScale: { secondsVisible: showSeconds, rightOffset: 6, barSpacing: 8, fixLeftEdge: true, tickMarkFormatter: localChartTick },
      rightPriceScale: { scaleMargins: { top: .10, bottom: .16 } },
      leftPriceScale: { visible: compareOn, borderColor: '#26394f' },
    }));
    api.current = chart;
    main.current = buildPrice(chart, type);
    stockSessions.current = new StockSessionShading();
    main.current.attachPrimitive(stockSessions.current);
    quoteLine.current = null;
    const studyRenderer = new ChartIndicators(chart, activeStudies);
    indicators.current = studyRenderer;
    volume.current = null;
    volumeMa.current = null;
    delta.current = null;
    deltaZero.current = null;
    compare.current = null;
    firstTime.current = undefined;
    renderedBars.current = [];
    wasReplay.current = false;
    renderedLive.current.clear();
    lastComputedRef.current = null;
    lastMergedBarsRef.current = null;

    if (activeStudies.some(s => s.type === 'volume')) {
      volume.current = chart.addSeries(HistogramSeries, { ...seriesOptions, priceScaleId: '', priceFormat: { type: 'volume' } });
      volume.current.priceScale().applyOptions({ scaleMargins: { top: .82, bottom: 0 } });
      volumeMa.current = chart.addSeries(LineSeries, {
        ...seriesOptions, priceScaleId: '', color: '#ff9800', lineWidth: 1, visible: false, priceFormat: { type: 'volume' },
      });
    }
    let deltaPane: IPaneApi<Time> | undefined;
    if (activeStudies.some(s => s.type === 'delta')) {
      delta.current = chart.addSeries(HistogramSeries, {
        ...seriesOptions, lastValueVisible: true, priceFormat: { type: 'volume' },
      }, studyRenderer.paneCount + 1);
      deltaZero.current = delta.current.createPriceLine({
        price: 0, color: '#74859d80', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false,
      });
      deltaPane = delta.current.getPane();
    }
    if (toolbar.current) setDrawingContext({ chart, series: main.current, toolbar: toolbar.current, host: host.current, indicators: studyRenderer, deltaPane });

    const panes = chart.panes();
    for (const pane of panes) pane.setStretchFactor(pane.paneIndex() === 0 ? Math.max(4, panes.length * .65) : 1);
    if (compareOn) {
      compare.current = chart.addSeries(LineSeries, {
        ...seriesOptions, color: '#e9a9ca', priceScaleId: 'left', lineWidth: 2,
        priceFormat: { type: 'custom', formatter: (value: number) => `${value.toFixed(2)}%`, minMove: .01 },
      });
    }
    const scale = chart.timeScale();
    function hoverAt(event: MouseEventParams) {
      const hoverTime = typeof event.time === 'number' ? event.time : undefined;
      setHover(hoverTime);
      indicators.current?.setHoverTime(hoverTime);
      if (event.time !== undefined || !event.point) {
        setFutureCursor(undefined);
        return;
      }
      const current = projection.current;
      const lastIndex = scale.timeToIndex(time(current.lastPriceTime));
      const logical = event.logical ?? scale.coordinateToLogical(event.point.x);
      const x = logical === null ? null : scale.logicalToCoordinate(logical);
      const width = scale.width();
      const axisHeight = scale.height();
      if (lastIndex === null || logical === null || logical <= lastIndex || x === null ||
        event.point.x < 0 || event.point.x >= width || !axisHeight) {
        setFutureCursor(undefined);
        return;
      }
      const date = projectedChartTime(current.lastPriceTime, Math.round(logical - lastIndex), current.interval, current.stock, current.futureSessions);
      const paneLeft = chart.priceScale('left', event.paneIndex).width();
      const bottom = Math.max(0, (axisHeight - 19) / 2);
      setFutureCursor(previous => previous?.time === date && previous.x === x && previous.paneLeft === paneLeft &&
        previous.bottom === bottom && previous.width === width && previous.interval === current.interval
        ? previous : { time: date, x, paneLeft, bottom, width, interval: current.interval });
    }
    chart.subscribeCrosshairMove(hoverAt);
    let frame: number | undefined;
    function checkLeftEdge() {
      if (frame !== undefined) return;
      frame = window.requestAnimationFrame(() => {
        frame = undefined;
        const range = scale.getVisibleLogicalRange();
        const history = range && main.current?.barsInLogicalRange(range);
        if (history) {
          setScrolledBack(history.barsAfter > 1);
          if (history.barsBefore <= 80) loadOlderRef.current?.();
        }
      });
    }
    scale.subscribeVisibleLogicalRangeChange(checkLeftEdge);
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      scale.unsubscribeVisibleLogicalRangeChange(checkLeftEdge);
      chart.unsubscribeCrosshairMove(hoverAt);
      chart.remove();
      api.current = null;
      main.current = null;
      stockSessions.current = null;
      indicators.current = null;
    };
  }, [type, structureKey, compareOn]);

  useEffect(() => {
    main.current?.priceScale().applyOptions({ mode: log ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal });
  }, [log, type, structureKey, compareOn]);

  useEffect(() => {
    main.current?.applyOptions({ priceLineVisible: !quoteAxis, lastValueVisible: !quoteAxis });
  }, [quoteAxis, type, structureKey, compareOn]);

  useEffect(() => {
    api.current?.timeScale().applyOptions({ secondsVisible: showSeconds });
  }, [showSeconds]);

  useEffect(() => {
    const primary = main.current;
    if (!primary) return;
    if (!quoteAxis || latestPrice === undefined) {
      if (quoteLine.current) primary.removePriceLine(quoteLine.current);
      quoteLine.current = null;
    } else if (quoteLine.current) {
      quoteLine.current.applyOptions({ price: latestPrice });
    } else {
      quoteLine.current = primary.createPriceLine({
        price: latestPrice, color: '#85f0d4', lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true,
        axisLabelTextColor: '#101c2d', title: '',
      });
    }
  }, [quoteAxis, latestPrice, type, structureKey, compareOn]);

  useEffect(() => {
    const chart = api.current;
    const primary = main.current;
    if (!primary || replay || !alertPrices?.length) return;
    const levels = alertPrices.map(level => primary.createPriceLine({
      price: level, color: '#c9aaf8', lineWidth: 1, lineStyle: LineStyle.Dotted, title: 'Alarm',
    }));
    return () => { if (api.current === chart) for (const level of levels) primary.removePriceLine(level); };
  }, [alertPrices, replay, type, structureKey, compareOn]);

  // Update main candlestick/bar/line series
  useEffect(() => {
    const chart = api.current;
    if (!chart || !main.current) return;
    stockSessions.current?.setBars(bars);
    const scale = chart.timeScale();
    const previous = firstTime.current;
    const first = bars[0]?.time;
    const priorBars = renderedBars.current;
    const reset = renderedLiveRevision.current !== liveRevision;
    renderedLiveRevision.current = liveRevision;
    renderedBars.current = bars;
    const changed = bars.findIndex((bar, index) => bar !== priorBars[index]);
    if (!reset && !replay && !wasReplay.current && type !== 'heikin' && priorBars.length && bars.length >= priorBars.length &&
      changed >= Math.max(0, bars.length - 24) &&
      (renderedLive.current.size === 0 || (bars.length === priorBars.length && bars.at(-1)!.time < Math.min(...renderedLive.current.keys()))) &&
      priorBars.slice(changed).every((bar, offset) => bar.time === bars[changed + offset].time)) {
      for (let index = changed; index < bars.length; index++) {
        const bar = bars[index];
        const historical = index < priorBars.length - 1 || renderedLive.current.size > 0;
        const prior = priorBars[index];
        if (prior === bar) continue;
        main.current.update(pricePoint(bar, type), historical);
      }
      return;
    }
    const prepended = previous !== undefined && first !== undefined && first < previous && !replay && !wasReplay.current;
    const range = prepended ? scale.getVisibleLogicalRange() : null;
    const index = range && previous !== undefined ? scale.timeToIndex(time(previous)) : null;
    main.current.setData(type === 'heikin' ? heikinAshi(bars) : bars.map(bar => pricePoint(bar, type)));
    if (bars.length && (previous === undefined || replay || wasReplay.current)) {
      const count = Math.max(40, Math.min(130, Math.floor(scale.width() / 7)));
      scale.setVisibleLogicalRange({ from: Math.max(0, bars.length - count), to: bars.length + 5 });
    } else if (range && index !== null && previous !== undefined) {
      const next = scale.timeToIndex(time(previous));
      if (next !== null) {
        const shift = next - index;
        scale.setVisibleLogicalRange({ from: range.from + shift, to: range.to + shift });
      }
    }
    firstTime.current = first;
    wasReplay.current = replay;
    renderedLive.current.clear();
  }, [bars, type, structureKey, compareOn, replay, liveRevision]);

  // Apply live ticks to main price series
  useEffect(() => {
    if (!main.current || !liveBars?.length || replay) return;
    const applied = renderedLive.current;
    const latest = bars.at(-1);
    const combined = latest && liveBars[0].time === latest.time ? bars.slice(-81, -1) : bars.slice(-80);
    const transformed = type === 'heikin' ? heikinAshi([...combined, ...liveBars]).slice(-liveBars.length) : null;
    const floor = latest?.time ?? 0;
    for (const [value] of applied) if (value < Math.max(floor, liveBars[0].time)) applied.delete(value);
    let newest = Math.max(floor, ...applied.keys());
    for (let index = 0; index < liveBars.length; index++) {
      const bar = liveBars[index];
      const already = applied.get(bar.time);
      if (already === bar || (bar.time < newest && !already)) continue;
      const updateHistory = bar.time < newest;
      const point = transformed?.[index] ?? pricePoint(bar, type);
      main.current.update(point, updateHistory);
      applied.set(bar.time, bar);
      newest = Math.max(newest, bar.time);
    }
  }, [bars, liveBars, type, structureKey, compareOn, replay, liveRevision]);

  // Sync computed indicator series, styles, volume, and delta
  useEffect(() => {
    if (!api.current) return;
    const prevBars = lastMergedBarsRef.current;
    const prevAux = lastAuxSyncRef.current;
    const tailIdx = mergedBars.length - 1;
    const isTailUpdate = prevBars !== null && mergedBars.length > 0
      && mergedBars.length === prevAux.len
      && mergedBars[tailIdx].time >= prevAux.lastTime
      && (mergedBars.length < 2 || mergedBars[mergedBars.length - 2] === prevAux.prevBar)
      && prevAux.structureKey === structureKey;

    const dataChanged = lastComputedRef.current !== computed || prevBars !== mergedBars;
    if (dataChanged) {
      indicators.current?.syncData(studies, mergedBars, computed);
      lastComputedRef.current = computed;
      lastMergedBarsRef.current = mergedBars;
    } else {
      indicators.current?.applyStyles(studies, mergedBars, computed);
    }

    let volSig = prevAux.volSig;
    if (volume.current && volumeStudy) {
      const vStyle = volumeStudy.plots.volume;
      const alpha = volumeStudy.fill?.visible === false ? 0 : (volumeStudy.fill?.opacity ?? 0.32);
      const upCol = hexToRgba(vStyle?.color ?? '#26a69a', alpha);
      const downCol = hexToRgba(vStyle?.color2 ?? '#ef5350', alpha);
      const maStyle = volumeStudy.plots.ma;
      const maData = computed.get(volumeStudy.id)?.plots.ma;
      volSig = JSON.stringify([volumeStudy.visible, vStyle, alpha, volumeStudy.inputs.showMa, maStyle]);
      const volStyleChanged = volSig !== prevAux.volSig;
      if (volStyleChanged) {
        volume.current.applyOptions({ visible: volumeStudy.visible && (vStyle?.visible ?? true) });
      }
      if (isTailUpdate && !volStyleChanged) {
        volume.current.update(volumePoint(mergedBars[tailIdx], upCol, downCol));
      } else if (dataChanged || volStyleChanged) {
        volume.current.setData(mergedBars.map(bar => volumePoint(bar, upCol, downCol)));
      }
      if (volumeMa.current) {
        if (volStyleChanged) {
          volumeMa.current.applyOptions({
            visible: volumeStudy.visible && Boolean(volumeStudy.inputs.showMa) && (maStyle?.visible ?? true),
            color: maStyle?.color ?? '#ff9800',
            lineWidth: maStyle?.width ?? 1,
          });
        }
        if (maData) {
          if (isTailUpdate && !volStyleChanged) {
            const v = maData[tailIdx];
            volumeMa.current.update(v == null ? { time: time(mergedBars[tailIdx].time) } : { time: time(mergedBars[tailIdx].time), value: v });
          } else if (dataChanged || volStyleChanged) {
            volumeMa.current.setData(mergedBars.map((bar, i) =>
              maData[i] == null ? { time: time(bar.time) } : { time: time(bar.time), value: maData[i]! }));
          }
        }
      }
    }

    let deltaSig = prevAux.deltaSig;
    if (delta.current && deltaStudy) {
      const dStyle = deltaStudy.plots.delta;
      const zeroLvl = deltaStudy.levels?.zero;
      deltaSig = JSON.stringify([deltaStudy.visible, dStyle, zeroLvl, hasArchiveDelta, stock]);
      const deltaStyleChanged = deltaSig !== prevAux.deltaSig;
      if (deltaStyleChanged) {
        deltaZero.current?.applyOptions({
          color: zeroLvl?.color ?? '#74859d80',
          lineVisible: deltaStudy.visible && (zeroLvl?.visible ?? true),
        });
      }
      if (!hasArchiveDelta) {
        const upCol = dStyle?.color ?? up;
        const downCol = dStyle?.color2 ?? down;
        if (deltaStyleChanged) {
          delta.current.applyOptions({ visible: deltaStudy.visible && (dStyle?.visible ?? true) });
        }
        if (isTailUpdate && !deltaStyleChanged && !stock) {
          delta.current.update(deltaPoint(mergedBars[tailIdx], upCol, downCol));
        } else if (dataChanged || deltaStyleChanged) {
          delta.current.setData(stock ? [] : mergedBars.map(bar => deltaPoint(bar, upCol, downCol)));
        }
      }
    }
    lastAuxSyncRef.current = {
      len: mergedBars.length,
      lastTime: tailIdx >= 0 ? mergedBars[tailIdx].time : 0,
      prevBar: mergedBars.length >= 2 ? mergedBars[mergedBars.length - 2] : undefined,
      structureKey,
      volSig,
      deltaSig,
    };
  }, [mergedBars, studies, computed, structureKey, type, compareOn, stock, hasArchiveDelta, volumeStudy, deltaStudy]);

  useEffect(() => {
    if (!compare.current) return;
    const start = bars[0]?.time;
    const end = bars.at(-1)?.time;
    const visible = compareBars.filter(bar => start !== undefined && end !== undefined && bar.time >= start && bar.time <= end);
    const base = visible[0]?.close;
    compare.current.setData(base ? visible.map(bar => ({ time: time(bar.time), value: (bar.close / base - 1) * 100 })) : []);
  }, [bars, compareBars, compareOn, type, structureKey]);

  useEffect(() => {
    if (!archiveDelta || !delta.current) return;
    const dStyle = deltaStudy?.plots.delta;
    const upCol = dStyle?.color ?? up;
    const downCol = dStyle?.color2 ?? down;
    delta.current.applyOptions({ visible: (deltaStudy?.visible ?? true) && (dStyle?.visible ?? true) });
    delta.current.setData(Array.from(archiveDelta, ([stamp, value]) => signedVolumePoint(stamp, value, upCol, downCol)));
  }, [archiveDelta, type, structureKey, compareOn, deltaStudy]);

  function saveImage() {
    if (!api.current) return;
    const link = document.createElement('a');
    link.download = 'crocodile-grafik.png';
    link.href = api.current.takeScreenshot().toDataURL();
    link.click();
  }
  function fullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void section.current?.requestFullscreen().catch(() => undefined);
  }

  function priceAt(clientY: number) {
    if (!alertAt || replay || compact || !host.current || !api.current) return;
    const y = clientY - host.current.getBoundingClientRect().top;
    if (y < 14 || y > api.current.paneSize(0).height - 13) return;
    const value = main.current?.coordinateToPrice(y);
    if (value != null && Number.isFinite(value) && value > 0) return { y, price: value };
  }

  const futureTime = futureCursor?.interval === interval && futureCursor.time > lastPriceTime ? futureCursor : undefined;
  const hoverLive = findBarIndex(liveBars, hover);
  const hoverHistory = findBarIndex(bars, hover);
  const useLive = hoverLive !== undefined || (hoverHistory === undefined && Boolean(liveBars?.length));
  const activeIndex = useLive ? hoverLive ?? (liveBars?.length ?? 0) - 1 : hoverHistory ?? bars.length - 1;
  const activeBar = futureTime ? undefined : (useLive ? liveBars : bars)?.[activeIndex];
  const mergedIndex = activeBar ? (findBarIndex(mergedBars, activeBar.time) ?? mergedBars.length - 1) : -1;
  const activeDelta = activeBar && (stock ? archiveDelta?.get(activeBar.time)
    : activeBar.buyVolume != null && activeBar.sellVolume != null ? activeBar.buyVolume - activeBar.sellVolume : undefined);
  const deltaLegend: DeltaPane | undefined = drawingContext?.deltaPane && deltaStudy
    ? { instance: deltaStudy, pane: drawingContext.deltaPane, caption: deltaCaption, value: activeDelta }
    : undefined;

  return <div className={`chart-body ${compact ? 'compact-chart' : ''}`}>
    <div className="drawing-tools" aria-label="Grafik araçları">
      <div ref={toolbar} />
      <div className="tools-spacer" />
      <button className="tool" onClick={saveImage} disabled={!bars.length} aria-label="Grafiği PNG indir" title="Grafiği PNG indir"><ImageDown size={17} /></button>
      <button className="tool" onClick={fullscreen} aria-label="Tam ekran" title="Tam ekran"><Maximize size={17} /></button>
    </div>
    <div className="chart-stage" onPointerMove={event => {
      if ((event.target as Element).tagName === 'CANVAS' && event.buttons === 0 && event.pointerType === 'mouse') {
        const pt = priceAt(event.clientY);
        const btn = alarmBtnRef.current;
        if (!pt || !btn) {
          hideAlarm();
          return;
        }
        alarmPriceRef.current = pt.price;
        btn.style.display = '';
        btn.style.transform = `translate3d(0, ${pt.y}px, 0)`;
        btn.title = `${price(pt.price)} seviyesine alarm kur`;
      }
    }} onPointerLeave={() => { hideAlarm(); setFutureCursor(undefined); }} onContextMenu={event => {
      const point = priceAt(event.clientY);
      if (!point || !alertAt) return;
      event.preventDefault();
      alertAt(point.price);
    }}>
      {activeBar && <div className="chart-legend">
        {hover !== undefined && <time dateTime={new Date(activeBar.time * 1000).toISOString()}>{projectedTimeLabel(activeBar.time, interval, stock)}</time>}
        {activeBar.session && <span className={`chart-session-${activeBar.session}`}>{sessionLabels[activeBar.session]}</span>}
        <span><i>A</i> {livePrice(activeBar.open)}</span><span><i>Y</i> {livePrice(activeBar.high)}</span>
        <span><i>D</i> {livePrice(activeBar.low)}</span><span><i>K</i> {livePrice(activeBar.close)}</span>
        {!compact && drawingContext?.indicators.overlays.map(overlay => {
          const liveInstance = studies.find(s => s.id === overlay.id) ?? overlay;
          return <OverlayIndicatorValues key={overlay.id} instance={liveInstance} bar={activeBar}
            computed={computed.get(overlay.id)} barIndex={mergedIndex}
            onToggleVisible={onToggleStudyVisible} onConfigure={onConfigureStudy} onRemove={onRemoveStudy} />;
        })}
        {comparison && <span style={{ color: '#e9a9ca' }}>{comparison} %</span>}
      </div>}
      <div className="chart-host" aria-label="Etkileşimli fiyat grafiği" ref={host} />
      {drawingContext && <IndicatorLegends chart={drawingContext.chart} indicators={drawingContext.indicators}
        studies={studies} host={drawingContext.host} computedMap={computed} barIndex={mergedIndex}
        deltaPane={deltaLegend} onToggleVisible={onToggleStudyVisible} onConfigure={onConfigureStudy} onRemove={onRemoveStudy} />}
      {futureTime && <time className="chart-future-time" dateTime={new Date(futureTime.time * 1000).toISOString()}
        style={{ left: futureTime.paneLeft + futureTime.x, bottom: futureTime.bottom, maxWidth: futureTime.width,
          transform: `translateX(clamp(${-futureTime.x}px, -50%, calc(${futureTime.width - futureTime.x}px - 100%)))` }}>
        {projectedTimeLabel(futureTime.time, interval, stock)}
      </time>}
      {alertAt && !replay && !compact && <button ref={alarmBtnRef} className="axis-alarm" type="button"
        style={{ top: 0, display: 'none' }} aria-label="Bu fiyata alarm kur"
        onClick={() => { if (alarmPriceRef.current != null) alertAt(alarmPriceRef.current); }}><Plus size={15} /></button>}
      {scrolledBack && !replay && <button className="chart-latest quiet-button" type="button"
        onClick={() => api.current?.timeScale().scrollToRealTime()}><ChevronsRight size={16} /> Son bara dön</button>}
      {!compact && drawingContext && <Suspense fallback={null}><Drawings chart={drawingContext.chart} series={drawingContext.series}
        toolbar={drawingContext.toolbar} host={drawingContext.host} drawings={drawings} onChange={setDrawings}
        bars={mergedBars} interval={interval} stock={stock} futureSessions={futureSessions} readOnly={replay} /></Suspense>}
    </div>
  </div>;
}
