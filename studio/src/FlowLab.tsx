import { useEffect, useMemo, useRef, useState } from 'react';
import { AreaSeries, LineStyle, createChart, type IChartApi, type ISeriesApi, type Time, type UTCTimestamp } from 'lightweight-charts';
import { Activity, ArrowDownUp, BarChartHorizontal, Download, Grid3X3, Search } from 'lucide-react';
import { baseChartOptions, CHART_COLORS } from './chart-theme';
import { amount, download, intervalLabel, price, seconds, shortSymbol, stockIntervals, timestamp, tone, useRequest, type Bar, type BarPage, type Interval, type Mode } from './data';
import { LiveCandles, millisecondTime, useMarketFeed } from './live-feed';
import { flowPeriods, type FlowOptions } from './flow-options';
import { TickerIcon } from './TickerIcon';

type Level = { low: number; high: number };
type Cell = { index: number; buy: number; sell: number; unknown: number; trades: number };
type FlowBar = {
  time: number; open: number; high: number; low: number; close: number;
  buy: number; sell: number; unknown: number; delta: number | null; volume: number; trades: number;
  cumulativeDelta: number | null; cells: Cell[];
};
type StockDeltaBar = {
  time: number; open: number; high: number; low: number; close: number;
  buy: number; sell: number; unknown: number; delta: number; volume: number; cumulativeDelta: number;
};
type Flow = {
  symbol: string; source: string | null; mode: Mode; start: number; end: number;
  firstAt: number | null; lastAt: number | null; tradeCount: number; unknownSideCount: number;
  coverage: 'lake-recorded' | 'provider-complete' | 'provider-truncated' | 'rolling'; barSeconds: number;
  levels: Level[]; bars: FlowBar[];
};
type View = 'footprint' | 'profile' | 'tpo';
type TradeSide = 'buy' | 'sell' | 'unknown';
type Trade = { id: string; time: number; amount: number; price: number; side: TradeSide };

function archiveUrl(symbol: string, settings: FlowOptions, minutes: number, interval: Interval) {
  if (!symbol) return null;
  const params = new URLSearchParams({ symbol, mode: 'lake', latest: '1', levels: String(settings.levels),
    window: String(minutes * 60), bar_seconds: String(seconds[interval]) });
  if (settings.archiveSource) params.set('source', settings.archiveSource);
  return `/api/flow?${params}`;
}

const noBars: Bar[] = [];

function flowFromBars(
  symbol: string,
  inputBars: StockDeltaBar[],
  levelsCount: number,
  barSeconds: number,
  sourceOverride: string,
): Flow | undefined {
  if (!inputBars.length) return undefined;
  let low = inputBars[0].low;
  let high = inputBars[0].high;
  for (let i = 1; i < inputBars.length; i++) {
    if (inputBars[i].low < low) low = inputBars[i].low;
    if (inputBars[i].high > high) high = inputBars[i].high;
  }
  const step = (high - low) / levelsCount;
  const levels = Array.from({ length: step ? levelsCount : 1 }, (_, index) => ({
    low: low + step * index, high: low + step * (index + 1),
  }));
  const bars: FlowBar[] = inputBars.map(item => {
    const idx = step ? Math.min(levels.length - 1, Math.floor((item.close - low) / step)) : 0;
    return {
      time: item.time,
      open: item.open,
      high: item.high,
      low: item.low,
      close: item.close,
      buy: item.buy,
      sell: item.sell,
      unknown: item.unknown,
      delta: item.delta,
      cumulativeDelta: item.cumulativeDelta,
      volume: item.volume,
      trades: 1,
      cells: [{ index: idx, buy: item.buy, sell: item.sell, unknown: item.unknown, trades: 1 }],
    };
  });
  return {
    symbol,
    source: sourceOverride,
    mode: 'stock',
    start: inputBars[0].time,
    end: inputBars[inputBars.length - 1].time,
    firstAt: inputBars[0].time,
    lastAt: inputBars[inputBars.length - 1].time,
    tradeCount: inputBars.length,
    unknownSideCount: inputBars.filter(b => b.unknown > 0).length,
    coverage: 'rolling',
    barSeconds,
    levels,
    bars,
  };
}

function rollingFlow(
  symbol: string,
  seed: Trade[],
  observed: Map<string, Trade>,
  minutes: number,
  levelsCount: number,
  barSeconds: number,
  modeOverride: Mode = 'live',
  sourceOverride = 'binance',
  fullSession = false,
): Flow | undefined {
  const trades = new Map(seed.map(trade => [trade.id, trade]));
  for (const [id, trade] of observed) trades.set(id, trade);
  const sorted = [...trades.values()].sort((a, b) => a.time - b.time).slice(-8000);
  const end = sorted.at(-1)?.time;
  if (end === undefined) return undefined;
  const start = fullSession ? sorted[0].time : end - minutes * 60;
  const recent = fullSession ? sorted : sorted.filter(trade => trade.time >= start);
  if (!recent.length) return undefined;
  let low = recent[0].price;
  let high = recent[0].price;
  for (let i = 1; i < recent.length; i++) {
    const p = recent[i].price;
    if (p < low) low = p;
    if (p > high) high = p;
  }
  const step = (high - low) / levelsCount;
  const levels = Array.from({ length: step ? levelsCount : 1 }, (_, index) => ({
    low: low + step * index, high: low + step * (index + 1),
  }));
  const bars = new Map<number, FlowBar>();
  const cells = new Map<number, Map<number, Cell>>();
  let cumulativeDelta = 0;
  let unknownSideCount = 0;
  for (const trade of recent) {
    const time = Math.floor(trade.time / barSeconds) * barSeconds;
    const index = step ? Math.min(levels.length - 1, Math.floor((trade.price - low) / step)) : 0;
    if (!bars.has(time)) {
      bars.set(time, { time, open: trade.price, close: trade.price, high: trade.price, low: trade.price,
        buy: 0, sell: 0, unknown: 0, delta: 0, cumulativeDelta: 0, volume: 0, trades: 0, cells: [] });
      cells.set(time, new Map());
    }
    const bar = bars.get(time)!;
    const bucket = cells.get(time)!;
    if (!bucket.has(index)) {
      const cell = { index, buy: 0, sell: 0, unknown: 0, trades: 0 };
      bucket.set(index, cell);
      bar.cells.push(cell);
    }
    const cell = bucket.get(index)!;
    const side: TradeSide = trade.side === 'buy' || trade.side === 'sell' ? trade.side : 'unknown';
    if (side === 'unknown') unknownSideCount++;
    cell[side] += trade.amount;
    cell.trades++;
    bar[side] += trade.amount;
    bar.trades++;
    bar.volume += trade.amount;
    bar.high = Math.max(bar.high, trade.price);
    bar.low = Math.min(bar.low, trade.price);
    bar.close = trade.price;
    bar.delta = bar.buy - bar.sell;
    if (side === 'buy') cumulativeDelta += trade.amount;
    else if (side === 'sell') cumulativeDelta -= trade.amount;
    bar.cumulativeDelta = cumulativeDelta;
  }
  return { symbol, source: sourceOverride, mode: modeOverride, start, end, firstAt: recent[0].time, lastAt: end,
    tradeCount: recent.length, unknownSideCount, coverage: 'rolling', barSeconds, levels, bars: [...bars.values()] };
}

const binPriceFormat = new Intl.NumberFormat('tr-TR', { maximumSignificantDigits: 9 });
const timeOfDayFormat = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function binPrice(value: number) {
  return binPriceFormat.format(value);
}

function levelLabel(level: Level) {
  return level.low === level.high ? binPrice(level.low) : `${binPrice(level.low)} – ${binPrice(level.high)}`;
}

function timeOfDay(epoch: number) {
  return timeOfDayFormat.format(epoch * 1000);
}

type DeltaPoint = Pick<FlowBar, 'time' | 'cumulativeDelta'>;

function candleDelta(history: Bar[], updates: Bar[], count: number, step: number) {
  if (!history.length) return undefined;
  const merged = new Map(history.map(bar => [bar.time, bar]));
  for (const bar of updates) if (!merged.get(bar.time)?.closed && bar.buyVolume != null && bar.sellVolume != null) merged.set(bar.time, bar);
  const latest = updates.at(-1)?.time ?? history.at(-1)!.time;
  const start = latest - (count - 1) * step;
  const bars: DeltaPoint[] = [];
  let buy = 0;
  let sell = 0;
  let trades = 0;
  let missing = 0;
  for (let time = start; time <= latest; time += step) {
    const bar = merged.get(time);
    if (!bar || bar.buyVolume == null || bar.sellVolume == null) {
      missing++;
      bars.push({ time, cumulativeDelta: null });
      continue;
    }
    buy += bar.buyVolume;
    sell += bar.sellVolume;
    trades += bar.trades ?? 0;
    bars.push({ time, cumulativeDelta: buy - sell });
  }
  return { bars, buy, sell, trades, missing };
}

function DeltaChart({ bars, pickBar }: { bars: DeltaPoint[]; pickBar: (time: number) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const api = useRef<IChartApi>(null);
  const plot = useRef<ISeriesApi<'Area'>>(null);
  const ready = useRef(false);
  const markPoints = bars.length <= 30;
  useEffect(() => {
    if (!host.current) return;
    const chart = createChart(host.current, baseChartOptions({
      textColor: CHART_COLORS.mutedText,
      horzGridColor: '#25374d',
      crosshair: undefined,
      timeScale: { secondsVisible: false, minBarSpacing: 0.04 },
      localization: { priceFormatter: amount, timeFormatter: (value: Time) => timestamp(Number(value)) },
    }));
    api.current = chart;
    plot.current = chart.addSeries(AreaSeries, {
      lineColor: '#9babff', topColor: '#9aa8f650', bottomColor: '#9aa8f604', lineWidth: 2,
      pointMarkersVisible: true, priceLineVisible: false, lastValueVisible: false,
    });
    plot.current.createPriceLine({ price: 0, color: '#74859d88', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false });
    chart.subscribeClick(event => { if (typeof event.time === 'number') pickBar(event.time); });
    return () => { chart.remove(); api.current = null; plot.current = null; ready.current = false; };
  }, [pickBar]);
  useEffect(() => {
    plot.current?.applyOptions({ pointMarkersVisible: markPoints });
  }, [markPoints]);
  useEffect(() => {
    plot.current?.setData(bars.map(bar => bar.cumulativeDelta === null
      ? { time: bar.time as UTCTimestamp }
      : { time: bar.time as UTCTimestamp, value: bar.cumulativeDelta }));
    if (!ready.current && bars.length) {
      api.current?.timeScale().fitContent();
      ready.current = true;
    }
  }, [bars]);
  return <div className="cvd-chart" ref={host} aria-label="Kümülatif hacim deltası" />;
}

function exportFlow(flow: Flow) {
  const lines = ['bar_utc,price_low,price_high,buy_volume,sell_volume,unknown_volume,trade_records,coverage'];
  for (const bar of flow.bars) {
    for (const cell of bar.cells) {
      const level = flow.levels[cell.index];
      if (!level) continue;
      lines.push([
        new Date(bar.time * 1000).toISOString(), level.low, level.high,
        cell.buy, cell.sell, cell.unknown, cell.trades, flow.coverage,
      ].join(','));
    }
  }
  download(`${flow.symbol.replace(/[^a-z0-9._-]/gi, '_')}-emir-akisi.csv`, lines.join('\n'));
}

export function FlowLab({ mode, symbol, settings, changePeriod, chooseSymbol }: {
  mode: Mode; symbol: string; settings: FlowOptions; changePeriod: (minutes: number) => void; chooseSymbol: () => void;
}) {
  const [view, setView] = useState<View>('footprint');
  const [selected, setSelected] = useState<number>();
  const [stockInterval, setStockInterval] = useState<Interval>('1d');
  const period = flowPeriods.find(value => value.minutes === settings.periodMinutes) ?? flowPeriods[3];
  const step = mode === 'stock' ? seconds[stockInterval] : seconds[period.interval];
  const count = period.minutes * 60 / step;
  const candles = useRef<{ interval: Interval; updates: LiveCandles }>({ interval: period.interval, updates: new LiveCandles() });
  const candlesUrl = mode === 'live' && symbol
    ? `/api/bars?${new URLSearchParams({ mode, symbol, interval: period.interval, limit: String(count + 2) })}` : null;
  const series = useRequest<BarPage>(candlesUrl, 18000);
  const history = series.data?.bars ?? noBars;
  const recent = useRef(new Map<string, Trade>());
  const [flowRevision, setFlowRevision] = useState(0);
  const flowThrottle = useRef<number | undefined>(undefined);
  useEffect(() => () => {
    if (flowThrottle.current !== undefined) window.clearTimeout(flowThrottle.current);
  }, []);
  useEffect(() => {
    candles.current = { interval: period.interval, updates: new LiveCandles() };
    recent.current.clear();
    if (flowThrottle.current !== undefined) {
      window.clearTimeout(flowThrottle.current);
      flowThrottle.current = undefined;
    }
    setFlowRevision(revision => revision + 1);
  }, [period.interval, mode, symbol, stockInterval]);
  const stream = useMarketFeed(mode === 'live' ? symbol || null : null, period.interval, events => {
    candles.current.updates.apply(events, period.interval, history.at(-1));
    let dirty = false;
    for (const event of events) if (event.type === 'trade') {
      recent.current.set(event.id, { ...event, time: event.time / 1000 });
      dirty = true;
    }
    while (recent.current.size > 8000) recent.current.delete(recent.current.keys().next().value!);
    if (dirty && flowThrottle.current === undefined) {
      flowThrottle.current = window.setTimeout(() => {
        flowThrottle.current = undefined;
        setFlowRevision(revision => revision + 1);
      }, 250);
    }
  }, {
    onDiscontinuity: () => {
      candles.current.updates.reset();
      recent.current.clear();
      setFlowRevision(revision => revision + 1);
      series.retry();
    },
  });
  const seed = useRequest<{ trades: Trade[] }>(mode === 'live' && symbol ? `/api/orderflow?symbol=${encodeURIComponent(symbol)}` : null, 10000);
  const stockSeed = useRequest<{ source: string; sourceLabel?: string; trades: Trade[]; deltaBars?: StockDeltaBar[] }>(
    mode === 'stock' && symbol
      ? `/api/orderflow?${new URLSearchParams({ mode: 'stock', symbol, interval: stockInterval, full: '1' })}`
      : null,
    stockInterval === '1d' || stockInterval === '1w' ? 90000 : 20000,
  );
  const archive = useRequest<Flow>(mode === 'lake' ? archiveUrl(symbol, settings, period.minutes, period.interval) : null);
  const rolling = useMemo(() => rollingFlow(symbol, seed.data?.trades ?? [], recent.current, period.minutes, settings.levels, step),
    [symbol, seed.data, period.minutes, settings.levels, step, flowRevision]);
  const stockFlow = useMemo(() => {
    if (mode !== 'stock' || !stockSeed.data) return undefined;
    if (stockSeed.data.deltaBars?.length) {
      return flowFromBars(symbol, stockSeed.data.deltaBars, settings.levels, step, stockSeed.data.source ?? 'yahoo_chart');
    }
    return rollingFlow(symbol, stockSeed.data.trades ?? [], new Map(), period.minutes, settings.levels, step, 'stock', stockSeed.data.source ?? 'yahoo_chart', true);
  }, [mode, symbol, stockSeed.data, period.minutes, settings.levels, step]);
  const data = mode === 'live' ? rolling : mode === 'stock' ? stockFlow : archive.data;
  const cumulative = useMemo(() => mode === 'live' && candleDelta(history, candles.current!.updates.tail(history.at(-1)), count, step),
    [mode, history, count, step, flowRevision]);
  const deltaBars = mode === 'live' ? (cumulative || undefined)?.bars : data?.bars;
  const displayedDelta = deltaBars?.find(item => item.time === selected)?.cumulativeDelta
    ?? deltaBars?.filter(item => item.cumulativeDelta !== null).at(-1)?.cumulativeDelta;
  const error = mode === 'live'
    ? series.error ?? (seed.error && !rolling ? seed.error : undefined)
    : mode === 'stock'
      ? stockSeed.error
      : archive.error;
  const bar = data?.bars.find(item => item.time === selected) ?? data?.bars.at(-1);
  const summary = useMemo(() => {
    const rows = data?.levels.map((_, index) => ({ index, buy: 0, sell: 0, unknown: 0, trades: 0, timeSlots: 0 })) ?? [];
    for (const item of data?.bars ?? []) {
      for (const cell of item.cells) {
        const row = rows[cell.index];
        if (!row) continue;
        row.buy += cell.buy;
        row.sell += cell.sell;
        row.unknown += cell.unknown;
        row.trades += cell.trades;
        row.timeSlots += Number(cell.trades > 0);
      }
    }
    return rows;
  }, [data]);
  const totals = summary.reduce((total, cell) => ({
    buy: total.buy + cell.buy, sell: total.sell + cell.sell, unknown: total.unknown + cell.unknown,
  }), { buy: 0, sell: 0, unknown: 0 });
  let maxValue = 1e-12;
  for (const row of summary) {
    const v = view === 'tpo' ? row.timeSlots : row.buy + row.sell + row.unknown;
    if (v > maxValue) maxValue = v;
  }
  const bars = data?.bars.slice(-24) ?? [];
  const tapeMap = bars.map(item => new Map(item.cells.map(cell => [cell.index, cell])));
  let maxDelta = 1e-12;
  for (const item of bars) {
    for (const cell of item.cells) {
      const d = Math.abs(cell.buy - cell.sell);
      if (d > maxDelta) maxDelta = d;
    }
  }

  return <section className="analysis-page flow-lab">
    <div className="page-title">
      <div><h1>Emir akışı</h1>
        <button className="quiet-button flow-symbol" onClick={chooseSymbol}>
          {symbol ? <TickerIcon symbol={symbol} size={18} /> : <Search size={15} />}
          <span>{symbol ? shortSymbol(symbol) : 'Sembol seç'}</span>
        </button>
        {mode === 'live' && stream.last && <span className="flow-last-price">{price(stream.last.price)}</span>}
      </div>
      <button className="quiet-button" disabled={!data?.tradeCount} onClick={() => data && exportFlow(data)}><Download size={16} /> Kademeleri indir</button>
    </div>
    <div className="cvd-head">
      <div><h2>Kümülatif delta</h2><p>Alış hacmi ile satış hacmi arasındaki farkın birikimli toplamı.</p></div>
      <div className="cvd-controls">
        {mode === 'stock' ? (
          <div className="segmented" role="group" aria-label="Hisse delta aralığı">
            {stockIntervals.map(iv => <button key={iv} type="button" aria-pressed={stockInterval === iv}
              className={stockInterval === iv ? 'selected' : ''} onClick={() => { setSelected(undefined); setStockInterval(iv); }}>{intervalLabel[iv]}</button>)}
          </div>
        ) : (
          <div className="segmented" role="group" aria-label="Delta dönemi">
            {flowPeriods.map(option => <button key={option.minutes} type="button" aria-pressed={period.minutes === option.minutes}
              className={period.minutes === option.minutes ? 'selected' : ''} onClick={() => { setSelected(undefined); changePeriod(option.minutes); }}>{option.label}</button>)}
          </div>
        )}
        <strong className={tone(displayedDelta)}>{amount(displayedDelta)}</strong>
      </div>
    </div>
    {error && <div className="inline-error" role="alert">{error}</div>}
    {deltaBars?.some(item => item.cumulativeDelta != null)
      ? <DeltaChart key={`${mode}:${symbol}:${mode === 'stock' ? stockInterval : period.minutes}`} bars={deltaBars} pickBar={setSelected} />
      : symbol && <div className="empty">{series.loading || archive.loading || stockSeed.loading ? 'Dönemin verileri yükleniyor…' : 'Bu dönem için delta verisi bulunamadı.'}</div>}
    {cumulative && <div className="flow-coverage">
      <span>{timestamp(cumulative.bars[0]?.time)} – {timestamp(cumulative.bars.at(-1)?.time)}</span>
      <span>{cumulative.missing ? `${cumulative.missing} mumda hacim verisi yok` : `${cumulative.bars.length} mum · ${intervalLabel[period.interval]}/mum`}</span>
      {stream.last && <span className="market-pulse"><i /> Son işlem {millisecondTime(stream.last.time)}</span>}
    </div>}
    {!data && (seed.loading || stockSeed.loading) && <div className="empty"><span className="spinner" /> İşlem kayıtları okunuyor…</div>}
    {!symbol && <div className="empty"><ArrowDownUp size={25} /> Emir akışı için bir sembol seç.</div>}
    {data && <>
      <div className="flow-coverage" role="status">
        {mode === 'live' ? <><strong className={stream.state === 'live' ? 'market-pulse positive' : undefined}>
          {stream.state === 'live' ? <><i /> Canlı akış</> : 'Anlık görüntü · Akış bekleniyor'}
        </strong><span>Kademe kayıtları {timestamp(data.firstAt)} itibarıyla</span>
          <span>Son işlem {data.lastAt == null ? '—' : millisecondTime(data.lastAt * 1000)}</span></>
          : mode === 'stock' ? <><strong>{stockSeed.data?.sourceLabel ?? 'Türetilmiş akış (tick kuralı)'}</strong>
            <span>{timestamp(data.firstAt)} – {timestamp(data.lastAt)} · {amount(data.bars.length)} bar</span></>
          : <><strong>Arşiv kayıtları</strong><span>{timestamp(data.firstAt)} – {timestamp(data.lastAt)}</span></>}
      </div>
      {!data.tradeCount ? <div className="empty">Bu aralıkta işlem kaydı bulunamadı.</div> : <div className="flow-lower-grid">
        <aside className="flow-summary-sidebar" aria-label="Delta özeti">
          <div><span>Kayıt / Mum</span><strong>{amount(data.tradeCount)}</strong></div>
          <div><span>Agresif alış</span><strong className="positive">{amount(totals.buy)}</strong></div>
          <div><span>Agresif satış</span><strong className="negative">{amount(totals.sell)}</strong></div>
          <div><span>Net delta</span><strong className={tone(totals.buy - totals.sell)}>{amount(totals.buy - totals.sell)}</strong></div>
          {totals.unknown > 0 && <div><span>Yönü belirsiz</span><strong>{amount(totals.unknown)}</strong><small>{data.unknownSideCount} kayıt</small></div>}
        </aside>
        <div className="flow-detail-main">
          <div className="flow-result-head footprint-tools">
            <div className="segmented" aria-label="Emir akışı analizi">
              <button className={view === 'footprint' ? 'selected' : ''} onClick={() => setView('footprint')}><Grid3X3 size={16} /> Footprint</button>
              <button className={view === 'profile' ? 'selected' : ''} onClick={() => setView('profile')}><BarChartHorizontal size={16} /> Hacim profili</button>
              <button className={view === 'tpo' ? 'selected' : ''} onClick={() => setView('tpo')}><Activity size={16} /> TPO</button>
            </div>
            {bar && <span className="muted">{timestamp(bar.time)} · {bar.trades} kayıt · Δ {amount(bar.delta)}</span>}
          </div>
          {view === 'footprint' ? <>
            <p className="strategy-note">Hücreler {data.bars.length > 24 ? 'son 24 bardaki' : ''} satış ve alış miktarlarını gösterir. Başlığa veya delta grafiğine tıklayarak barı seç.</p>
            <div className="table-scroll footprint-table"><table>
              <thead><tr><th>Fiyat kademesi</th>{bars.map(item => <th key={item.time} className={item.time === bar?.time ? 'selected-cell' : ''}>
                <button onClick={() => setSelected(item.time)} title={timestamp(item.time)}>{timeOfDay(item.time)}</button></th>)}</tr></thead>
              <tbody>{data.levels.map((level, index) => <tr key={index}>
                <th>{levelLabel(level)}</th>{bars.map((item, offset) => {
                  const cell = tapeMap[offset].get(index);
                  const delta = cell ? cell.buy - cell.sell : 0;
                  const alpha = Math.min(.58, Math.abs(delta) / maxDelta * .58);
                  const color = delta >= 0 ? `rgba(51, 178, 142, ${alpha})` : `rgba(242, 105, 131, ${alpha})`;
                  return <td className={item.time === bar?.time ? 'selected-cell' : ''} key={item.time} style={{ backgroundColor: cell ? color : undefined }}
                    title={cell ? `${cell.trades} kayıt, yönü belirsiz miktar ${amount(cell.unknown)}` : undefined}>
                    {cell ? <><span className="negative">{amount(cell.sell)}</span><span className="foot-separator"> / </span><span className="positive">{amount(cell.buy)}</span>{cell.unknown > 0 && <small> ?{amount(cell.unknown)}</small>}</> : '·'}
                  </td>;
                })}
              </tr>).reverse()}</tbody>
            </table></div>
          </> : <div className="flow-profile">
            <p className="strategy-note">{view === 'tpo' ? 'Her fiyat kademesinde işlem görülen farklı zaman dilimi sayısı.' : 'Seçilen aralıktaki tüm barların fiyat kademelerine göre hacmi.'}</p>
            <div className="profile-head"><span>Fiyat kademesi</span><span>{view === 'tpo' ? 'İşlem görülen barlar' : 'Alış, satış ve belirsiz yön'}</span><span>Toplam</span></div>
            {[...summary].reverse().map(row => <div className="profile-level" key={row.index}>
              <span>{levelLabel(data.levels[row.index])}</span>
              <div className="profile-track" aria-label={view === 'tpo' ? `${row.timeSlots} zaman dilimi` : `Alış ${amount(row.buy)}, satış ${amount(row.sell)}, belirsiz ${amount(row.unknown)}`}>
                {view === 'tpo' ? <i className="tpo-track" style={{ width: `${row.timeSlots / maxValue * 100}%` }} /> : <>
                  <i style={{ width: `${row.buy / maxValue * 100}%` }} /><i style={{ width: `${row.sell / maxValue * 100}%` }} /><i style={{ width: `${row.unknown / maxValue * 100}%` }} />
                </>}
              </div><span>{view === 'tpo' ? row.timeSlots : amount(row.buy + row.sell + row.unknown)}</span>
            </div>)}
          </div>}
        </div>
      </div>}
    </>}
  </section>;
}
