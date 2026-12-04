import { useMemo, useSyncExternalStore } from 'react';
import { type SessionSchedule } from './data';
import { sameFeed, type FeedIdentity } from './feed-identity';

type StockQuote = {
  symbol: string;
  price: number;
  time: number;
  change?: number | null;
  currency?: string | null;
  sessionStart?: number;
  sessionEnd?: number;
  delaySeconds?: number | null;
  feed?: FeedIdentity;
  sourceTimeNs?: string;
  sessionSchedule?: SessionSchedule;
};

function sameSessionSchedule(a?: SessionSchedule, b?: SessionSchedule): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.timeZone !== b.timeZone || (a.venue ?? null) !== (b.venue ?? null) ||
    a.hasExtended !== b.hasExtended || a.windows.length !== b.windows.length) return false;
  for (let i = 0; i < a.windows.length; i++) {
    const wa = a.windows[i];
    const wb = b.windows[i];
    if (wa.session !== wb.session || wa.start !== wb.start || wa.end !== wb.end) return false;
  }
  return true;
}
type Listener = () => void;
type Entry = {
  listeners: Map<Listener, number>;
  value?: StockQuote;
  started: number;
  retryAt: number;
  timer?: number;
  pending?: boolean;
  controller?: AbortController;
};

const quotes = new Map<string, Entry>();
const backgroundRefresh = 60000;
let visibilityBound = false;

function handleVisibilityChange() {
  for (const [symbol, entry] of quotes) {
    if (!entry.listeners.size) continue;
    window.clearTimeout(entry.timer);
    entry.timer = undefined;
    schedule(symbol, entry);
  }
}

function cadence(entry: Entry) {
  if (document.hidden) return backgroundRefresh;
  const requested = Math.min(...entry.listeners.values());
  const quote = entry.value;
  if (quote?.sessionStart !== undefined && quote.sessionEnd !== undefined) {
    const now = Date.now() / 1000 - (quote.delaySeconds ?? 0);
    if (now < quote.sessionStart || now >= quote.sessionEnd) return Math.max(30000, requested);
  }
  return requested;
}

function schedule(symbol: string, entry: Entry) {
  if (!entry.listeners.size || entry.pending || entry.timer !== undefined) return;
  entry.timer = window.setTimeout(async () => {
    entry.timer = undefined;
    if (!entry.listeners.size) return;
    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), 12000);
    entry.controller = controller;
    entry.pending = true;
    entry.started = Date.now();
    try {
      const query = new URLSearchParams({ mode: 'stock', symbol });
      const response = await fetch(`/api/quote?${query}`, { signal: controller.signal });
      if (!response.ok) {
        const retryAfter = response.headers.get('Retry-After');
        const seconds = retryAfter ? Number(retryAfter) : NaN;
        const deadline = Number.isFinite(seconds) ? Date.now() + seconds * 1000 : Date.parse(retryAfter ?? '');
        entry.retryAt = Number.isFinite(deadline) ? Math.max(Date.now() + 3000, deadline) : Date.now() + 10000;
        return;
      }
      const value: StockQuote = await response.json();
      if (controller.signal.aborted || !entry.listeners.size) return;
      if (typeof value.symbol !== 'string' || !Number.isFinite(value.price) || !Number.isFinite(value.time)) return;
      entry.retryAt = 0;
      if ((entry.value?.time ?? 0) > value.time) return;
      const previous = entry.value;
      if (previous?.time === value.time && previous.symbol === value.symbol && previous.price === value.price && previous.change === value.change &&
        previous.currency === value.currency && previous.sessionStart === value.sessionStart &&
        previous.sessionEnd === value.sessionEnd && previous.delaySeconds === value.delaySeconds &&
        (!previous.feed && !value.feed || sameFeed(previous.feed, value.feed)) &&
        sameSessionSchedule(previous?.sessionSchedule, value.sessionSchedule)) return;
      entry.value = value;
      for (const listener of entry.listeners.keys()) listener();
    } catch {
      if (!controller.signal.aborted) entry.retryAt = Date.now() + 10000;
    } finally {
      window.clearTimeout(timeoutId);
      if (entry.controller === controller) entry.controller = undefined;
      entry.pending = false;
      schedule(symbol, entry);
    }
  }, Math.max(0, Math.max(entry.started + cadence(entry), entry.retryAt) - Date.now()));
}

function listen(symbol: string, listener: Listener, refreshMs: number) {
  if (!visibilityBound && typeof document !== 'undefined') {
    visibilityBound = true;
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }
  const entry = quotes.get(symbol) ?? { listeners: new Map<Listener, number>(), started: 0, retryAt: 0 };
  quotes.delete(symbol);
  quotes.set(symbol, entry);
  for (const [key, cached] of quotes) {
    if (quotes.size <= 64) break;
    if (key !== symbol && !cached.listeners.size && !cached.pending) quotes.delete(key);
  }
  entry.listeners.set(listener, refreshMs);
  window.clearTimeout(entry.timer);
  entry.timer = undefined;
  schedule(symbol, entry);
  return () => {
    entry.listeners.delete(listener);
    window.clearTimeout(entry.timer);
    entry.timer = undefined;
    if (!entry.listeners.size) {
      entry.controller?.abort();
      entry.controller = undefined;
    } else {
      schedule(symbol, entry);
    }
  };
}

export function useStockQuote(symbol: string | null, refreshMs = backgroundRefresh) {
  const store = useMemo(() => ({
    subscribe: (listener: Listener) => symbol ? listen(symbol, listener, refreshMs) : () => undefined,
    getSnapshot: () => symbol ? quotes.get(symbol)?.value : undefined,
  }), [symbol, refreshMs]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
