import { useEffect, useMemo, useRef, useState } from 'react';
import { chartSnapshot, rememberChart, restoreChart, sharedChartRequest } from './chart-cache';
import { sameFeed, type FeedIdentity } from './feed-identity';
import { SHARED_STORAGE_KEYS, validateStored } from './storage-validators';

export type Mode = 'live' | 'stock' | 'lake';
export const intervals = ['1s', '1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'] as const;
export type Interval = typeof intervals[number];
export const stockIntervals: Interval[] = ['1m', '5m', '15m', '30m', '1h', '1d', '1w'];
const PAGE_STEP = 840;

export function wantsFullHistory(mode: Mode, interval: Interval): boolean {
  if (mode === 'stock' || mode === 'lake') return true;
  return interval === '1d' || interval === '1w';
}
export function inferSymbolMode(symbol: string): Mode {
  return symbol.startsWith('binance:') ? 'live' : 'stock';
}
export const seconds: Record<Interval, number> = {
  '1s': 1, '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '1h': 3600, '4h': 14400, '1d': 86400, '1w': 604800,
};
export const intervalLabel: Record<Interval, string> = {
  '1s': '1 sn', '1m': '1 dk', '5m': '5 dk', '15m': '15 dk', '30m': '30 dk', '1h': '1 sa', '4h': '4 sa', '1d': '1 gün', '1w': '1 hf',
};
export type SymbolInfo = {
  id: string; label: string; exchange: string; kind: string; currency: string | null; name?: string;
  volume?: number | null; price?: number | null; change?: number | null;
};
export type MarketRow = SymbolInfo & {
  price: number; change: number; high: number; low: number; volume: number; quoteVolume: number;
  feed?: FeedIdentity;
};
export type StudyField = 'ema20' | 'sma50' | 'rsi14' | 'macd' | 'signal' | 'histogram' | 'upper' | 'middle' | 'lower';
export type StockSession = 'pre' | 'regular' | 'post' | 'overnight';
export type SessionPhase = StockSession | 'break';
export type SessionWindow = { session: SessionPhase; start: number; end: number };
export type SessionSchedule = {
  timeZone: string;
  venue?: string | null;
  hasExtended: boolean;
  windows: SessionWindow[];
};
export type Bar = {
  time: number; open: number; high: number; low: number; close: number; volume: number | null;
  buyVolume?: number | null; sellVolume?: number | null; trades?: number | null;
  closed?: boolean; sampledAt?: number | null; session?: StockSession; feed?: FeedIdentity;
} & Partial<Record<StudyField, number | null>>;
export type StockOpenBar = Bar & { closed: false; startTime?: number; endTime: number; sampledAt: number; feed?: FeedIdentity; sourceTimeNs?: string };
export type BarPage = {
  symbol: string; source: string | null; label: string; currency: string | null; mode: Mode;
  interval: Interval; observedAt: number | null; bars: Bar[]; delaySeconds?: number | null; venue?: string; supportedIntervals?: Interval[];
  openBar?: StockOpenBar | null;
  futureSessions?: number[];
  complete?: boolean;
  historyLimitDays?: number | null;
  feed?: FeedIdentity | null;
  sessionSchedule?: SessionSchedule;
  sessionCoverage?: {
    extended: boolean;
    overnight: 'available' | 'unavailable' | 'not-configured';
    overnightDelaySeconds?: number | null;
    timeZone: string;
  };
};
export type Overview = { rows: MarketRow[]; observedAt: number };
export type Depth = {
  symbol: string;
  source: string;
  sourceLabel?: string;
  observedAt: number;
  bids: [number, number][];
  asks: [number, number][];
  last?: number | null;
  prevClose?: number | null;
  lastKnown?: number | null;
  volume?: number | null;
  currency?: string | null;
  tier?: string;
  delaySeconds?: number | null;
  closed?: boolean;
  note?: string;
};
export type Health = { engine: string; version: string; lake: boolean; equityLive?: 'iex' | 'sip' | null; stockStream?: 'yahoo' | null };
export type ChartType =
  | 'candles' | 'hollow' | 'volumeCandles' | 'bars' | 'hlcBars' | 'highLow'
  | 'line' | 'lineMarkers' | 'stepLine' | 'area' | 'hlcArea' | 'baseline'
  | 'columns' | 'heikin' | 'renko' | 'kagi' | 'lineBreak' | 'rangeBars';
export type DrawingTool = 'price' | 'trend' | 'fib' | 'ray' | 'extended' | 'priceRay' | 'vertical' | 'rect' | 'label' | 'measure' | 'risk' | 'channel'
  | 'arrow' | 'ellipse' | 'fibExtension' | 'fork' | 'fibTime' | 'crossLine' | 'doubleArrow' | 'triangle' | 'priceRange' | 'dateRange'
  | 'longPosition' | 'shortPosition' | 'fibChannel' | 'fibFan' | 'gannBox' | 'abcd' | 'xabcd' | 'cycleLines' | 'callout';
export type Point = { time: number; price: number };
export type Drawing = {
  tool: DrawingTool; a: Point; b?: Point; c?: Point; d?: Point; e?: Point;
  color?: string; width?: 1 | 2 | 3; dash?: boolean; text?: string;
};
export type AlertRule = {
  id: string; symbol: string; price: number; direction: 'up' | 'down'; firedAt?: number; triggeredPrice?: number;
};
export const alertFields = {
  close: 'Kapanış', rsi14: 'RSI 14', ema20: 'EMA 20', sma50: 'SMA 50',
  macd: 'MACD', signal: 'MACD sinyal', histogram: 'MACD histogram',
  upper: 'Üst Bollinger', lower: 'Alt Bollinger', volume: 'Hacim', delta: 'Hacim deltası',
} as const;
export const alertOperators = {
  'cross-up': 'yukarı keser', 'cross-down': 'aşağı keser', gt: 'büyük', ge: 'en az', lt: 'küçük', le: 'en çok',
} as const;
export type AlertField = keyof typeof alertFields;
export type AlertOperator = keyof typeof alertOperators;
export type TechnicalCondition = { field: AlertField; operator: AlertOperator; target: AlertField | number };
export type TechnicalRule = {
  id: string; name: string; mode: Mode; symbol: string; interval: Interval;
  repeat: boolean; match: 'all' | 'any'; conditions: TechnicalCondition[];
  enabled: boolean; createdAt: number; checkedAt?: number | null; lastBarAt?: number | null; error?: string | null;
};
export type AlertEvent = {
  id: number; ruleId: string; name: string; symbol: string; interval: Interval; mode: Mode;
  barTime: number; observedAt: number; source: string | null; close: number | null;
  conditions: { field: AlertField; operator: AlertOperator; target: number | null; value: number | null; matched: boolean | null }[];
};
export type AlertState = {
  rules: TechnicalRule[]; events: AlertEvent[]; monitor: { lastCycleAt: number | null; intervalSeconds: number };
};

export async function writeRequest<T>(url: string, method: 'POST' | 'PATCH' | 'DELETE', value?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    method,
    signal,
    headers: value === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: value === undefined ? undefined : JSON.stringify(value),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok || body === null) throw new Error(body?.error?.message ?? 'İşlem tamamlanamadı.');
  return body as T;
}

export function localDateInput(epoch: number, showSeconds = false) {
  const date = new Date(epoch * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, showSeconds ? 19 : 16);
}

export function parseLocalDateTime(input: string) {
  return Math.floor(new Date(input).getTime() / 1000);
}

const prices = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const small = new Intl.NumberFormat('tr-TR', { maximumSignificantDigits: 6 });
const precise = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 10 });
const quotePrice = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 8 });
const compact = new Intl.NumberFormat('tr-TR', { notation: 'compact', maximumFractionDigits: 2 });
const fullTime = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short' });
const clock = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function price(value?: number | null) {
  if (value == null || !Number.isFinite(value)) return '—';
  return (Math.abs(value) < 1 ? precise : prices).format(value);
}

export function ratio(value?: number | null) {
  return value == null || !Number.isFinite(value) ? '—' : prices.format(value);
}

export function livePrice(value?: number | null) {
  if (value == null || !Number.isFinite(value)) return '—';
  return (Math.abs(value) < 1 ? precise : quotePrice).format(value);
}

export function amount(value?: number | null) {
  return value == null || !Number.isFinite(value) ? '—' : (Math.abs(value) < 1 ? small : compact).format(value);
}

export function percent(value?: number | null) {
  if (value == null || !Number.isFinite(value)) return '—';
  return `${value > 0 ? '+' : ''}${prices.format(value)}%`;
}

export function timestamp(value?: number | null, short = false) {
  if (value == null || !Number.isFinite(value) || value === 0 || Math.abs(value) > 8.64e12) return '—';
  return (short ? clock : fullTime).format(value * 1000);
}

export function tone(value?: number | null) {
  return value == null || !value ? 'muted' : value > 0 ? 'positive' : 'negative';
}

export function shortSymbol(symbol: string, label?: string) {
  if (label && label.length <= 18 && !label.includes(':') && !label.includes('@')) return label;
  const short = symbol.slice(symbol.lastIndexOf(':') + 1).replace(/@[^@]+$/, '');
  return symbol.startsWith('binance:') ? short.replace(/USDT$/, '/USDT') : short.replace(/(=F|=X|\.(IS|L|T|DE))$/, '');
}

async function fetchJsonText<T>(url: string, signal?: AbortSignal): Promise<{ data: T; raw: string }> {
  const response = await fetch(url, { signal });
  const raw = await response.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = raw ? JSON.parse(raw) as Record<string, unknown> : null;
  } catch {
    body = null;
  }
  if (!response.ok) {
    const errObj = body?.error && typeof body.error === 'object' ? (body.error as Record<string, unknown>) : undefined;
    const details = errObj?.message ?? body?.message ?? body?.detail ?? body?.error;
    throw new Error(typeof details === 'string' ? details : 'Veri isteği tamamlanamadı.');
  }
  return { data: body as T, raw };
}

async function json<T>(url: string, signal?: AbortSignal): Promise<T> {
  return (await fetchJsonText<T>(url, signal)).data;
}

export function barsUrl(mode: Mode, symbol: string, interval: Interval, before?: number, limit = 650, includeOpen = false, extended = false, full = false) {
  const params = new URLSearchParams({ mode, symbol, interval, limit: String(limit) });
  if (before !== undefined) params.set('before', String(before));
  if (mode === 'stock' && includeOpen && before === undefined) params.set('includeOpen', '1');
  if (mode === 'stock' && extended) params.set('extended', '1');
  if (full && before === undefined) params.set('full', '1');
  return `/api/bars?${params}`;
}

export function useStored<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = localStorage.getItem(`crocodile.studio.v1.${key}`);
      if (!saved) return initial;
      return validateStored(key, JSON.parse(saved), initial);
    } catch {
      return initial;
    }
  });
  const valueRef = useRef(value);
  valueRef.current = value;

  useEffect(() => {
    let serialized: string;
    try {
      serialized = JSON.stringify(value);
      localStorage.setItem(`crocodile.studio.v1.${key}`, serialized);
    } catch {
      return;
    }
    if (SHARED_STORAGE_KEYS.has(key) && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('crocodile-storage', { detail: { key, serialized } }));
    }
  }, [key, value]);

  useEffect(() => {
    if (!SHARED_STORAGE_KEYS.has(key) || typeof window === 'undefined') return;
    function onSync(event: Event) {
      const detail = (event as CustomEvent<{ key: string; serialized: string }>).detail;
      if (!detail || detail.key !== key) return;
      try {
        if (JSON.stringify(valueRef.current) === detail.serialized) return;
        const parsed = validateStored(key, JSON.parse(detail.serialized), initial);
        setValue(parsed);
      } catch {
        // Ignore invalid sync payload
      }
    }
    window.addEventListener('crocodile-storage', onSync);
    return () => window.removeEventListener('crocodile-storage', onSync);
  }, [key]);

  return [value, setValue] as const;
}

export function useRequest<T>(url: string | null, refreshMs = 0, keepPrevious = false) {
  const [state, setState] = useState<{ url: string; data?: T; error?: string }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!url) {
      setState(undefined);
      return;
    }
    const controller = new AbortController();
    let timer: number | undefined;
    let running = false;
    let lastRaw: string | undefined;
    function schedule() {
      if (!refreshMs || controller.signal.aborted || document.hidden) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { void run(); }, refreshMs);
    }
    async function run() {
      if (running || controller.signal.aborted) return;
      running = true;
      try {
        const { data, raw } = await fetchJsonText<T>(url!, controller.signal);
        if (!controller.signal.aborted) {
          const same = lastRaw === raw;
          lastRaw = raw;
          setState(previous => (same && previous?.url === url && !previous.error ? previous : { url: url!, data }));
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          const message = error instanceof Error ? error.message : 'Bağlantı kesildi.';
          setState(previous => ({ url: url!, data: previous?.url === url || keepPrevious ? previous?.data : undefined, error: message }));
        }
      } finally {
        running = false;
        schedule();
      }
    }
    function onVisibility() {
      if (!document.hidden && refreshMs && !controller.signal.aborted) {
        window.clearTimeout(timer);
        void run();
      }
    }
    void run();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [url, refreshMs, keepPrevious, attempt]);
  const active = state?.url === url ? state : undefined;
  const data = active?.data ?? (url && keepPrevious ? state?.data : undefined);
  return { data, error: active?.error, loading: Boolean(url && !active), retry: () => setAttempt(i => i + 1) };
}

export function warmChart(mode: Mode, symbol: string, interval: Interval, extended = false) {
  if (mode === 'lake') return;
  const full = wantsFullHistory(mode, interval);
  const headLimit = mode === 'live' && !full ? PAGE_STEP : 650;
  const url = barsUrl(mode, symbol, interval, undefined, headLimit, true, extended, full);
  const snapshot = chartSnapshot(url);
  if (snapshot) return;
  void sharedChartRequest(url, () => json<BarPage>(url)).then(page => {
    if (chartSnapshot(url) || !page.bars.length) return;
    const now = Date.now();
    rememberChart(url, { page, updated: now, fullAt: now }, true);
  }).catch(() => undefined);
}

let chartWarmupTimer: number | undefined;
export function cancelChartWarmup() { window.clearTimeout(chartWarmupTimer); }
export function scheduleChartWarmup(mode: Mode, symbol: string, interval: Interval, extended = false) {
  cancelChartWarmup();
  chartWarmupTimer = window.setTimeout(() => warmChart(mode, symbol, interval, extended), 110);
}

function sameBar(previous: Bar, next: Bar) {
  const keys = Object.keys(next) as Array<keyof Bar>;
  return keys.length === Object.keys(previous).length && keys.every(key =>
    previous[key] === next[key] || (key === 'feed' && sameFeed(previous.feed, next.feed)));
}

function useChartHead(mode: Mode, symbol: string, interval: Interval, active: boolean, stockPeriod?: number, extended = false) {
  const full = wantsFullHistory(mode, interval);
  const headLimit = mode === 'live' && !full ? PAGE_STEP : 650;
  const url = barsUrl(mode, symbol, interval, undefined, headLimit, true, extended, full);
  const cached = chartSnapshot(url);
  const [state, setState] = useState<{ url: string; page?: BarPage; error?: string; saved?: boolean }>();
  const [attempt, setAttempt] = useState({ sequence: 0, reconcile: false });
  const appliedAttempt = useRef(0);
  const refresh = mode === 'live' ? 18000 : mode === 'stock' ? (active ? 12000 : 60000) : 0;
  useEffect(() => {
    const controller = new AbortController();
    let finished = false;
    let timer: number | undefined;
    const threshold = mode === 'live' ? 8000 : 10000;
    const forced = attempt.sequence !== appliedAttempt.current;
    const recovering = forced && attempt.reconcile && mode === 'live';
    appliedAttempt.current = attempt.sequence;

    if (!cached && !forced) void restoreChart(url).then(snapshot => {
      if (controller.signal.aborted || finished || !snapshot || chartSnapshot(url)) return;
      rememberChart(url, snapshot);
      setState({ url, page: snapshot.page, saved: true });
    });

    function scheduleNext() {
      if (!controller.signal.aborted && refresh && !document.hidden) {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => void request(false), refresh);
      }
    }

    async function request(initial: boolean) {
      const current = chartSnapshot(url);
      const age = current ? Date.now() - current.updated : Infinity;
      const knownPeriod = current?.page.openBar?.startTime ?? current?.page.openBar?.time;
      const needsOpenBar = stockPeriod !== undefined && knownPeriod !== stockPeriod;
      if (initial && !forced && !needsOpenBar && current?.page.bars.length && age < threshold) {
        setState({ url, page: current.page });
        scheduleNext();
        return;
      }
      try {
        const refreshUrl = (path: string) => {
          if (!initial || !recovering) return path;
          const u = new URL(path, location.href);
          u.searchParams.set('reconcile', '1');
          return `${u.pathname}${u.search}`;
        };
        const fullUrl = refreshUrl(url);
        const fullTtl = full ? 1_800_000 : 300_000;
        const incremental = Boolean(current?.page.bars.length && mode !== 'lake' && !(forced && initial && !recovering) &&
          age < 180000 && Date.now() - current.fullAt < fullTtl);
        const count = interval === '1s' ? 120 : 10;
        let page: BarPage;
        let fullAt = 0;
        if (current && incremental) {
          const tailUrl = refreshUrl(barsUrl(mode, symbol, interval, undefined, count, true, extended));
          const fresh = await sharedChartRequest(tailUrl, () => json<BarPage>(tailUrl, controller.signal));
          const first = fresh.bars[0]?.time;
          const last = current.page.bars.at(-1)!.time;
          if (first !== undefined && first <= last + seconds[interval] && fresh.bars.at(-1)!.time >= last &&
            sameFeed(fresh.feed, current.page.feed)) {
            const existing = current.page.bars;
            const boundary = existing.findIndex(bar => bar.time >= first);
            const prefix = boundary === -1 ? existing : existing.slice(0, boundary);
            const byTime = new Map(existing.slice(prefix.length).map(bar => [bar.time, bar]));
            const tail = fresh.bars.map(bar => {
              const match = byTime.get(bar.time);
              return match && sameBar(match, bar) ? match : bar;
            });
            const merged = [...prefix, ...tail];
            page = {
              ...fresh,
              complete: current.page.complete,
              historyLimitDays: fresh.historyLimitDays ?? current.page.historyLimitDays,
              futureSessions: fresh.futureSessions ?? current.page.futureSessions,
              bars: merged.length === existing.length && merged.every((bar, index) => bar === existing[index]) ? existing : merged,
            };
            fullAt = current.fullAt;
          } else {
            page = await sharedChartRequest(fullUrl, () => json<BarPage>(fullUrl, controller.signal));
          }
        } else {
          page = await sharedChartRequest(fullUrl, () => json<BarPage>(fullUrl, controller.signal));
        }
        if (controller.signal.aborted) return;
        finished = true;
        const updated = Date.now();
        rememberChart(url, { page, updated, fullAt: fullAt || updated }, !fullAt);
        setState({ url, page: chartSnapshot(url)?.page ?? page });
      } catch (failure) {
        if (!controller.signal.aborted) {
          const page = chartSnapshot(url)?.page;
          setState({ url, page, saved: !!page, error: failure instanceof Error ? failure.message : 'Bağlantı kesildi.' });
        }
      } finally {
        scheduleNext();
      }
    }
    function onVisibility() {
      if (!document.hidden && refresh && !controller.signal.aborted) {
        window.clearTimeout(timer);
        void request(false);
      }
    }
    void request(true);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [url, refresh, attempt, stockPeriod]);
  const current = state?.url === url ? state : undefined;
  const data = current?.page ?? cached?.page;
  return { data, error: current?.error, loading: !data && !current, saved: current ? !!current.saved : !!cached,
    retry: () => setAttempt(value => ({ sequence: value.sequence + 1, reconcile: false })),
    reconcile: () => setAttempt(value => ({ sequence: value.sequence + 1, reconcile: true })) };
}

export function useChartData(mode: Mode, symbol: string, interval: Interval, active = true, stockPeriod?: number, extended = false) {
  const full = wantsFullHistory(mode, interval);
  const headLimit = mode === 'live' && !full ? PAGE_STEP : 650;
  const url = barsUrl(mode, symbol, interval, undefined, headLimit, true, extended, full);
  const request = useChartHead(mode, symbol, interval, active, stockPeriod, extended);
  const [older, setOlder] = useState<{ url: string; source: string | null; feed?: FeedIdentity | null; bars: Bar[]; done?: boolean; error?: string }>();
  const [paging, setPaging] = useState(false);
  const inFlight = useRef<AbortController | null>(null);
  const retryAfter = useRef(0);
  useEffect(() => () => {
    inFlight.current?.abort();
    inFlight.current = null;
    retryAfter.current = 0;
  }, [url]);
  const current = older?.url === url && older.source === request.data?.source &&
    (mode === 'lake' || sameFeed(older.feed, request.data?.feed)) ? older : undefined;
  const previous = current?.bars;
  const latest = request.data?.bars;
  const bars = useMemo<Bar[]>(() => {
    if (!previous?.length) return latest ?? [];
    if (!latest?.length) return previous;
    const start = previous.findIndex(bar => bar.time >= latest[0].time);
    return [...(start === -1 ? previous : previous.slice(0, start)), ...latest];
  }, [previous, latest]);
  const done = Boolean(request.data?.complete || current?.done);
  async function loadMore() {
    if (inFlight.current || !bars.length || !request.data || done || Date.now() < retryAfter.current) return;
    if (mode !== 'lake' && !request.data.feed) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setPaging(true);
    const source = request.data.source;
    const feed = request.data.feed;
    const earliest = bars[0].time;
    try {
      const page = await json<BarPage>(barsUrl(mode, symbol, interval, earliest, PAGE_STEP, false, extended, false), controller.signal);
      if (controller.signal.aborted) return;
      if (page.bars.length && (page.source !== source || (mode !== 'lake' && !sameFeed(feed, page.feed)))) {
        throw new Error('Önceki sayfa farklı bir kaynaktan geldi.');
      }
      const fresh = page.bars.filter(bar => bar.time < earliest);
      if (page.bars.length && !fresh.length) throw new Error('Geçmiş sayfası önceki veriyi tekrar döndürdü.');
      setOlder({ url, source, feed, bars: fresh.length ? [...fresh, ...bars] : previous ?? [], done: Boolean(page.complete) || !fresh.length });
    } catch (error) {
      if (!controller.signal.aborted) {
        retryAfter.current = Date.now() + 4000;
        setOlder({
          url, source, feed, bars: previous ?? [],
          error: error instanceof Error ? error.message : 'Önceki sayfa yüklenemedi.',
        });
      }
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setPaging(false);
      }
    }
  }
  const loadMoreRef = useRef(loadMore);
  loadMoreRef.current = loadMore;
  useEffect(() => {
    if (!active || mode !== 'stock' || interval !== '1m') return;
    if (done || paging || current?.error || !bars.length || !request.data) return;
    const timer = window.setTimeout(() => { void loadMoreRef.current(); }, 120);
    return () => window.clearTimeout(timer);
  }, [active, mode, interval, done, paging, current?.error, bars.length, request.data]);
  return { ...request, bars, loadMore, paging: paging && Boolean(inFlight.current), pageError: current?.error, done };
}

export function download(name: string, text: string, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function exportBars(symbol: string, interval: Interval, source: string, bars: Bar[]) {
  const records = bars.map(bar => [
    new Date(bar.time * 1000).toISOString(), bar.open, bar.high, bar.low, bar.close, bar.volume,
    bar.buyVolume, bar.sellVolume, bar.trades, bar.ema20, bar.sma50, bar.rsi14, bar.macd, bar.signal, bar.histogram,
  ].join(','));
  download(`${symbol.replace(/[^a-z0-9._-]/gi, '_')}-${interval}-${source.replace(/[^a-z0-9._-]/gi, '_')}.csv`, [
    'time_utc,open,high,low,close,volume,buy_volume,sell_volume,trades,ema20,sma50,rsi14,macd,signal,macd_histogram', ...records,
  ].join('\n'));
}
