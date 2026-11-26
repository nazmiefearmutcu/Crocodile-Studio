import { useEffect, useRef } from 'react';
import { livePrice } from './data';
import { millisecondTime, type FeedEvent, type FeedState } from './live-feed';

type Point = { time: number; value: number };
const WINDOW_MS = 20000;
const RETAIN_MS = 60000;
const clock = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export class TraceBuffer {
  readonly bids: Point[] = [];
  readonly asks: Point[] = [];
  readonly trades: Point[] = [];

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

  private add(points: Point[], time: number, value: number) {
    const last = points.at(-1);
    if (last?.value === value || (last && last.time > time)) return;
    points.push({ time, value });
    let remove = Math.max(0, points.length - 7000);
    while (remove + 1 < points.length && points[remove + 1].time < time - RETAIN_MS) remove++;
    if (remove) points.splice(0, remove);
  }
}

function visible(points: Point[], since: number) {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const index = (lo + hi) >>> 1;
    if (points[index].time < since) lo = index + 1;
    else hi = index;
  }
  return points.slice(Math.max(0, lo - 1));
}

export function RealtimeTrace({ buffer, state, phase }: { buffer: TraceBuffer; state: FeedState; phase: string }) {
  const host = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = host.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    let width = 0;
    let height = 0;
    let frame = 0;
    const observer = new ResizeObserver(([entry]) => {
      width = Math.round(entry.contentRect.width);
      height = Math.round(entry.contentRect.height);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    });
    observer.observe(canvas);

    function draw() {
      frame = requestAnimationFrame(draw);
      if (!ctx || width < 110 || height < 90 || document.hidden) return;
      const now = Date.now();
      const since = now - WINDOW_MS;
      const series = [
        { points: visible(buffer.bids, since), color: '#74dfc5', line: 1 },
        { points: visible(buffer.asks, since), color: '#f797ab', line: 1 },
        { points: visible(buffer.trades, since), color: '#e0e8fe', line: 1.6 },
      ];
      const yValues = series.flatMap(({ points }) => points.map(point => point.value));
      ctx.clearRect(0, 0, width, height);
      if (!yValues.length) return;
      let minimum = Infinity;
      let maximum = -Infinity;
      for (const value of yValues) {
        minimum = Math.min(minimum, value);
        maximum = Math.max(maximum, value);
      }
      const margin = Math.max((maximum - minimum) * .13, maximum * .000000025);
      const bottom = height - 25;
      const right = width - 75;
      const top = 19;
      const y = (value: number) => top + (maximum + margin - value) / (maximum - minimum + 2 * margin) * (bottom - top);
      const x = (time: number) => Math.max(0, Math.min(right, (time - since) / WINDOW_MS * right));
      ctx.font = '11px "Segoe UI", sans-serif';
      ctx.fillStyle = '#9cadc2';
      ctx.strokeStyle = '#273b52';
      ctx.lineWidth = 1;
      ctx.textBaseline = 'middle';
      for (let i = 0; i <= 4; i++) {
        const value = maximum + margin - (maximum - minimum + 2 * margin) * i / 4;
        const at = y(value);
        ctx.beginPath();
        ctx.moveTo(0, at);
        ctx.lineTo(right, at);
        ctx.stroke();
        ctx.fillText(livePrice(value), right + 5, at, 66);
      }
      for (let stamp = Math.ceil(since / 5000) * 5000; stamp <= now; stamp += 5000) {
        const at = x(stamp);
        ctx.beginPath();
        ctx.moveTo(at, top);
        ctx.lineTo(at, bottom);
        ctx.stroke();
        ctx.fillText(clock.format(stamp), Math.min(right - 48, Math.max(3, at - 21)), bottom + 14);
      }
      for (const { points, color, line } of series) {
        if (!points.length) continue;
        ctx.strokeStyle = color;
        ctx.lineWidth = line;
        ctx.beginPath();
        let lastY = y(points[0].value);
        ctx.moveTo(x(points[0].time), lastY);
        for (const point of points.slice(1)) {
          const at = x(point.time);
          ctx.lineTo(at, lastY);
          lastY = y(point.value);
          ctx.lineTo(at, lastY);
        }
        if (state === 'live') ctx.lineTo(right, lastY);
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(state === 'live' ? right : x(points.at(-1)!.time), lastY, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      const drawn = String(Math.max(...series.map(({ points }) => points.at(-1)?.time ?? 0)));
      if (canvas && canvas.dataset.receivedAt !== drawn) canvas.dataset.receivedAt = drawn;
    }
    frame = requestAnimationFrame(draw);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [buffer, state]);

  const bid = buffer.bids.at(-1);
  const ask = buffer.asks.at(-1);
  const trade = buffer.trades.at(-1);
  return <section className="trace-chart" aria-label="Canlı fiyat çizgisi">
    <div className="trace-key">
      <span className="trace-bid">En iyi alış {livePrice(bid?.value)}</span>
      <span className="trace-ask">En iyi satış {livePrice(ask?.value)}</span>
      <span>Son işlem {livePrice(trade?.value)}</span>
      <span className="trace-clock">{phase} · Son 20 sn</span>
    </div>
    <div className="trace-plot">
      <canvas ref={host} aria-label="Alış, satış ve işlem fiyatlarının zaman grafiği" />
      {!bid && !trade && <span className="trace-empty">{state === 'reconnecting' ? 'Akış yeniden bağlanıyor…' : 'İlk fiyat bekleniyor…'}</span>}
    </div>
    <div className="trace-meta"><span>Zaman ekseni Crocodile’ın mesajı aldığı saati gösterir.</span>
      <time>{millisecondTime(Math.max(bid?.time ?? 0, ask?.time ?? 0, trade?.time ?? 0))}</time></div>
  </section>;
}
