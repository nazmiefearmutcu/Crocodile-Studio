import { StrictMode, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { ModalDialog } from './ModalDialog';
import {
  Activity, ArrowDownRight, ArrowDownUp, ArrowUpRight, Bell, ChartNoAxesCombined, Database, FolderOpen, Grid2X2,
  LayoutGrid, Radio, Search, Settings2, Star, X,
} from 'lucide-react';
import { categories, type Category } from './categories';
import {
  cancelChartWarmup, percent, price, scheduleChartWarmup, shortSymbol, stockIntervals, timestamp, tone, useRequest, useStored, writeRequest,
  type AlertRule, type AlertState, type Drawing, type Health, type Interval, type Mode, type Overview, type SymbolInfo,
} from './data';
import { WorkspacePane, isLegacyDrawingKey, LiveClock, type Slot } from './Workspace';
import { defaultFlowOptions } from './flow-options';
import type { SourcePreference } from './Settings';
import type { AlertIntent } from './QuickAlert';
import { ErrorBoundary } from './ErrorBoundary';
import './studio.css';

const Market = lazy(() => import('./Market').then(module => ({ default: module.Market })));
const Assets = lazy(() => import('./Assets').then(module => ({ default: module.Assets })));
const Archive = lazy(() => import('./Archive').then(module => ({ default: module.Archive })));
const Settings = lazy(() => import('./Settings').then(module => ({ default: module.Settings })));
const QuickAlert = lazy(() => import('./QuickAlert').then(module => ({ default: module.QuickAlert })));
const FlowLab = lazy(() => import('./FlowLab').then(module => ({ default: module.FlowLab })));
const TechnicalAlerts = lazy(() => import('./TechnicalAlerts').then(module => ({ default: module.TechnicalAlerts })));
const Strategy = lazy(() => import('./Strategy').then(module => ({ default: module.Strategy })));

type Page = 'chart' | 'market' | 'flow' | 'alerts' | 'strategy';
type Preset = { name: string; mode: Mode; layout: number; slots: Slot[] };
const tabs = [
  { id: 'chart', label: 'Grafik', icon: ChartNoAxesCombined },
  { id: 'market', label: 'Piyasa', icon: LayoutGrid },
  { id: 'flow', label: 'Emir akışı', icon: ArrowDownUp },
  { id: 'alerts', label: 'Alarmlar', icon: Bell },
  { id: 'strategy', label: 'Strateji testi', icon: Activity },
] as const;
const baseSymbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'AVAXUSDT',
  'LINKUSDT', 'SUIUSDT', 'TRXUSDT', 'BCHUSDT', 'LTCUSDT', 'UNIUSDT', 'DOTUSDT', 'ATOMUSDT'].map(value => `binance:${value}`);
const homeSlots = baseSymbols.map(symbol => ({ symbol, interval: '1h' as const }));
const stocks = ['THYAO@XIST', 'ASELS@XIST', 'AKBNK@XIST', 'AAPL', 'MSFT', 'NVDA', 'TSLA', 'SPY'];
const stockHome = stocks.map(symbol => ({ symbol, interval: '1d' as const }));

function preferredInterval(mode: Mode, symbol: string, preferred?: Interval): Interval {
  if (mode === 'stock' && (symbol.startsWith('yahoo_chart:') || !preferred || !stockIntervals.includes(preferred))) return '1d';
  return preferred ?? (mode === 'lake' ? '1d' : '1h');
}

function SymbolDialog({ preference, watch, onSelect, onPin, close }: {
  preference: SourcePreference; watch: string[]; onSelect: (symbol: string, mode: Mode) => void; onPin: (symbol: string, mode: Mode) => void; close: () => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setFilter(query.trim()), 120);
    return () => window.clearTimeout(timer);
  }, [query]);
  const lookup = (mode: Mode) => preference === 'auto' || preference === mode
    ? `/api/symbols?mode=${mode}&q=${encodeURIComponent(filter)}` : null;
  const spot = useRequest<{ symbols: SymbolInfo[] }>(lookup('live'), 0, true);
  const equity = useRequest<{ symbols: SymbolInfo[] }>(lookup('stock'), 0, true);
  const saved = useRequest<{ symbols: SymbolInfo[] }>(lookup('lake'), 0, true);
  const sources = [[spot, 'live'], [equity, 'stock'], [saved, 'lake']] as const;
  const combined = new Map<string, SymbolInfo & { mode: Mode }>();
  for (const [request, mode] of sources) for (const info of request.data?.symbols.slice(0, filter ? 30 : 14) ?? []) {
    if (!combined.has(info.id)) combined.set(info.id, { ...info, mode });
  }
  const search = query.trim().toUpperCase();
  const filtering = query.trim() !== filter;
  const matchesQuery = (item: SymbolInfo) => !search || [item.label, item.id, shortSymbol(item.id), item.name ?? '', item.exchange]
    .some(value => value.toUpperCase().includes(search));
  const rank = (item: SymbolInfo & { mode: Mode }) => {
    if (!search) return 0;
    const label = item.label.toUpperCase();
    const short = shortSymbol(item.id, item.label).toUpperCase();
    const base = short.split('/')[0];
    const name = (item.name ?? '').toUpperCase();
    const id = item.id.toUpperCase();
    if (label === search || short === search || id === search || base === search) return 0;
    if (name === search) return 1;
    if (label.startsWith(search) || short.startsWith(search) || base.startsWith(search)) return 2;
    if (name.startsWith(search)) return 3;
    return 4;
  };
  const modePriority = (m: Mode) => m === 'stock' ? 0 : m === 'live' ? 1 : 2;
  const results = [...combined.values()].filter(matchesQuery);
  if (search) {
    results.sort((a, b) => rank(a) - rank(b) || a.label.length - b.label.length || modePriority(a.mode) - modePriority(b.mode));
  }
  const loading = sources.some(([request]) => request.loading);
  const failed = sources.find(([request]) => request.error);
  return <ModalDialog className="dialog" ariaLabel="Sembol seç" onClose={close}>
    <div className="dialog-title"><h2>Sembol seç</h2>
      <button type="button" className="tool" aria-label="Kapat" onClick={close}><X size={20} /></button></div>
    <label className="search-field dialog-search"><Search size={18} />
      <input autoFocus spellCheck={false} autoComplete="off" placeholder="Sembol ara" aria-label="Sembol sorgusu" value={query} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          const first = results[0];
          if (event.key === 'Enter' && !filtering && !loading && first) onSelect(first.id, first.mode);
        }} />
    </label>
    <div className="dialog-list">
      {failed?.[0].error && <div className="inline-error" role="alert">
        {failed[0].error}{' '}
        <button type="button" className="text-button" onClick={() => { for (const [request] of sources) if (request.error) request.retry(); }}>Tekrar dene</button>
      </div>}
      {loading && !results.length && <div className="empty">Semboller aranıyor…</div>}
      {!loading && !filtering && !failed?.[0].error && !results.length && <div className="empty">Eşleşen sembol bulunamadı.</div>}
      {results.map(symbol => <div className="dialog-row" key={symbol.id}>
        <button onClick={() => onSelect(symbol.id, symbol.mode)} title={symbol.name}>
          <span className="dialog-symbol-main"><strong>{shortSymbol(symbol.id, symbol.label)}</strong>{symbol.name && <small>{symbol.name}</small>}</span>
          <span>{symbol.exchange} {symbol.currency}</span>
        </button>
        <button className={watch.includes(symbol.id) ? 'tool starred' : 'tool'} onClick={() => onPin(symbol.id, symbol.mode)} aria-pressed={watch.includes(symbol.id)}
          aria-label={`${shortSymbol(symbol.id)} favori`}><Star size={16} /></button>
      </div>)}
    </div>
  </ModalDialog>;
}

function App() {
  const [page, setPage] = useState<Page>(() => {
    const view = new URLSearchParams(location.search).get('view');
    return tabs.find(tab => tab.id === view)?.id ?? 'chart';
  });
  const [mode, setMode] = useStored<Mode>('mode', 'live');
  const [preference, setPreference] = useStored<SourcePreference>('source-preference', 'auto');
  const [flowSettings, setFlowSettings] = useStored('flow-settings', defaultFlowOptions);
  const [layout, setLayout] = useStored('layout', 1);
  const [liveSlots, setLiveSlots] = useStored<Slot[]>('live-slots', homeSlots);
  const [lakeSlots, setLakeSlots] = useStored<Slot[]>('lake-slots', []);
  const [stockSlots, setStockSlots] = useStored<Slot[]>('stock-slots', stockHome);
  const [liveWatch, setLiveWatch] = useStored<string[]>('watch-live', baseSymbols.slice(0, 8));
  const [lakeWatch, setLakeWatch] = useStored<string[]>('watch-lake', []);
  const [stockWatch, setStockWatch] = useStored<string[]>('watch-stock', stocks);
  const [presets, setPresets] = useStored<Preset[]>('presets', []);
  const [drawingMap, setDrawingMap] = useStored<Record<string, Drawing[]>>('drawings', {});
  const [legacyRules, setLegacyRules] = useStored<AlertRule[]>('rules', []);
  const [active, setActive] = useState(0);
  const [dragged, setDragged] = useState<string>();
  const [dropIndex, setDropIndex] = useState<number>();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [quickAlert, setQuickAlert] = useState<AlertIntent>();
  const [category, setCategory] = useState<Category>('crypto');
  const [presetName, setPresetName] = useState('');
  const [notice, setNotice] = useState('');
  const latestEvent = useRef<number | undefined>(undefined);
  const migrating = useRef(false);
  const openBistArchive = useCallback(() => { setCategory('archive'); setPage('market'); }, []);
  const updatePaneDrawings = useCallback((key: string, drawings: Drawing[]) => {
    setDrawingMap(values => {
      const next: Record<string, Drawing[]> = {};
      for (const [entryKey, list] of Object.entries(values)) {
        if (!isLegacyDrawingKey(entryKey, key)) next[entryKey] = list;
      }
      next[key] = drawings;
      return next;
    });
  }, [setDrawingMap]);
  const health = useRequest<Health>('/api/health', 45000);
  const market = useRequest<Overview>(mode === 'live' || page === 'market' || page === 'alerts' ? '/api/overview' : null, 26000);
  const alerts = useRequest<AlertState>('/api/alerts', 5000);
  const localSymbols = useRequest<{ symbols: SymbolInfo[] }>(mode === 'lake' && !lakeSlots.length ? '/api/symbols?mode=lake' : null);
  const quotes = useMemo(() => new Map(market.data?.rows.map(row => [row.id, row])), [market.data]);
  const watch = mode === 'live' ? liveWatch : mode === 'stock' ? stockWatch : lakeWatch;
  const slots = mode === 'live' ? liveSlots : mode === 'stock' ? stockSlots : lakeSlots;
  const slotSetters = { live: setLiveSlots, stock: setStockSlots, lake: setLakeSlots };
  const setSlots = slotSetters[mode];
  const current = slots[active] ?? slots[0];

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        if (document.querySelector('dialog[open]') && !dialogOpen) return;
        event.preventDefault();
        setDialogOpen(value => !value);
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [dialogOpen]);
  useEffect(() => {
    const selector = 'details.chart-menu[open], details.preset-menu[open], details.strategy-download[open]';
    function outside(event: PointerEvent) {
      const target = event.target as Node | null;
      for (const detail of document.querySelectorAll<HTMLDetailsElement>(selector)) {
        if (!target || !detail.contains(target)) detail.open = false;
      }
    }
    function insideAction(event: MouseEvent) {
      const target = event.target as HTMLElement | null;
      const btn = target?.closest('button, a');
      const detail = target?.closest<HTMLDetailsElement>(selector);
      if (btn && detail && !btn.closest('summary')) {
        detail.open = false;
      }
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if ((event.target as HTMLElement | null)?.closest('dialog[open]')) return;
      for (const detail of document.querySelectorAll<HTMLDetailsElement>(selector)) detail.open = false;
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('click', insideAction);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('click', insideAction);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  useEffect(() => {
    const url = new URL(location.href);
    if ((url.searchParams.get('view') ?? 'chart') !== page) {
      if (page === 'chart') url.searchParams.delete('view');
      else url.searchParams.set('view', page);
      history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, [page]);
  useEffect(() => {
    function onPop() {
      const view = new URLSearchParams(location.search).get('view');
      setPage(tabs.find(tab => tab.id === view)?.id ?? 'chart');
    }
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!alerts.data) return;
    const after = alerts.data.events[0];
    if (latestEvent.current !== undefined && after && after.id > latestEvent.current) {
      const count = alerts.data.events.filter(event => event.id > latestEvent.current!).length;
      setNotice(count === 1 ? `${after.name} tetiklendi · ${shortSymbol(after.symbol)}` : `${count} teknik alarm tetiklendi.`);
    }
    latestEvent.current = after?.id ?? 0;
  }, [alerts.data]);
  useEffect(() => {
    if (!legacyRules.length || migrating.current) return;
    migrating.current = true;
    void writeRequest('/api/alerts/import', 'POST', { rules: legacyRules }).then(() => {
      migrating.current = false;
      setLegacyRules([]);
      alerts.retry();
    }, () => {
      migrating.current = false;
      setNotice('Eski tarayıcı alarmları taşınamadı. Kayıtlar tarayıcıda duruyor.');
    });
  }, [legacyRules, setLegacyRules]);
  useEffect(() => {
    const first = localSymbols.data?.symbols[0]?.id;
    if (first && !lakeSlots.length) setLakeSlots([{ symbol: first, interval: '1d' }]);
  }, [localSymbols.data, lakeSlots.length, setLakeSlots]);

  function pin(symbol: string, targetMode = mode) {
    const setter = targetMode === 'live' ? setLiveWatch : targetMode === 'stock' ? setStockWatch : setLakeWatch;
    setter(values => values.includes(symbol) ? values.filter(value => value !== symbol) : [...values, symbol]);
  }
  function openSymbol(symbol: string, targetMode = mode, leaveView = false, requestedInterval?: Interval) {
    const setter = slotSetters[targetMode];
    const index = targetMode === mode ? active : 0;
    if (targetMode !== mode) { setMode(targetMode); setActive(0); }
    setter(values => {
      const next = [...values];
      const safeIndex = Math.min(index, values.length);
      const preferred = requestedInterval ?? values[safeIndex]?.interval;
      next[safeIndex] = { symbol, interval: preferredInterval(targetMode, symbol, preferred) };
      return next;
    });
    if (leaveView || (page !== 'flow' && page !== 'strategy')) setPage('chart');
    setDialogOpen(false);
  }
  function padSlots(values: Slot[], count: number, fallback: Slot): Slot[] {
    if (values.length >= count) return values;
    const base = values[0] ?? fallback;
    return [...values, ...Array.from({ length: count - values.length }, () => ({ ...base }))];
  }
  function changeMode(next: Mode) {
    setMode(next);
    setActive(0);
    const target = next === 'live' ? liveSlots : next === 'stock' ? stockSlots : lakeSlots;
    const fallback = next === 'live' ? homeSlots[0] : stockHome[0];
    if (target.length && target.length < layout) {
      slotSetters[next](values => padSlots(values, layout, fallback));
    }
  }
  function changeInterval(index: number, interval: Interval) {
    setSlots(values => values.map((slot, offset) => offset === index ? { ...slot, interval } : slot));
  }
  function changeLayout(next: number) {
    if (slots.length && slots.length < next) {
      setSlots(values => padSlots(values, next, values[0]));
    }
    setActive(index => Math.min(index, next - 1));
    setLayout(next);
  }
  function placeSymbol(symbol: string, index: number) {
    const nextLayout = layout === 1 ? 2 : layout;
    setSlots(values => {
      const next = padSlots([...values], Math.max(nextLayout, index + 1), current ?? values[0] ?? homeSlots[0]);
      const interval = (layout === 1 ? next[0] : next[index])?.interval ?? current?.interval ?? '1d';
      next[index] = { symbol, interval: mode === 'stock' && symbol.startsWith('yahoo_chart:') ? '1d' : interval };
      return next;
    });
    if (layout === 1) setLayout(2);
    setActive(index);
  }
  function clearDrag() {
    setDragged(undefined);
    setDropIndex(undefined);
  }
  function chartDropIndex(event: DragEvent<HTMLDivElement>) {
    if (layout === 1) return 1;
    const pane = (event.target as Element).closest('[data-chart-index]');
    return pane ? Number(pane.getAttribute('data-chart-index')) : active;
  }
  function savePreset() {
    const name = presetName.trim();
    if (!name || !current) return;
    setPresets(values => [...values.filter(preset => preset.name !== name), { name, mode, layout, slots }]);
    setPresetName('');
    setNotice(`“${name}” düzeni kaydedildi.`);
  }
  function restorePreset(preset: Preset) {
    const padded = padSlots(preset.slots, preset.layout, preset.slots[0] ?? homeSlots[0]);
    setMode(preset.mode);
    setLayout(preset.layout);
    slotSetters[preset.mode](padded);
    setActive(0);
    setPage('chart');
    setNotice(`“${preset.name}” düzeni açıldı.`);
  }

  return <div className="app-shell">
    <header className="masthead">
      <button className="brand" onClick={() => setPage('chart')} aria-label="Crocodile Studio grafik çalışma alanı">
        <img src="/favicon.svg" alt="" width="36" height="36" /><span>Crocodile <b>Studio</b></span>
      </button>
      <nav aria-label="Çalışma alanları" className="tabs">
        {tabs.map(({ id, label, icon: Icon }) => <button key={id} className={page === id ? 'current' : ''} onClick={() => setPage(id)}
          aria-current={page === id ? 'page' : undefined}><Icon size={17} /> {label}</button>)}
      </nav>
      <div className="head-actions">
        <div className="head-status"><i className={health.data ? 'status-dot online' : 'status-dot'} />
          <span>{health.error ? 'Bağlantı yok' : mode === 'lake' ? 'Yerel arşiv' : mode === 'stock' ? 'Hisse piyasası' : 'Piyasa verisi'}</span></div>
        <button className="tool" aria-label="Ayarlar" title="Ayarlar" onClick={() => setSettingsOpen(true)}><Settings2 size={19} /></button>
      </div>
    </header>
    <div className={page === 'chart' ? 'terminal chart-terminal' : 'terminal'}>
      <aside className="rail" aria-label="Sembol seçimi ve izleme listesi">
        <button className="rail-search" onClick={() => setDialogOpen(true)}><Search size={16} /><span>Sembol ara</span><kbd>Ctrl K</kbd></button>
        <div className="watch-heading"><div><Star size={16} /> <h2>İzleme listesi</h2></div><span>{watch.length}</span></div>
        {mode === 'live' && <div className="watch-columns"><span>Parite</span><span>Fiyat / 24 sa</span></div>}
        <div className="watchlist">
          {watch.length === 0 && <p className="empty-watch">Aramadan yıldızlayarak sembol ekle.</p>}
          {watch.map(symbol => {
            const quote = quotes.get(symbol);
            const name = shortSymbol(symbol);
            return <button key={symbol} className={current?.symbol === symbol ? 'watch-row current' : 'watch-row'} onClick={() => openSymbol(symbol)}
              onPointerEnter={() => { if (page === 'chart' && current && symbol !== current.symbol) scheduleChartWarmup(mode, symbol, preferredInterval(mode, symbol, current.interval)); }}
              onPointerLeave={cancelChartWarmup}
              draggable={page === 'chart' && !!current} title={page === 'chart' ? 'Grafiğe sürükle veya Shift + Enter ile yan grafikte aç' : undefined}
              onDragStart={event => {
                event.dataTransfer.setData('application/x-crocodile-symbol', symbol);
                event.dataTransfer.effectAllowed = 'copy';
                setDragged(symbol);
              }}
              onDragEnd={clearDrag}
              onKeyDown={event => {
                if (event.key === 'Enter' && event.shiftKey && page === 'chart' && current) {
                  event.preventDefault();
                  placeSymbol(symbol, layout === 1 ? 1 : active);
                }
              }}>
              <span className="watch-asset"><b>{name.split('/')[0]}</b><small>{name.includes('/') ? name.split('/')[1] : mode === 'stock' ? symbol.includes('@XIST') ? 'BIST' : 'Hisse' : 'Arşiv'}</small></span>
              {mode === 'live' && <span className="watch-quote"><b>{price(quote?.price)}</b><small className={tone(quote?.change)}>
                {quote && quote.change !== 0 && (quote.change > 0 ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />)}{percent(quote?.change)}</small></span>}
            </button>;
          })}
        </div>
        <div className="rail-foot"><span className="rail-foot-label"><Database size={14} /> Crocodile {health.data?.version ?? ''}</span>
          {mode === 'lake' ? <span>Yerel kayıtlar</span>
            : mode === 'stock' ? <LiveClock label="Saat" />
            : <span>Güncelleme {timestamp(market.data?.observedAt, true)}</span>}</div>
      </aside>
      <main className={page === 'chart' ? 'main chart-main' : 'main'}>
        {notice && <div className="notice" role="status">{notice}<button className="tool" aria-label="Bildirimi kapat" onClick={() => setNotice('')}><X size={17} /></button></div>}
        {page === 'chart' && <>
          <div className="workspace-heading">
            <div>{layout === 1 && current ? <h2>Grafik çalışma alanı</h2> : <h1>Grafik çalışma alanı</h1>}<span>{layout === 1 ? 'Tek grafik' : `${layout} grafik`}</span></div>
            <div className="workspace-actions">
              <details className="preset-menu"><summary className="quiet-button"><FolderOpen size={16} /> <span>Düzenler</span></summary>
                <div className="preset-options">
                  <form onSubmit={event => { event.preventDefault(); savePreset(); }}>
                    <input aria-label="Düzen adı" placeholder="Düzen adı" maxLength={50} value={presetName} onChange={event => setPresetName(event.target.value)} />
                    <button type="submit" className="quiet-button" disabled={!presetName.trim() || !current}>Kaydet</button>
                  </form>
                  {presets.map(preset => <div className="preset-row" key={preset.name}>
                    <button className="text-button" onClick={() => restorePreset(preset)}>{preset.name}</button>
                    <button className="tool" aria-label={`${preset.name} düzenini sil`} onClick={() => setPresets(values => values.filter(value => value.name !== preset.name))}><X size={15} /></button>
                  </div>)}
                </div>
              </details>
              <label className="toolbar-select layout-select"><Grid2X2 size={16} /><select aria-label="Grafik sayısı" value={layout} onChange={event => changeLayout(Number(event.target.value))}>
                {[1, 2, 4, 8, 16].map(count => <option key={count} value={count}>{count} grafik</option>)}
              </select></label>
            </div>
          </div>
          {current ? <div className={`pane-grid layout-${layout}${dragged ? ' drag-active' : ''}`}
            onDragOver={event => {
              if (!dragged || !event.dataTransfer.types.includes('application/x-crocodile-symbol')) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = 'copy';
              setDropIndex(chartDropIndex(event));
            }}
            onDragLeave={event => {
              if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropIndex(undefined);
            }}
            onDrop={event => {
              if (!dragged || event.dataTransfer.getData('application/x-crocodile-symbol') !== dragged) return;
              event.preventDefault();
              placeSymbol(dragged, chartDropIndex(event));
              clearDrag();
            }}>
            {slots.slice(0, layout).map((slot, index) => <ErrorBoundary key={`${mode}:${index}:${slot.symbol}`} label={shortSymbol(slot.symbol)} compact>
              <WorkspacePane
                index={index} dropTarget={layout > 1 && dropIndex === index} slot={slot} mode={mode}
                equityLive={health.data?.equityLive} stockStream={health.data?.stockStream}
                active={active === index} layout={layout} market={mode === 'live' ? quotes.get(slot.symbol) : undefined}
                watch={watch} setInterval={interval => changeInterval(index, interval)} activate={() => setActive(index)}
                pin={() => pin(slot.symbol)} alert={intent => { setActive(index); setQuickAlert(intent); }}
                openBistArchive={openBistArchive}
                alertPrices={alerts.data?.rules.filter(rule => rule.enabled && rule.mode === mode && rule.symbol === slot.symbol &&
                  rule.conditions.length === 1 && rule.conditions[0].field === 'close' && typeof rule.conditions[0].target === 'number')
                  .map(rule => rule.conditions[0].target as number)}
                drawingMap={drawingMap} setDrawings={updatePaneDrawings} />
            </ErrorBoundary>)}
            {dragged && layout === 1 && <div className={`new-pane-target${dropIndex === 1 ? ' over' : ''}`}>
              <Grid2X2 size={23} /> <span>{shortSymbol(dragged)} için ikinci grafik</span>
            </div>}
          </div> : <div className="empty no-lake"><Database size={27} /><strong>{localSymbols.loading ? 'Arşiv okunuyor…' : 'Arşivde OHLCV kaydı yok'}</strong>
            <span>{localSymbols.error ?? 'Crocodile arşivine bar topladıktan sonra kayıtlı semboller burada görünür.'}</span>
            <button className="quiet-button" onClick={() => setDialogOpen(true)}><Radio size={16} /> Sembol seç</button></div>}
        </>}
        {page === 'market' && <>
          <div className="market-categories" aria-label="Varlık sınıfları">{categories.map(([value, label]) =>
            <button className={category === value ? 'quiet-button selected' : 'quiet-button'} key={value}
              onClick={() => setCategory(value)} aria-pressed={category === value}>{label}</button>)}</div>
          <Suspense fallback={<div role="status" className="empty"><span className="spinner" /> Açılıyor…</div>}>
            {category === 'crypto' ? <Market overview={market.data} error={market.error} retry={market.retry} onOpen={symbol => openSymbol(symbol, 'live', true)} onPin={symbol => pin(symbol, 'live')} watch={liveWatch} />
              : category === 'archive' ? <Archive bistSymbol={mode === 'stock' && current?.symbol.endsWith('@XIST') ? current.symbol : undefined}
                onOpenBist={symbol => openSymbol(symbol, 'stock', true, '1d')} />
                : <Assets key={category} category={category} onOpen={symbol => openSymbol(symbol, 'stock', true)} />}
          </Suspense>
        </>}
        <Suspense fallback={<div role="status" className="empty"><span className="spinner" /> Açılıyor…</div>}>
        {page === 'flow' && <FlowLab key={`${mode}:${current?.symbol}`} mode={mode} symbol={current?.symbol ?? ''} settings={flowSettings}
          changePeriod={periodMinutes => setFlowSettings(value => ({ ...value, periodMinutes }))} chooseSymbol={() => setDialogOpen(true)} />}
        {page === 'alerts' && <TechnicalAlerts key={`${mode}:${current?.symbol}:${current?.interval}`} state={alerts.data} error={alerts.error} overview={market.data}
          selection={{ mode, symbol: current?.symbol ?? (mode === 'live' ? baseSymbols[0] : ''), interval: current?.interval ?? '1h' }}
          quick={current ? () => {
            const last = quotes.get(current.symbol)?.price;
            setQuickAlert({ ...current, mode, price: last, marketPrice: last, currency: quotes.get(current.symbol)?.currency });
          } : undefined}
          refresh={alerts.retry} />}
        {page === 'strategy' && (current ? <Strategy key={`${mode}:${current.symbol}`} mode={mode} {...current} /> : <div className="empty no-lake">Strateji testi için bir sembol seç.</div>)}
        </Suspense>
        <footer className="terminal-footer">
          <span>Yerel çalışma alanı</span><a href="https://www.tradingview.com/" rel="noreferrer" target="_blank">TradingView Lightweight Charts™ · © 2025 TradingView, Inc.</a>
        </footer>
      </main>
    </div>
    {dialogOpen && <SymbolDialog preference={preference} watch={[...liveWatch, ...stockWatch, ...lakeWatch]} onSelect={openSymbol} onPin={pin} close={() => setDialogOpen(false)} />}
    {settingsOpen && <Suspense fallback={null}><Settings equityLive={health.data?.equityLive} preference={preference} setPreference={next => { setPreference(next); if (next !== 'auto') changeMode(next); }}
      flow={flowSettings} setFlow={setFlowSettings} close={() => setSettingsOpen(false)} /></Suspense>}
    {quickAlert && <Suspense fallback={null}><QuickAlert target={quickAlert} close={() => setQuickAlert(undefined)}
      saved={() => { setQuickAlert(undefined); alerts.retry(); setNotice('Fiyat alarmı kuruldu.'); }} /></Suspense>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><ErrorBoundary><App /></ErrorBoundary></StrictMode>);
