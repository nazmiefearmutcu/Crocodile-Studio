import { useEffect, useRef, useState } from 'react';
import { seconds, type Bar, type Interval } from './data';
import { binanceSpot, sameFeed, type FeedIdentity } from './feed-identity';

export type FeedState = 'connecting' | 'live' | 'reconnecting';
type Observation = { feed?: FeedIdentity; sourceTimeNs?: string };
export type LiveTrade = {
  type: 'trade'; id: string; firstId: number; lastId: number; time: number; eventTime: number;
  receivedAt: number; price: number; amount: number; side: 'buy' | 'sell';
} & Observation;
export type LiveBar = { type: 'bar'; bar: Bar; lastId: number; eventTime: number; receivedAt: number } & Observation;
export type LiveQuote = { type: 'quote'; bid: number; ask: number; receivedAt: number; time?: number } & Observation;
export type LiveExecution = { type: 'execution'; id: string; price: number; time: number; receivedAt: number } & Observation;
export type FeedEvent = LiveTrade | LiveBar | LiveQuote | LiveExecution;
type FeedStatus = { type: 'status'; state: FeedState; receivedAt: number; coverage?: 'unknown' | 'gap'; resyncBars?: boolean };
type Frame = {
  key: string; state: FeedState; quote?: LiveQuote;
  barUpdatedAt?: number; candleRevision: number; resyncRevision: number; coverage: 'unknown' | 'gap'; events: FeedEvent[];
};
type FeedOptions = { quotes?: boolean; equity?: boolean; equityScope?: 'iex' | 'sip';
  onMessage?: (event: FeedEvent) => void; onDiscontinuity?: () => void };
const emptyEvents: FeedEvent[] = [];
const spotTrades = new Map<string, LiveTrade>();
const equityTrades = new Map<string, LiveExecution>();

function keepLastTrade<T>(trades: Map<string, T>, symbol: string, trade: T) {
  trades.delete(symbol);
  trades.set(symbol, trade);
  const oldest = trades.keys().next().value;
  if (trades.size > 128 && oldest !== undefined) trades.delete(oldest);
}

function jitteredBackoff(baseMs: number) {
  return Math.round(baseMs * (0.75 + Math.random() * 0.5));
}

function openResilientSocket(
  url: string,
  onMessage: (ws: WebSocket, raw: string) => void,
  onDisconnect: (ws: WebSocket) => void,
) {
  let socket: WebSocket | undefined;
  try {
    socket = new WebSocket(url);
  } catch {
    return undefined;
  }
  const current = socket;
  current.onmessage = event => {
    onMessage(current, String(event.data));
  };
  current.onclose = () => {
    onDisconnect(current);
  };
  return current;
}

export function useMarketFeed(symbol: string | null, interval?: Interval, onEvents?: (events: FeedEvent[]) => void,
  { quotes = false, equity = false, equityScope, onMessage, onDiscontinuity }: FeedOptions = {}) {
  const key = symbol === null ? '' : `${symbol}:${interval ?? ''}:${quotes}:${equityScope ?? equity}`;
  const [frame, setFrame] = useState<Frame>();
  const subscriber = useRef(onEvents);
  const direct = useRef(onMessage);
  const discontinuity = useRef(onDiscontinuity);
  subscriber.current = onEvents;
  direct.current = onMessage;
  discontinuity.current = onDiscontinuity;
  useEffect(() => {
    if (!symbol) return;
    const feedSymbol = symbol;
    const params = new URLSearchParams({ symbol: feedSymbol });
    if (interval) params.set('interval', interval);
    if (quotes) params.set('quotes', '1');
    if (equity) params.set('mode', 'stock');
    const url = new URL(`/api/stream?${params}`, location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let socket: WebSocket | undefined;
    let timer: number | undefined;
    let raf: number | undefined;
    let timerFrame: number | undefined;
    let closed = false;
    let backoff = 500;
    let status: FeedState = 'connecting';
    let quote: LiveQuote | undefined;
    let candleRevision = 0;
    let resyncRevision = 0;
    let coverage: Frame['coverage'] = 'unknown';
    let receivedMarketData = false;
    let barUpdatedAt: number | undefined;
    let pending: FeedEvent[] = [];

    function dispatch() {
      raf = undefined;
      timerFrame = undefined;
      if (closed) return;
      const events = pending.length ? pending : emptyEvents;
      pending = [];
      if (events.length) subscriber.current?.(events);
      if (events.some(event => event.type === 'trade' || event.type === 'bar')) candleRevision++;
      setFrame({ key, state: status, quote, barUpdatedAt, candleRevision, resyncRevision, coverage, events });
    }

    function publish() {
      if (raf !== undefined || timerFrame !== undefined) return;
      if (document.hidden) timerFrame = window.setTimeout(dispatch, 120);
      else raf = requestAnimationFrame(dispatch);
    }

    function visibilityChanged() {
      const hadScheduled = raf !== undefined || timerFrame !== undefined;
      if (raf !== undefined) cancelAnimationFrame(raf);
      if (timerFrame !== undefined) window.clearTimeout(timerFrame);
      raf = undefined;
      timerFrame = undefined;
      if (hadScheduled) publish();
    }

    function restartCoverage() {
      pending = [];
      quote = undefined;
      barUpdatedAt = undefined;
      coverage = 'gap';
      resyncRevision++;
      candleRevision++;
      discontinuity.current?.();
    }

    function scheduleReconnect() {
      if (closed) return;
      timer = window.setTimeout(connect, jitteredBackoff(backoff));
      backoff = Math.min(10000, backoff * 2);
    }

    function handleDisconnect() {
      if (closed) return;
      status = 'reconnecting';
      if (!equity && receivedMarketData) restartCoverage();
      else pending = [];
      receivedMarketData = false;
      publish();
      scheduleReconnect();
    }

    function connect() {
      if (closed) return;
      const ws = openResilientSocket(
        url.toString(),
        (activeWs, raw) => {
          if (closed || activeWs !== socket) return;
          let incoming: FeedStatus | FeedEvent;
          try { incoming = JSON.parse(raw); } catch { return; }
          if (incoming.type === 'status') {
            status = incoming.state;
            if (incoming.coverage === 'gap') coverage = 'gap';
            if (incoming.resyncBars) restartCoverage();
            else if (status !== 'live') pending = [];
          } else if (incoming.type === 'trade' || incoming.type === 'bar' || incoming.type === 'quote' || incoming.type === 'execution') {
            const feed = incoming.feed;
            if (equity ? feed?.provider !== 'alpaca' || (equityScope && feed.scope !== equityScope) : !sameFeed(feed, binanceSpot)) return;
            status = 'live';
            receivedMarketData = true;
            backoff = 500;
            if (incoming.type === 'trade' && incoming.lastId > (spotTrades.get(feedSymbol)?.lastId ?? -1)) {
              keepLastTrade(spotTrades, feedSymbol, incoming);
            }
            const executionKey = `${feed?.scope}:${feedSymbol}`;
            if (incoming.type === 'execution' && incoming.time >= (equityTrades.get(executionKey)?.time ?? 0)) {
              keepLastTrade(equityTrades, executionKey, incoming);
            }
            if (incoming.type === 'quote') quote = incoming;
            if (incoming.type === 'bar') barUpdatedAt = Math.max(barUpdatedAt ?? 0, incoming.eventTime);
            direct.current?.(incoming);
            pending.push(incoming);
            if (pending.length >= 2048) {
              activeWs.onmessage = null;
              activeWs.close();
            }
          } else return;
          publish();
        },
        activeWs => {
          if (activeWs !== socket) return;
          socket = undefined;
          handleDisconnect();
        },
      );
      if (!ws) {
        handleDisconnect();
        return;
      }
      socket = ws;
    }

    connect();
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      closed = true;
      if (raf !== undefined) cancelAnimationFrame(raf);
      window.clearTimeout(timerFrame);
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibilityChanged);
      if (socket) {
        socket.onmessage = null;
        socket.onclose = null;
        socket.close();
        socket = undefined;
      }
    };
  }, [symbol, interval, key, quotes, equity, equityScope]);
  const active = frame?.key === key ? frame : { key, state: 'connecting' as const, candleRevision: 0,
    resyncRevision: 0, coverage: 'unknown' as const, events: emptyEvents };
  return { ...active, last: symbol && !equity ? spotTrades.get(symbol) : undefined,
    execution: symbol && equityScope ? equityTrades.get(`${equityScope}:${symbol}`) : undefined };
}

export function liveBarTime(ms: number, interval: Interval) {
  const phase = interval === '1w' ? 4 * 86400 : 0;
  return Math.floor((ms / 1000 - phase) / seconds[interval]) * seconds[interval] + phase;
}

type Candle = {
  value: Bar;
  anchor?: LiveBar;
  trades: LiveTrade[];
};

function calculate(anchor: LiveBar | undefined, previous: Bar | undefined, trades: LiveTrade[], time: number): Bar | undefined {
  const base = anchor?.bar ?? previous;
  if (anchor?.bar.closed) return anchor.bar;
  const first = trades[0];
  const last = trades.at(-1);
  if (!first || !last) return base;
  let high = base?.high ?? first.price;
  let low = base?.low ?? first.price;
  let buy = base?.buyVolume ?? 0;
  let sell = base?.sellVolume ?? 0;
  let volume = base?.volume ?? 0;
  let count = base?.trades ?? 0;
  for (const trade of trades) {
    high = Math.max(high, trade.price);
    low = Math.min(low, trade.price);
    // Only add trades that are known to follow the exchange's last underlying trade.
    if (anchor && trade.firstId > anchor.lastId) {
      volume += trade.amount;
      if (trade.side === 'buy') buy += trade.amount;
      else sell += trade.amount;
      count += trade.lastId - trade.firstId + 1;
    }
  }
  return {
    ...base, time, open: base?.open ?? first.price, close: last.price, high, low,
    volume: anchor ? volume : base?.volume ?? null,
    buyVolume: anchor ? buy : base?.buyVolume ?? null, sellVolume: anchor ? sell : base?.sellVolume ?? null,
    trades: anchor ? count : base?.trades ?? null, closed: false,
  };
}

function appendTrade(bar: Bar, anchor: LiveBar | undefined, trade: LiveTrade): Bar {
  const afterSnapshot = anchor !== undefined && trade.firstId > anchor.lastId;
  return {
    ...bar,
    high: Math.max(bar.high, trade.price),
    low: Math.min(bar.low, trade.price),
    close: trade.price,
    volume: afterSnapshot ? (bar.volume ?? 0) + trade.amount : bar.volume,
    buyVolume: afterSnapshot && trade.side === 'buy' ? (bar.buyVolume ?? 0) + trade.amount : bar.buyVolume,
    sellVolume: afterSnapshot && trade.side === 'sell' ? (bar.sellVolume ?? 0) + trade.amount : bar.sellVolume,
    trades: afterSnapshot ? (bar.trades ?? 0) + trade.lastId - trade.firstId + 1 : bar.trades,
    closed: false,
  };
}

export class LiveCandles {
  private readonly candles = new Map<number, Candle>();
  private lastTrade = -1;
  private needsAnchor = false;

  reset() {
    this.candles.clear();
    this.lastTrade = -1;
    this.needsAnchor = true;
  }

  apply(events: FeedEvent[], interval: Interval, base: Bar | undefined) {
    const changed = new Set<number>();
    for (const event of events) {
      if (event.type !== 'bar' && event.type !== 'trade') continue;
      const time = event.type === 'bar' ? event.bar.time : liveBarTime(event.time, interval);
      const prior = this.candles.get(time);
      if (event.type === 'bar') {
        this.needsAnchor = false;
        if (prior?.anchor && (prior.anchor.eventTime > event.eventTime || prior.anchor.bar.closed)) continue;
        const trades = (prior?.trades ?? []).filter(trade => trade.lastId > event.lastId);
        const value = calculate(event, undefined, trades, time)!;
        this.candles.set(time, { value, trades, anchor: event });
      } else {
        if (this.needsAnchor) continue;
        if (event.lastId <= this.lastTrade) continue;
        this.lastTrade = event.lastId;
        if (prior?.anchor?.bar.closed || event.lastId <= (prior?.anchor?.lastId ?? -1)) continue;
        if (base && time < base.time && !prior) continue;
        const trades = [...(prior?.trades ?? []), event].slice(-2048);
        const initial = base?.time === time ? base : undefined;
        const value = prior && (prior.anchor || !initial || prior.value.volume != null)
          ? appendTrade(prior.value, prior.anchor, event)
          : calculate(prior?.anchor, initial, trades, time);
        if (!value) continue;
        this.candles.set(time, { value, trades, anchor: prior?.anchor });
      }
      changed.add(time);
    }
    if (this.candles.size > 160) {
      const keys = [...this.candles.keys()].sort((a, b) => a - b);
      for (const time of keys.slice(0, -160)) this.candles.delete(time);
    }
    return changed.size !== 0;
  }

  tail(base: Bar | undefined) {
    return Array.from(this.candles.values(), entry => entry.value)
      .filter(bar => !base || bar.time >= base.time)
      .sort((a, b) => a.time - b.time);
  }
}

export function millisecondTime(ms?: number) {
  if (!ms) return '';
  const value = new Date(ms);
  return `${value.toLocaleTimeString('tr-TR')},${String(value.getMilliseconds()).padStart(3, '0')}`;
}

export type StockTick = {
  type: 'tick';
  symbol: string;
  price: number;
  changePercent?: number | null;
  time: number;
  receivedAt: number;
  session: 'pre' | 'regular' | 'post';
  dayVolume?: number | null;
  lastSize?: number | null;
  bid?: number | null;
  ask?: number | null;
  feed?: FeedIdentity;
  sourceTimeNs?: string;
};

type StockFrame = {
  key: string;
  state: FeedState;
  tick?: StockTick;
  revision: number;
};

const latestStockTicks = new Map<string, StockTick>();

export function stockBucketTime(
  tickSec: number,
  interval: Interval,
  baseLast: Bar | undefined,
  session: StockTick['session'],
  sessionStart?: number,
) {
  if (interval === '1d') {
    const utcDay = Math.floor(tickSec / 86400) * 86400;
    if (baseLast && (baseLast.closed === false || utcDay <= baseLast.time || session === 'post')) {
      return baseLast.time;
    }
    return utcDay;
  }
  if (interval === '1w') {
    const phase = 4 * 86400;
    const utcWeek = Math.floor((tickSec - phase) / 604800) * 604800 + phase;
    if (baseLast && (baseLast.closed === false || utcWeek <= baseLast.time)) {
      return baseLast.time;
    }
    return utcWeek;
  }
  const step = seconds[interval];
  if (session === 'regular' && sessionStart !== undefined && tickSec >= sessionStart) {
    return sessionStart + Math.floor((tickSec - sessionStart) / step) * step;
  }
  return Math.floor(tickSec / step) * step;
}

export class StockLiveCandles {
  private readonly candles = new Map<number, Bar>();
  private lastDayVol?: number;
  private lastDayKey?: number;

  reset() {
    this.candles.clear();
    this.lastDayVol = undefined;
    this.lastDayKey = undefined;
  }

  pruneBefore(cutoffTime: number) {
    for (const time of this.candles.keys()) {
      if (time < cutoffTime) this.candles.delete(time);
    }
  }

  apply(
    ticks: StockTick[],
    interval: Interval,
    baseBars: Bar[],
    extended: boolean,
    sessionStart?: number,
  ) {
    const baseLast = baseBars.at(-1);
    let updated = false;
    for (const tick of ticks) {
      if (tick.session !== 'regular' && !extended) continue;
      const tickSec = Math.floor(tick.time / 1000);
      const time = stockBucketTime(tickSec, interval, baseLast, tick.session, sessionStart);
      if (baseLast && time < baseLast.time) continue;

      const dayKey = Math.floor(tickSec / 86400);
      let volDelta = 0;
      if (tick.dayVolume != null && tick.dayVolume >= 0) {
        if (this.lastDayKey === dayKey && this.lastDayVol !== undefined && tick.dayVolume >= this.lastDayVol) {
          volDelta = tick.dayVolume - this.lastDayVol;
        }
        this.lastDayKey = dayKey;
        this.lastDayVol = tick.dayVolume;
      }

      const existing = this.candles.get(time) ?? (baseLast?.time === time ? baseLast : undefined);
      const next: Bar = existing ? {
        ...existing,
        close: tick.price,
        high: Math.max(existing.high, tick.price),
        low: Math.min(existing.low, tick.price),
        volume: existing.volume != null ? existing.volume + volDelta : volDelta > 0 ? volDelta : existing.volume,
        sampledAt: tickSec,
        session: tick.session,
        feed: tick.feed ?? existing.feed,
        closed: false,
      } : {
        time,
        open: tick.price,
        high: tick.price,
        low: tick.price,
        close: tick.price,
        volume: volDelta > 0 ? volDelta : null,
        sampledAt: tickSec,
        session: tick.session,
        feed: tick.feed,
        closed: false,
      };
      this.candles.set(time, next);
      updated = true;
    }
    if (this.candles.size > 160) {
      const keys = [...this.candles.keys()].sort((a, b) => a - b);
      for (const k of keys.slice(0, -160)) this.candles.delete(k);
    }
    return updated;
  }

  merge(baseBars: Bar[]) {
    if (!this.candles.size) return { history: baseBars, tail: [] as Bar[] };
    const lastBaseTime = baseBars.at(-1)?.time;
    const tail = Array.from(this.candles.values())
      .filter(bar => lastBaseTime === undefined || bar.time >= lastBaseTime)
      .sort((a, b) => a.time - b.time);
    if (!tail.length) return { history: baseBars, tail: [] as Bar[] };
    const cutoff = tail[0].time;
    const history = lastBaseTime !== undefined && cutoff <= lastBaseTime
      ? baseBars.filter(bar => bar.time < cutoff)
      : baseBars;
    return { history, tail };
  }
}

export function useStockStream(
  symbol: string | null,
  onTicks?: (ticks: StockTick[]) => void,
  onDiscontinuity?: () => void,
) {
  const key = symbol ?? '';
  const [frame, setFrame] = useState<StockFrame>();
  const handler = useRef(onTicks);
  const discontinuity = useRef(onDiscontinuity);
  handler.current = onTicks;
  discontinuity.current = onDiscontinuity;

  useEffect(() => {
    if (!symbol) return;
    const streamSymbol = symbol;
    const url = new URL(`/api/stock-stream?${new URLSearchParams({ symbol: streamSymbol })}`, location.href);
    url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let socket: WebSocket | undefined;
    let timer: number | undefined;
    let raf: number | undefined;
    let timerFrame: number | undefined;
    let closed = false;
    let backoff = 500;
    let status: FeedState = 'connecting';
    let revision = 0;
    let hadTick = false;
    let pending: StockTick[] = [];

    function dispatch() {
      raf = undefined;
      timerFrame = undefined;
      if (closed) return;
      const batch = pending;
      pending = [];
      if (batch.length) {
        handler.current?.(batch);
        revision++;
      }
      setFrame({ key, state: status, tick: latestStockTicks.get(streamSymbol), revision });
    }

    function publish() {
      if (raf !== undefined || timerFrame !== undefined) return;
      if (document.hidden) timerFrame = window.setTimeout(dispatch, 120);
      else raf = requestAnimationFrame(dispatch);
    }

    function visibilityChanged() {
      const hadScheduled = raf !== undefined || timerFrame !== undefined;
      if (raf !== undefined) cancelAnimationFrame(raf);
      if (timerFrame !== undefined) window.clearTimeout(timerFrame);
      raf = undefined;
      timerFrame = undefined;
      if (hadScheduled) publish();
    }

    function triggerDiscontinuity() {
      pending = [];
      hadTick = false;
      revision++;
      discontinuity.current?.();
    }

    function handleDisconnect() {
      if (closed) return;
      status = 'reconnecting';
      if (hadTick) triggerDiscontinuity();
      else pending = [];
      publish();
      timer = window.setTimeout(connect, jitteredBackoff(backoff));
      backoff = Math.min(10000, backoff * 2);
    }

    function connect() {
      if (closed) return;
      const ws = openResilientSocket(
        url.toString(),
        (activeWs, raw) => {
          if (closed || activeWs !== socket) return;
          let incoming: FeedStatus | StockTick;
          try { incoming = JSON.parse(raw); } catch { return; }
          if (incoming.type === 'status') {
            status = incoming.state;
            if (incoming.resyncBars) triggerDiscontinuity();
          } else if (incoming.type === 'tick' && incoming.symbol === streamSymbol) {
            status = 'live';
            hadTick = true;
            backoff = 500;
            keepLastTrade(latestStockTicks, streamSymbol, incoming);
            pending.push(incoming);
            if (pending.length > 512) pending = pending.slice(-256);
          } else return;
          publish();
        },
        activeWs => {
          if (activeWs !== socket) return;
          socket = undefined;
          handleDisconnect();
        },
      );
      if (!ws) {
        handleDisconnect();
        return;
      }
      socket = ws;
    }

    connect();
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      closed = true;
      if (raf !== undefined) cancelAnimationFrame(raf);
      window.clearTimeout(timerFrame);
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', visibilityChanged);
      if (socket) {
        socket.onmessage = null;
        socket.onclose = null;
        socket.close();
        socket = undefined;
      }
    };
  }, [symbol, key]);

  const active = frame?.key === key ? frame : { key, state: 'connecting' as const, revision: 0 };
  return { ...active, tick: symbol ? active.tick ?? latestStockTicks.get(symbol) : undefined };
}
