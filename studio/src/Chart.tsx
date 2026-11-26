import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  AreaSeries, BarSeries, CandlestickSeries, ColorType, CrosshairMode, HistogramSeries,
  LineSeries, LineStyle, PriceScaleMode, createChart, createTextWatermark,
  type IChartApi, type IPriceLine, type ISeriesApi, type MouseEventParams, type SeriesType, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import { ChevronsRight, ImageDown, Maximize, Plus } from 'lucide-react';
import { amount, intervalLabel, livePrice, price, timestamp, type Bar, type ChartType, type Drawing, type Interval, type StockDeltaPoint, type Study, type StudyField } from './data';
import { Drawings } from './Drawings';
import { localChartTick } from './chart-time';

const up = '#4ec7ae';
const down = '#ef7987';
const seriesOptions = { priceLineVisible: false, lastValueVisible: false };
const time = (value: number) => value as UTCTimestamp;
const studyColors = { ema: '#f0bd75', sma: '#9aaaff', bb: '#6c9bbf', rsi: '#bb9dff', macd: '#59c8e3' };

function findBar(bars: Bar[] | undefined, target: number | undefined) {
  if (!bars || target === undefined) return undefined;
  let low = 0;
  let high = bars.length - 1;
  while (low <= high) {
    const index = Math.floor((low + high) / 2);
    if (bars[index].time === target) return bars[index];
    if (bars[index].time < target) low = index + 1;
    else high = index - 1;
  }
}

function pricePoint(bar: Bar, type: ChartType) {
  const t = time(bar.time);
  return type === 'candles' || type === 'bars' ? { open: bar.open, high: bar.high, low: bar.low, close: bar.close, time: t }
    : { time: t, value: bar.close };
}

function linePoint(bar: Bar, field: StudyField) {
  const value = bar[field];
  return value == null ? { time: time(bar.time) } : { time: time(bar.time), value };
}

function volumePoint(bar: Bar) {
  return bar.volume == null ? { time: time(bar.time) } : {
    time: time(bar.time), value: bar.volume, color: bar.close >= bar.open ? '#4ec7ae44' : '#ef798744',
  };
}

function deltaPoint(bar: Bar) {
  if (bar.buyVolume == null || bar.sellVolume == null) return { time: time(bar.time) };
  return signedVolumePoint(bar.time, bar.buyVolume - bar.sellVolume);
}

function signedVolumePoint(stamp: number, value: number) {
  return { time: time(stamp), value, color: value >= 0 ? up : down };
}

export const studyLabels: Record<Study, string> = {
  volume: 'Hacim', ema: 'EMA 20', sma: 'SMA 50', bb: 'Bollinger 20',
  rsi: 'RSI 14', macd: 'MACD', delta: 'Hacim deltası',
};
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
  type: ChartType;
  studies: Study[];
  drawings: Drawing[];
  setDrawings: (drawings: Drawing[]) => void;
  compareBars: Bar[];
  comparison?: string;
  replay: boolean;
  log: boolean;
  section: RefObject<HTMLElement | null>;
  compact: boolean;
  showSeconds: boolean;
  loadOlder?: () => void;
  liveBars?: Bar[];
  liveRevision?: number;
  quoteAxis?: boolean;
  latestPrice?: number;
  estimatedDelta?: ReadonlyMap<number, StockDeltaPoint>;
  deltaIntervals?: Interval[];
  alertAt?: (price: number) => void;
  alertPrices?: number[];
};

export function Chart({ bars, type, studies, drawings, setDrawings, compareBars, comparison, replay, log, section, compact, showSeconds, loadOlder, liveBars, liveRevision, quoteAxis, latestPrice, estimatedDelta, deltaIntervals, alertAt, alertPrices }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const api = useRef<IChartApi | null>(null);
  const main = useRef<ISeriesApi<SeriesType> | null>(null);
  const series = useRef<{ line: ISeriesApi<'Line'>; field: StudyField }[]>([]);
  const volume = useRef<ISeriesApi<'Histogram'> | null>(null);
  const delta = useRef<ISeriesApi<'Histogram'> | null>(null);
  const deltaWatermark = useRef<ReturnType<typeof createTextWatermark<Time>> | null>(null);
  const compare = useRef<ISeriesApi<'Line'> | null>(null);
  const firstTime = useRef<number | undefined>(undefined);
  const renderedBars = useRef<Bar[]>([]);
  const renderedLiveRevision = useRef<number | undefined>(undefined);
  const wasReplay = useRef(false);
  const renderedLive = useRef(new Map<number, Bar>());
  const quoteLine = useRef<IPriceLine | null>(null);
  const [hover, setHover] = useState<number>();
  const [alarmPoint, setAlarmPoint] = useState<{ y: number; price: number }>();
  const [scrolledBack, setScrolledBack] = useState(false);
  const [drawingContext, setDrawingContext] = useState<{ chart: IChartApi; series: ISeriesApi<SeriesType>; toolbar: HTMLDivElement; host: HTMLDivElement }>();
  const loadOlderRef = useRef(loadOlder);
  loadOlderRef.current = loadOlder;
  const settings = studies.join(',');
  const compareOn = Boolean(comparison);
  const isEstimated = estimatedDelta !== undefined;
  const resolutions = deltaIntervals?.map(interval => intervalLabel[interval]).join(' / ');
  const deltaCaption = isEstimated ? `Tahmini hacim deltası${resolutions ? ` · ${resolutions} mumlar` : ''}` : 'Hacim deltası';

  useEffect(() => {
    if (!host.current) return;
    const activeStudies = settings.split(',') as Study[];
    const chart = createChart(host.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: '#101c2d' }, textColor: '#9cadaf', fontFamily: 'Segoe UI, sans-serif',
        attributionLogo: false,
        panes: { separatorColor: '#26394f', separatorHoverColor: '#40546e' },
      },
      grid: { vertLines: { color: '#20314866' }, horzLines: { color: '#20314890' } },
      crosshair: {
        mode: CrosshairMode.Normal,
        horzLine: { color: '#859bb6', labelBackgroundColor: '#334964' },
        vertLine: { color: '#859bb6', labelBackgroundColor: '#334964' },
      },
      localization: { locale: 'tr-TR', timeFormatter: (value: Time) => timestamp(Number(value), showSeconds), priceFormatter: livePrice },
      timeScale: { borderColor: '#26394f', timeVisible: true, secondsVisible: showSeconds, rightOffset: 6, barSpacing: 8, fixLeftEdge: true, tickMarkFormatter: localChartTick },
      rightPriceScale: { borderColor: '#26394f', scaleMargins: { top: .10, bottom: .16 } },
      leftPriceScale: { visible: compareOn, borderColor: '#26394f' },
    });
    api.current = chart;
    main.current = buildPrice(chart, type);
    quoteLine.current = null;
    if (toolbar.current) setDrawingContext({ chart, series: main.current, toolbar: toolbar.current, host: host.current });
    series.current = [];
    volume.current = null;
    delta.current = null;
    deltaWatermark.current = null;
    compare.current = null;
    firstTime.current = undefined;
    renderedBars.current = [];
    wasReplay.current = false;
    function line(field: StudyField, color: string, index = 0) {
      series.current.push({ field, line: chart.addSeries(LineSeries, { ...seriesOptions, color, lineWidth: 1 }, index) });
    }
    if (activeStudies.includes('ema')) line('ema20', studyColors.ema);
    if (activeStudies.includes('sma')) line('sma50', studyColors.sma);
    if (activeStudies.includes('bb')) {
      line('upper', studyColors.bb);
      line('lower', studyColors.bb);
    }
    if (activeStudies.includes('volume')) {
      volume.current = chart.addSeries(HistogramSeries, { ...seriesOptions, priceScaleId: '', priceFormat: { type: 'volume' } });
      volume.current.priceScale().applyOptions({ scaleMargins: { top: .82, bottom: 0 } });
    }
    let paneIndex = 1;
    if (activeStudies.includes('rsi')) {
      line('rsi14', studyColors.rsi, paneIndex);
      chart.panes()[paneIndex++].setHeight(105);
    }
    if (activeStudies.includes('macd')) {
      line('macd', studyColors.macd, paneIndex);
      line('signal', studyColors.ema, paneIndex);
      chart.panes()[paneIndex++].setHeight(105);
    }
    if (activeStudies.includes('delta')) {
      delta.current = chart.addSeries(HistogramSeries, { ...seriesOptions, priceFormat: { type: 'volume' } }, paneIndex);
      const pane = chart.panes()[paneIndex];
      pane.setHeight(90);
      deltaWatermark.current = createTextWatermark(pane, { horzAlign: 'left', vertAlign: 'top', lines: [] });
    }
    if (compareOn) {
      compare.current = chart.addSeries(LineSeries, {
        ...seriesOptions, color: '#e9a9ca', priceScaleId: 'left', lineWidth: 2,
        priceFormat: { type: 'custom', formatter: (value: number) => `${value.toFixed(2)}%`, minMove: .01 },
      });
    }
    function hoverAt(event: MouseEventParams) {
      setHover(typeof event.time === 'number' ? event.time : undefined);
    }
    chart.subscribeCrosshairMove(hoverAt);
    const scale = chart.timeScale();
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
    };
  }, [type, settings, compareOn, showSeconds]);

  useEffect(() => {
    deltaWatermark.current?.applyOptions({
      lines: [{ text: deltaCaption, color: '#afc3dc', fontSize: 11, fontFamily: 'Segoe UI, sans-serif' }],
    });
  }, [type, settings, compareOn, showSeconds, deltaCaption]);

  useEffect(() => {
    main.current?.priceScale().applyOptions({ mode: log ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal });
  }, [log, type, settings, compareOn]);

  useEffect(() => {
    main.current?.applyOptions({ priceLineVisible: !quoteAxis, lastValueVisible: !quoteAxis });
  }, [quoteAxis, type, settings, compareOn, showSeconds]);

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
  }, [quoteAxis, latestPrice, type, settings, compareOn, showSeconds]);

  useEffect(() => {
    const chart = api.current;
    const primary = main.current;
    if (!primary || replay || !alertPrices?.length) return;
    const levels = alertPrices.map(level => primary.createPriceLine({
      price: level, color: '#c9aaf8', lineWidth: 1, lineStyle: LineStyle.Dotted, title: 'Alarm',
    }));
    return () => { if (api.current === chart) for (const level of levels) primary.removePriceLine(level); };
  }, [alertPrices, replay, type, settings, compareOn]);

  useEffect(() => {
    const chart = api.current;
    if (!chart || !main.current) return;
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
        const prior = priorBars[index];
        if (prior === bar) continue;
        const historical = index < priorBars.length - 1 || renderedLive.current.size > 0;
        main.current.update(pricePoint(bar, type), historical);
        for (const { field, line } of series.current) line.update(linePoint(bar, field), historical);
        volume.current?.update(volumePoint(bar), historical);
        if (!isEstimated) delta.current?.update(deltaPoint(bar), historical);
      }
      return;
    }
    const prepended = previous !== undefined && first !== undefined && first < previous && !replay && !wasReplay.current;
    const range = prepended ? scale.getVisibleLogicalRange() : null;
    const index = range && previous !== undefined ? scale.timeToIndex(time(previous)) : null;
    main.current.setData(type === 'heikin' ? heikinAshi(bars) : bars.map(bar => pricePoint(bar, type)));
    for (const { field, line } of series.current) {
      line.setData(bars.map(bar => linePoint(bar, field)));
    }
    volume.current?.setData(bars.map(volumePoint));
    if (!isEstimated) delta.current?.setData(bars.map(deltaPoint));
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
  }, [bars, type, settings, compareOn, replay, isEstimated, liveRevision]);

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
      const t = time(bar.time);
      const updateHistory = bar.time < newest;
      const point = transformed?.[index] ?? pricePoint(bar, type);
      main.current.update(point, updateHistory);
      for (const { field, line } of series.current) {
        const value = bar[field];
        if (value != null) line.update({ time: t, value }, updateHistory);
      }
      if (bar.volume != null && !updateHistory) volume.current?.update(volumePoint(bar));
      if (bar.buyVolume != null && bar.sellVolume != null && !updateHistory) delta.current?.update(deltaPoint(bar));
      applied.set(bar.time, bar);
      newest = Math.max(newest, bar.time);
    }
  }, [bars, liveBars, type, settings, compareOn, replay, liveRevision]);

  useEffect(() => {
    if (!compare.current) return;
    const start = bars[0]?.time;
    const end = bars.at(-1)?.time;
    const visible = compareBars.filter(bar => start !== undefined && end !== undefined && bar.time >= start && bar.time <= end);
    const base = visible[0]?.close;
    compare.current.setData(base ? visible.map(bar => ({ time: time(bar.time), value: (bar.close / base - 1) * 100 })) : []);
  }, [bars, compareBars, compareOn, type, settings]);

  const firstBarTime = bars[0]?.time;
  const lastBarTime = bars.at(-1)?.time;
  useEffect(() => {
    if (!estimatedDelta || !delta.current) return;
    const points = [...estimatedDelta].filter(([stamp]) => firstBarTime !== undefined && lastBarTime !== undefined &&
      stamp >= firstBarTime && stamp <= lastBarTime);
    delta.current.setData(points.map(([stamp, point]) => signedVolumePoint(stamp, point.delta)));
  }, [estimatedDelta, firstBarTime, lastBarTime, type, settings, compareOn]);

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

  const activeBar = findBar(liveBars, hover) ?? findBar(bars, hover) ?? liveBars?.at(-1) ?? bars.at(-1);
  const deltaSample = activeBar && estimatedDelta?.get(activeBar.time);
  const activeDelta = activeBar && (deltaSample?.delta ??
    (activeBar.buyVolume != null && activeBar.sellVolume != null ? activeBar.buyVolume - activeBar.sellVolume : undefined));
  return <div className={`chart-body ${compact ? 'compact-chart' : ''}`}>
    <div className="drawing-tools" aria-label="Grafik araçları">
      <div ref={toolbar} />
      <div className="tools-spacer" />
      <button className="tool" onClick={saveImage} disabled={!bars.length} aria-label="Grafiği PNG indir" title="Grafiği PNG indir"><ImageDown size={17} /></button>
      <button className="tool" onClick={fullscreen} aria-label="Tam ekran" title="Tam ekran"><Maximize size={17} /></button>
    </div>
    <div className="chart-stage" onPointerMove={event => {
      if ((event.target as Element).tagName === 'CANVAS' && event.buttons === 0 && event.pointerType === 'mouse') {
        setAlarmPoint(priceAt(event.clientY));
      }
    }} onPointerLeave={() => setAlarmPoint(undefined)} onContextMenu={event => {
      const point = priceAt(event.clientY);
      if (!point || !alertAt) return;
      event.preventDefault();
      alertAt(point.price);
    }}>
      {activeBar && <div className="chart-legend">
        {hover !== undefined && <time dateTime={new Date(activeBar.time * 1000).toISOString()}>{timestamp(activeBar.time)}</time>}
        <span><i>A</i> {livePrice(activeBar.open)}</span><span><i>Y</i> {livePrice(activeBar.high)}</span>
        <span><i>D</i> {livePrice(activeBar.low)}</span><span><i>K</i> {livePrice(activeBar.close)}</span>
        {studies.includes('volume') && <span><i>H</i> {amount(activeBar.volume)}</span>}
        {studies.includes('delta') && activeDelta !== undefined && <span style={{ color: activeDelta >= 0 ? up : down }}>
          <i title={deltaSample ? `Tahmini delta · ${intervalLabel[deltaSample.lowerInterval]} mumlar` : deltaCaption}>Δ</i> {amount(activeDelta)}</span>}
        {studies.includes('ema') && <span style={{ color: studyColors.ema }}>EMA {price(activeBar.ema20)}</span>}
        {studies.includes('sma') && <span style={{ color: studyColors.sma }}>SMA {price(activeBar.sma50)}</span>}
        {comparison && <span style={{ color: '#e9a9ca' }}>{comparison} %</span>}
      </div>}
      <div className="chart-host" aria-label="Etkileşimli fiyat grafiği" ref={host} />
      {alarmPoint && alertAt && !replay && <button className="axis-alarm" type="button" style={{ top: alarmPoint.y }}
        title={`${price(alarmPoint.price)} seviyesine alarm kur`} aria-label="Bu fiyata alarm kur"
        onClick={() => alertAt(alarmPoint.price)}><Plus size={15} /></button>}
      {scrolledBack && !replay && <button className="chart-latest quiet-button" type="button"
        onClick={() => api.current?.timeScale().scrollToRealTime()}><ChevronsRight size={16} /> Son bara dön</button>}
      {!compact && drawingContext && <Drawings {...drawingContext} drawings={drawings} onChange={setDrawings} readOnly={replay} />}
    </div>
  </div>;
}
