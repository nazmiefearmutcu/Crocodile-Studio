import { useMemo, useSyncExternalStore } from 'react';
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
};
type Listener = () => void;
type Entry = {
  listeners: Map<Listener, number>;
  value?: StockQuote;
  started: number;
  retryAt: number;
  timer?: number;
  pending?: boolean;
};

const quotes = new Map<string, Entry>();
const backgroundRefresh = 60000;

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
    entry.pending = true;
    entry.started = Date.now();
    try {
      const query = new URLSearchParams({ mode: 'stock', symbol });
      const response = await fetch(`/api/quote?${query}`, { signal: AbortSignal.timeout(12000) });
      if (!response.ok) {
        const retryAfter = response.headers.get('Retry-After');
        const seconds = retryAfter ? Number(retryAfter) : NaN;
        const deadline = Number.isFinite(seconds) ? Date.now() + seconds * 1000 : Date.parse(retryAfter ?? '');
        entry.retryAt = Number.isFinite(deadline) ? Math.max(Date.now() + 3000, deadline) : Date.now() + 10000;
        return;
      }
      const value: StockQuote = await response.json();
      if (typeof value.symbol !== 'string' || !Number.isFinite(value.price) || !Number.isFinite(value.time)) return;
      entry.retryAt = 0;
      if ((entry.value?.time ?? 0) > value.time) return;
      const previous = entry.value;
      if (previous?.time === value.time && previous.symbol === value.symbol && previous.price === value.price && previous.change === value.change &&
        previous.currency === value.currency && previous.sessionStart === value.sessionStart &&
        previous.sessionEnd === value.sessionEnd && previous.delaySeconds === value.delaySeconds &&
        (!previous.feed && !value.feed || sameFeed(previous.feed, value.feed))) return;
      entry.value = value;
      for (const listener of entry.listeners.keys()) listener();
    } catch {
      entry.retryAt = Date.now() + 10000;
    } finally {
      entry.pending = false;
      schedule(symbol, entry);
    }
  }, Math.max(0, Math.max(entry.started + cadence(entry), entry.retryAt) - Date.now()));
}

function listen(symbol: string, listener: Listener, refreshMs: number) {
  const entry = quotes.get(symbol) ?? { listeners: new Map<Listener, number>(), started: 0, retryAt: 0 };
  quotes.delete(symbol);
  quotes.set(symbol, entry);
  for (const [key, cached] of quotes) {
    if (quotes.size <= 64) break;
    if (key !== symbol && !cached.listeners.size && !cached.pending) quotes.delete(key);
  }
  const reschedule = () => {
    window.clearTimeout(entry.timer);
    entry.timer = undefined;
    schedule(symbol, entry);
  };
  entry.listeners.set(listener, refreshMs);
  document.addEventListener('visibilitychange', reschedule);
  reschedule();
  return () => {
    document.removeEventListener('visibilitychange', reschedule);
    entry.listeners.delete(listener);
    reschedule();
  };
}

export function useStockQuote(symbol: string | null, refreshMs = backgroundRefresh) {
  const store = useMemo(() => ({
    subscribe: (listener: Listener) => symbol ? listen(symbol, listener, refreshMs) : () => undefined,
    getSnapshot: () => symbol ? quotes.get(symbol)?.value : undefined,
  }), [symbol, refreshMs]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
