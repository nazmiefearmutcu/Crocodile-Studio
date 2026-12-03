import type { FeedEvent } from './live-feed';

export type TracePoint = { time: number; value: number };
const RETAIN_MS = 60000;

export class TraceBuffer {
  readonly bids: TracePoint[] = [];
  readonly asks: TracePoint[] = [];
  readonly trades: TracePoint[] = [];

  clear() {
    this.bids.length = this.asks.length = this.trades.length = 0;
  }

  append(event: FeedEvent) {
    const now = event.receivedAt;
    if (event.type === 'quote') {
      this.add(this.bids, now, event.bid);
      this.add(this.asks, now, event.ask);
    } else if (event.type === 'trade' || event.type === 'execution') {
      this.add(this.trades, now, event.price);
    }
  }

  private add(points: TracePoint[], time: number, value: number) {
    const last = points.at(-1);
    if (last?.value === value || (last && last.time > time)) return;
    points.push({ time, value });
    let remove = Math.max(0, points.length - 7000);
    while (remove + 1 < points.length && points[remove + 1].time < time - RETAIN_MS) remove++;
    if (remove) points.splice(0, remove);
  }
}
