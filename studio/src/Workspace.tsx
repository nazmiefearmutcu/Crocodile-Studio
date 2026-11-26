import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowDownUp, BellPlus, CandlestickChart, ChevronDown, ChevronLeft, Download, Ellipsis, History, Info, Pause, Play, RotateCcw, SkipForward, Star, Waves } from 'lucide-react';
import { Chart, chartTypes, studyLabels } from './Chart';
import { OrderFlow } from './OrderFlow';
import { LiveCandles, liveBarTime, millisecondTime, useMarketFeed } from './live-feed';
import { LiveStudyProjection } from './live-studies';
import { RealtimeTrace, TraceBuffer } from './RealtimeTrace';
import { useStockQuote } from './stock-quote';
import { binanceSpot, feedLabel, sameFeed } from './feed-identity';
import type { AlertIntent } from './QuickAlert';
import {
  amount, barsUrl, cancelChartWarmup, exportBars, intervals, intervalLabel, livePrice, percent, price, scheduleChartWarmup, shortSymbol,
  seconds, stockIntervals, timestamp, tone, useChartData, useRequest, useStored, warmChart, type Bar, type BarPage, type ChartType, type Depth, type Drawing,
  type Interval, type MarketRow, type Mode, type StockDeltaPoint, type Study,
} from './data';

export type Slot = { symbol: string; interval: Interval };
type Replay = { bars: Bar[]; index: number };
type StockDelta = {
  bars: StockDeltaPoint[];
  source: string;
  lowerInterval: Interval | null;
  reason: 'unsupported_interval' | 'no_coverage' | null;
};
const noDrawings: Drawing[] = [];
const noBars: Bar[] = [];

function metric(value: number | undefined, label: string, formatter = price) {
  return <div><span>{label}</span><strong>{formatter(value)}</strong></div>;
}

function DepthPanel({ depth, error, retry }: { depth?: Depth; error?: string; retry: () => void }) {
  const max = Math.max(1e-12, ...(depth?.bids ?? []).map(row => row[1]), ...(depth?.asks ?? []).map(row => row[1]));
  function levels(rows: [number, number][], side: 'ask' | 'bid') {
    return rows.slice(0, 8).map(([value, size]) => <div className={`depth-row ${side}`} key={value}>
      <i style={{ width: `${size / max * 100}%` }} /><span>{price(value)}</span><span>{price(size)}</span>
    </div>);
  }
  return <div className="depth-panel">
    <div className="depth-heading"><Waves size={17} /> <strong>Emir defteri</strong><span>{depth ? timestamp(depth.observedAt, true) : 'Anlık görüntü'}</span></div>
    {error && <p role="alert" className="muted">{error} <button className="text-button" onClick={retry}>Tekrar dene</button></p>}
    {!depth && !error && <p className="muted">Emir seviyeleri alınıyor…</p>}
    {depth && <div className="depth-columns">
      <div><h3>Alış fiyatı <small>Miktar</small></h3>{levels(depth.bids, 'bid')}</div>
      <div><h3>Satış fiyatı <small>Miktar</small></h3>{levels(depth.asks, 'ask')}</div>
    </div>}
  </div>;
}

type PaneProps = {
  index: number;
  dropTarget: boolean;
  equityLive?: 'iex' | 'sip' | null;
  slot: Slot;
  mode: Mode;
  active: boolean;
  layout: number;
  market?: MarketRow;
  watch: string[];
  setInterval: (interval: Interval) => void;
  activate: () => void;
  pin: () => void;
  alert: (intent: AlertIntent) => void;
  alertPrices?: number[];
  drawingMap: Record<string, Drawing[]>;
  setDrawings: (key: string, drawings: Drawing[]) => void;
};

export function WorkspacePane(props: PaneProps) {
  const { slot: { symbol, interval }, mode, active, layout, market, watch } = props;
  const stockQuote = useStockQuote(mode === 'stock' ? symbol : null, active ? (layout <= 2 ? 3000 : 6000) : 60000);
  const sessionStart = stockQuote?.sessionStart;
  const sessionEnd = stockQuote?.sessionEnd;
  const quoteTime = stockQuote?.time;
  const regularQuote = sessionStart !== undefined && sessionEnd !== undefined && quoteTime !== undefined &&
    quoteTime >= sessionStart && quoteTime < sessionEnd;
  const stockPeriod = regularQuote && active
    ? sessionStart + (interval === '1d' ? 0 : Math.floor((quoteTime - sessionStart) / seconds[interval]) * seconds[interval]) : undefined;
  const chart = useChartData(mode, symbol, interval, active, stockPeriod);
  const section = useRef<HTMLElement>(null);
  const [type, setType] = useStored<ChartType>('chart-type', 'candles');
  const [studies, setStudies] = useStored<Study[]>('studies', ['volume', 'ema']);
  const [log, setLog] = useState(false);
  const [depthOpen, setDepthOpen] = useState(false);
  const [flowOpen, setFlowOpen] = useState(false);
  const [traceOpen, setTraceOpen] = useState(false);
  const [comparison, setComparison] = useState('');
  const [replay, setReplay] = useState<Replay>();
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);
  const candles = useRef<LiveCandles>(null);
  const projection = useRef<LiveStudyProjection>(null);
  const trace = useRef<TraceBuffer>(null);
  candles.current ??= new LiveCandles();
  projection.current ??= new LiveStudyProjection();
  trace.current ??= new TraceBuffer();
  const equity = mode === 'stock' && !!props.equityLive && /^[A-Z][A-Z0-9]{0,5}(?:\.[A-Z])?(?:@(XNAS|XNYS|ARCX|XASE|BATS|IEXG))?$/.test(symbol);
  const traceAvailable = mode === 'live' || equity;
  const showTrace = traceOpen && traceAvailable && !replay;
  const chartFeed = chart.data?.feed;
  const live = useMarketFeed(traceAvailable && !replay ? symbol : null, equity ? undefined : interval, events => {
    if (mode !== 'live' || (chartFeed && !sameFeed(chartFeed, binanceSpot))) return;
    candles.current?.apply(events, interval, chartFeed ? chart.bars.at(-1) : undefined);
  }, { quotes: mode === 'live' && (active || showTrace), equity, equityScope: equity ? props.equityLive ?? undefined : undefined,
    onMessage: event => trace.current?.append(event), onDiscontinuity: () => {
      trace.current?.clear();
      if (mode === 'live') {
        candles.current?.reset();
        chart.reconcile();
      }
    } });
  const liveBars = useMemo(() => !replay && mode === 'live' ? projection.current!.project(chart.bars, candles.current!.tail(chart.bars.at(-1))) : undefined,
    [chart.bars, live.candleRevision, replay, mode]);
  const compare = useRequest<BarPage>(comparison && comparison !== symbol && layout === 1 ? barsUrl(mode, comparison, interval) : null, mode === 'live' ? 18000 : 0);
  const canDepth = mode === 'live' && symbol.startsWith('binance:') && layout === 1 && !replay;
  const depth = useRequest<Depth>(depthOpen && canDepth ? `/api/depth?symbol=${encodeURIComponent(symbol)}` : null, 10000);
  const key = `${mode}:${symbol}:${interval}`;
  const drawings = props.drawingMap[key] ?? noDrawings;
  const traceExecution = showTrace && equity ? live.execution : undefined;
  const quoteMatchesSymbol = !chart.data || chart.data.symbol === stockQuote?.symbol;
  const stockPrice = quoteMatchesSymbol ? stockQuote?.price : undefined;
  const stockTime = stockQuote?.time;
  const openBar = !replay && mode === 'stock' ? chart.data?.openBar : undefined;
  const forming = openBar && openBar.time > (chart.bars.at(-1)?.time ?? -Infinity) ? openBar : undefined;
  const alignedStockPrice = forming && quoteMatchesSymbol && sameFeed(forming.feed, stockQuote?.feed) && stockTime !== undefined &&
    stockTime >= Math.max(forming.sampledAt, forming.startTime ?? forming.time) &&
    stockTime < forming.endTime ? stockPrice : undefined;
  const bands = useMemo(() => {
    if (replay) return replay.bars.slice(0, replay.index + 1);
    if (!forming) return chart.bars;
    const candle = alignedStockPrice === undefined ? forming : {
      ...forming, close: alignedStockPrice, high: Math.max(forming.high, alignedStockPrice), low: Math.min(forming.low, alignedStockPrice),
    };
    return [...chart.bars, ...projection.current!.project(chart.bars, [candle])];
  }, [replay, chart.bars, forming, alignedStockPrice]);
  const current = liveBars?.at(-1) ?? bands.at(-1);
  const previous = bands.at(-2);
  const change = current && previous?.close ? 100 * (current.close / previous.close - 1) : undefined;
  const intervalsForMode = mode === 'stock' ? chart.data?.supportedIntervals ?? stockIntervals : intervals;
  const symbolLabel = shortSymbol(symbol, chart.data?.label);
  const deltaSelected = layout <= 2 && studies.includes('delta');
  const deltaStart = chart.bars[0]?.time ?? forming?.time;
  const deltaEnd = forming?.time ?? chart.bars.at(-1)?.time;
  const deltaUrl = mode === 'stock' && chartFeed?.provider === 'yahoo_chart' && deltaSelected && deltaStart !== undefined && deltaEnd !== undefined
    ? `/api/volume-delta?${new URLSearchParams({ symbol, interval, start: String(deltaStart), end: String(deltaEnd) })}` : null;
  const stockDelta = useRequest<StockDelta>(deltaUrl, 180000, true);
  const deltaTailUrl = deltaUrl && regularQuote && interval !== '1m' ? `${deltaUrl}&tail=1` : null;
  const duringSession = sessionEnd !== undefined && Date.now() / 1000 - (stockQuote?.delaySeconds ?? 0) < sessionEnd;
  const stockDeltaTail = useRequest<StockDelta>(deltaTailUrl, active && duringSession ? 12000 : 0, true);
  const formingTime = forming?.time;
  const estimatedDelta = useMemo(() => {
    if (!stockDelta.data?.bars.length && !stockDeltaTail.data?.bars.length) return undefined;
    const candleTimes = new Set(chart.bars.map(bar => bar.time));
    if (formingTime !== undefined) candleTimes.add(formingTime);
    const values = new Map<number, StockDeltaPoint>();
    for (const response of [stockDelta.data, stockDeltaTail.data]) {
      if (response?.source !== chartFeed?.provider) continue;
      for (const point of response?.bars ?? []) {
        if (!candleTimes.has(point.time)) continue;
        const previous = values.get(point.time);
        if (!previous || point.sampledThrough >= previous.sampledThrough) values.set(point.time, point);
      }
    }
    return values.size ? new Map([...values].sort(([left], [right]) => left - right)) : undefined;
  }, [stockDelta.data, stockDeltaTail.data, chartFeed?.provider, chart.bars, formingTime]);
  const deltaIntervals = useMemo(() => [...new Set(Array.from(estimatedDelta?.values() ?? [], point => point.lowerInterval))]
    .sort((left, right) => seconds[left] - seconds[right]), [estimatedDelta]);
  const firstEstimate = estimatedDelta?.keys().next().value;
  const hasNativeDelta = mode === 'live' || (mode === 'lake' && bands.some(bar => bar.buyVolume != null && bar.sellVolume != null));
  const chartStudies = layout > 2 ? ['volume'] as Study[] : deltaSelected && !hasNativeDelta && !estimatedDelta
    ? studies.filter(study => study !== 'delta') : studies;
  let deltaStatus: string | undefined;
  if (deltaSelected && mode === 'stock') {
    if (chartFeed && !deltaUrl) deltaStatus = 'Bu veri kaynağında hacim deltası yok';
    else if (stockDelta.error) deltaStatus = estimatedDelta ? 'Tahmini delta · Yenileme bekleniyor' : 'Tahmini delta şu anda alınamıyor';
    else if (stockDelta.loading || !stockDelta.data) deltaStatus = estimatedDelta ? undefined : 'Tahmini delta yükleniyor…';
    else if (stockDelta.data.reason === 'unsupported_interval') deltaStatus = 'Bu aralık için daha kısa mum verisi yok';
    else if (!estimatedDelta) deltaStatus = 'Bu dönem için tahmini delta verisi yok';
    else if (firstEstimate !== undefined && firstEstimate > (deltaStart ?? 0)) deltaStatus = `Tahmini delta ${timestamp(firstEstimate)} itibarıyla`;
  } else if (deltaSelected && !hasNativeDelta) {
    deltaStatus = 'Bu veri kaynağında yönlü hacim yok';
  }
  const spotTrade = sameFeed(live.last?.feed, chartFeed ?? binanceSpot) ? live.last : undefined;
  const marketPrice = sameFeed(market?.feed, chartFeed ?? binanceSpot) ? market?.price : undefined;
  const latestPrice = mode === 'stock' ? stockPrice : mode === 'live' ? spotTrade?.price ?? marketPrice : current?.close;
  const displayedPrice = replay ? current?.close : traceExecution?.price ?? (showTrace && equity ? undefined : latestPrice);
  const displayedAt = !replay && (spotTrade?.time ?? traceExecution?.time);
  const stockQuotedAt = !replay && !showTrace ? stockQuote?.time : undefined;
  const stockSessionClosed = sessionStart !== undefined && sessionEnd !== undefined &&
    (Date.now() / 1000 < sessionStart || Date.now() / 1000 >= sessionEnd);
  const quoteFeed = showTrace && equity ? traceExecution?.feed : mode === 'stock' ? stockQuote?.feed : spotTrade?.feed ?? market?.feed;
  const priceSource = feedLabel(quoteFeed);
  const spotAxis = mode === 'live' && live.state === 'live' && !!spotTrade && current?.time === liveBarTime(spotTrade.time, interval) &&
    current.close === spotTrade.price;
  const barUpdatedAt = !replay && mode === 'live' && live.barUpdatedAt;
  const displayedChange = replay || mode === 'lake' ? change : mode === 'live' ? market?.change : showTrace ? undefined : stockQuote?.change;
  const visibleDrawings = !replay ? drawings : drawings.filter(drawing => Math.max(drawing.a.time, drawing.b?.time ?? 0) <= (current?.time ?? 0));
  const ready = !!chart.data?.bars.length;

  useEffect(() => {
    if (!active || layout !== 1 || !ready || mode === 'lake') return;
    const other = mode === 'stock' ? (interval === '1m' ? '5m' : '1m') : (interval === '1m' ? '1h' : '1m');
    if (!intervalsForMode.includes(other)) return;
    const timer = window.setTimeout(() => warmChart(mode, symbol, other), 750);
    return () => window.clearTimeout(timer);
  }, [active, layout, ready, mode, interval, intervalsForMode, symbol]);

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      setReplay(value => value && value.index < value.bars.length - 1 ? { ...value, index: value.index + 1 } : value);
    }, 1000 / speed);
    return () => window.clearInterval(timer);
  }, [playing, speed]);
  const replayEnded = replay !== undefined && replay.index >= replay.bars.length - 1;
  useEffect(() => { if (replayEnded) setPlaying(false); }, [replayEnded]);

  function toggleReplay() {
    setPlaying(false);
    if (replay) {
      setReplay(undefined);
      return;
    }
    const closed = mode === 'lake' ? chart.bars : chart.bars.filter(bar => bar.closed);
    if (closed.length > 1) setReplay({ bars: closed, index: Math.max(0, closed.length - 121) });
  }
  function moveReplay(offset: number) {
    setPlaying(false);
    setReplay(value => value && { ...value, index: Math.min(value.bars.length - 1, Math.max(0, value.index + offset)) });
  }
  function changeStudy(name: Study) {
    setStudies(values => values.includes(name) ? values.filter(value => value !== name) : [...values, name]);
  }
  function createAlert(value?: number) {
    props.alert({ mode, symbol, interval, price: value ?? latestPrice ?? undefined, marketPrice: latestPrice ?? undefined,
      currency: chart.data?.currency ?? stockQuote?.currency });
  }

  return <section className={`workspace-pane ${layout > 1 ? 'small-pane' : ''} ${active && layout > 1 ? 'focused-pane' : ''}${props.dropTarget ? ' pane-drop-target' : ''}`}
    ref={section} data-chart-index={props.index} data-feed={chartFeed?.id} onPointerDown={props.activate} onFocusCapture={props.activate} aria-label={`${shortSymbol(symbol)} grafiği`}>
    <div className="instrument-head">
      <div className="instrument-name"><h1 title={symbolLabel}>{symbolLabel}</h1></div>
      {layout === 1 && <div className="intervals pane-intervals" aria-label="Zaman aralığı">
        {intervalsForMode.map(value => <button key={value} type="button" className={interval === value ? 'selected' : ''} aria-pressed={interval === value}
          onPointerEnter={() => { if (value !== interval && ready) scheduleChartWarmup(mode, symbol, value); }} onPointerLeave={cancelChartWarmup}
          onClick={() => props.setInterval(value)}>{intervalLabel[value]}</button>)}
      </div>}
      <select className="pane-interval-select" aria-label="Zaman aralığı" value={interval} onChange={event => props.setInterval(event.target.value as Interval)}>
        {intervalsForMode.map(value => <option value={value} key={value}>{intervalLabel[value]}</option>)}
      </select>
      <span className="toolbar-spacer" />
      <div className="instrument-value" title={replay ? 'Oynatılan mumun kapanışı' : mode === 'lake' ? 'Son mumun kapanışı'
        : ['Son fiyat', priceSource, stockQuotedAt ? timestamp(stockQuotedAt) : undefined].filter(Boolean).join(' · ')}>
        <strong>{livePrice(displayedPrice)}</strong>
        {displayedChange != null && <span className={tone(displayedChange)}>{percent(displayedChange)}</span>}
      </div>
      {traceAvailable && <button type="button" className={`quiet-button trace-toggle${showTrace ? ' selected' : ''}`}
        aria-label="Canlı fiyat çizgisi" aria-pressed={showTrace} disabled={!!replay} title="İşlem fiyatını ve anlık alış-satış kotasyonlarını göster"
        onClick={() => setTraceOpen(open => !open)}><Activity size={14} /><span>Akış</span></button>}
      {layout === 1 && <>
        <label className="toolbar-select chart-type-select" title="Grafik türü"><CandlestickChart size={15} /><select aria-label="Grafik türü" value={type} onChange={event => setType(event.target.value as ChartType)}>
          {Object.entries(chartTypes).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select></label>
        <details className="study-menu"><summary title="Göstergeler" aria-label="Göstergeler"><Activity size={16} /> <span>Göstergeler</span> <ChevronDown size={13} /></summary>
          <div className="study-options">
            {(Object.entries(studyLabels) as [Study, string][]).map(([id, label]) => <label key={id}><input type="checkbox" checked={studies.includes(id)} onChange={() => changeStudy(id)} />
              {id === 'delta' && mode === 'stock' ? 'Hacim deltası (tahmini)' : label}</label>)}
          </div>
        </details>
        <details className="chart-menu"><summary className="tool" aria-label="Grafik seçenekleri" title="Grafik seçenekleri"><Ellipsis size={18} /></summary>
          <div className="chart-menu-content">
            <div className="instrument-metrics" aria-label="Piyasa özeti">
              {metric(replay ? current?.open : market?.high ?? current?.high, replay ? 'Mum açılışı' : market ? '24 sa en yüksek' : 'Mumun en yükseği')}
              {metric(replay ? current?.high : market?.low ?? current?.low, replay ? 'Mumun en yükseği' : market ? '24 sa en düşük' : 'Mumun en düşüğü')}
              {metric(replay ? current?.low : market?.quoteVolume ?? current?.volume ?? undefined,
                replay ? 'Mumun en düşüğü' : market ? '24 sa hacim (USDT)' : 'Mum hacmi', replay ? price : amount)}
              {metric(current?.rsi14 ?? undefined, 'RSI 14')}
            </div>
            <button className={replay ? 'quiet-button selected' : 'quiet-button'} aria-pressed={!!replay} disabled={chart.bars.length < 2} onClick={toggleReplay}><History size={16} /> Geçmişi oynat</button>
            <button className="quiet-button" disabled={!chart.bars.length} onClick={() => exportBars(symbol, interval, chart.data?.source ?? 'crocodile', replay ? bands : chart.bars)}><Download size={16} /> Mumları CSV olarak indir</button>
            <button className={log ? 'quiet-button selected' : 'quiet-button'} onClick={() => setLog(value => !value)} aria-pressed={log} disabled={!current}>Logaritmik ölçek</button>
            {canDepth && <button className={depthOpen ? 'quiet-button selected' : 'quiet-button'} aria-pressed={depthOpen} onClick={() => setDepthOpen(value => !value)}><Waves size={16} /> Emir defteri</button>}
            {canDepth && <button className={flowOpen ? 'quiet-button selected' : 'quiet-button'} aria-pressed={flowOpen} onClick={() => setFlowOpen(value => !value)}><ArrowDownUp size={16} /> Emir akışı</button>}
            <label className="toolbar-select compare-select"><select aria-label="Karşılaştırma sembolü" value={comparison} onChange={event => setComparison(event.target.value)}>
              <option value="">Sembolle karşılaştır</option>
              {watch.filter(value => value !== symbol).map(value => <option key={value} value={value}>{shortSymbol(value)}</option>)}
            </select></label>
          </div>
        </details>
        <button className={watch.includes(symbol) ? 'tool starred' : 'tool'} title="Favori" aria-label="Favori" aria-pressed={watch.includes(symbol)} onClick={props.pin}><Star size={16} /></button>
      </>}
      <button className="tool chart-alert" title="Fiyat alarmı kur" aria-label="Fiyat alarmı kur" onClick={() => createAlert()}><BellPlus size={17} /></button>
    </div>
    {chart.error && <div className="inline-error" role="alert">{chart.error} <button className="text-button" onClick={chart.retry}>Tekrar dene</button></div>}
    {chart.loading && !current && !showTrace && <div className="empty chart-empty"><span className="spinner" /> Mumlar yükleniyor…</div>}
    {!chart.loading && !current && !chart.error && !showTrace && <div className="empty chart-empty">
      <CandlestickChart size={26} /><strong>Bu aralıkta bar yok</strong><span>{mode === 'lake' ? 'Arşivde kayıtlı başka bir sembol veya aralık seç.' : 'Farklı bir zaman aralığı seç.'}</span>
    </div>}
    {showTrace ? <RealtimeTrace buffer={trace.current} state={live.state} phase={mode === 'live' ? 'Binance Spot' : `Alpaca ${props.equityLive?.toUpperCase()}`} />
      : current && <Chart bars={bands} liveBars={liveBars} type={layout <= 2 ? type : 'candles'} studies={chartStudies}
      drawings={layout === 1 ? visibleDrawings : noDrawings}
      setDrawings={next => props.setDrawings(key, next)}
      compareBars={compare.data?.bars ?? noBars} comparison={comparison ? shortSymbol(comparison) : undefined}
      replay={!!replay} log={log} section={section} compact={layout > 1} showSeconds={interval === '1s'}
      quoteAxis={!replay && (spotAxis || alignedStockPrice !== undefined)} latestPrice={latestPrice ?? undefined}
      liveRevision={live.resyncRevision}
      estimatedDelta={mode === 'stock' ? estimatedDelta : undefined}
      deltaIntervals={deltaIntervals}
      loadOlder={!replay && !chart.done ? chart.loadMore : undefined} alertAt={createAlert} alertPrices={props.alertPrices} />}
    {replay && <div className="replay-bar" aria-label="Geçmiş oynatma">
      <button className="tool" onClick={() => moveReplay(-1)} aria-label="Önceki bar"><ChevronLeft size={19} /></button>
      <button className="tool" disabled={replayEnded} onClick={() => setPlaying(value => !value)} aria-label={playing ? 'Duraklat' : 'Oynat'}>{playing ? <Pause size={18} /> : <Play size={18} />}</button>
      <button className="tool" onClick={() => moveReplay(1)} disabled={replayEnded} aria-label="Sonraki bar"><SkipForward size={17} /></button>
      <label className="replay-slider"><span>{timestamp(current?.time)}</span><input type="range" aria-label="Replay barı" min={0} max={replay.bars.length - 1} value={replay.index}
        onChange={event => { const index = Number(event.target.value); setPlaying(false); setReplay(value => value && { ...value, index }); }} /></label>
      <select aria-label="Oynatma hızı" value={speed} onChange={event => setSpeed(Number(event.target.value))}><option value="1">1×</option><option value="2">2×</option><option value="4">4×</option><option value="8">8×</option></select>
      <button onClick={toggleReplay} className="quiet-button"><RotateCcw size={15} /> Çık</button>
    </div>}
    {(chart.pageError || compare.error) && <div className="inline-error" role="alert">{[chart.pageError, compare.error].filter(Boolean).join(' · ')}</div>}
    {depthOpen && canDepth && <DepthPanel depth={depth.data} error={depth.error} retry={depth.retry} />}
    {flowOpen && canDepth && <OrderFlow symbol={symbol} />}
    {layout === 1 && !showTrace && <div className="pane-status"><span>{amount(bands.length)} bar</span>
      {chart.saved && !replay && <span>Önbellekten</span>}
      <span className={!replay && mode === 'live' && live.state === 'live' ? 'positive' : undefined}>
        {replay ? 'Replay' : mode === 'live' ? live.state === 'live' ? 'Binance Spot · Canlı akış' : 'Anlık görüntü · Akış bekleniyor'
          : mode === 'stock' ? chart.data?.delaySeconds ? `${Math.ceil(chart.data.delaySeconds / 60)} dk gecikmeli` : 'Sorgulanan mum verisi' : 'Yerel arşiv'}
      </span>
      {mode === 'live' && !replay && live.coverage === 'gap' && <span role="status" className="muted">Akışta boşluk algılandı</span>}
      {mode === 'stock' && !replay && stockSessionClosed && <span>Piyasa kapalı</span>}
      {mode === 'stock' && !equity && <span>Canlı işlem akışı bağlı değil</span>}
      {!replay && mode === 'live' && live.state === 'live' && live.quote && <span className="quote-status" data-received-at={live.quote.receivedAt}>
        Alış {livePrice(live.quote.bid)} · Satış {livePrice(live.quote.ask)}</span>}
      {displayedAt && <span className="market-pulse"><i /> Son işlem {millisecondTime(displayedAt)}</span>}
      {stockQuotedAt && <span title={timestamp(stockQuotedAt)}>Son fiyat {timestamp(stockQuotedAt, true)}</span>}
      {deltaTailUrl && deltaEnd !== undefined && estimatedDelta?.get(deltaEnd)?.sampledThrough &&
        <span title="Hesaba giren son alt mumun bitişi">Delta {timestamp(estimatedDelta.get(deltaEnd)?.sampledThrough, true)}’ye kadar</span>}
      {forming && <span>Seans mumu açık</span>}
      {deltaStatus && <span role="status">{deltaStatus}</span>}
      {barUpdatedAt && <span className="bar-update">Mum {millisecondTime(barUpdatedAt)}</span>}
      {bands.length > 0 && <span>İlk bar {timestamp(bands[0].time)}</span>}
      {!replay && (chart.paging || chart.done) && <span role="status">{chart.paging ? 'Geçmiş yükleniyor…' : 'Kaynağın ilk barına ulaşıldı'}</span>}
      {mode !== 'live' && chart.data?.observedAt && <span>Gözlem {timestamp(chart.data.observedAt, true)}</span>}</div>}
  </section>;
}
