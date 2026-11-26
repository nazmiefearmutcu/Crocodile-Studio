import type { Bar } from './data';

const ema = (previous: number, value: number, size: number) => previous + (value - previous) * 2 / (size + 1);
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

// Match the Crocodile indicator formulas using recent real closes. Reuse stable
// outputs so a tick only repaints the latest candle and affected study points.
export class LiveStudyProjection {
  private previousBars: Bar[] = [];
  private previousLive: Bar[] = [];
  private output: Bar[] = [];

  project(history: Bar[], live: Bar[]) {
    if (!live.length) return live;
    const unchanged = this.previousBars === history;
    const earliest = live[0].time;
    const recent = history.slice(-261).filter(bar => bar.time < earliest);
    const input = [...recent, ...live];
    let close = input[0].close;
    let ema20 = close;
    let fast = close;
    let slow = close;
    let signal = 0;
    let gain = 0;
    let loss = 0;
    const window: number[] = [];
    const output: Bar[] = [];
    for (let index = 0; index < input.length; index++) {
      const bar = input[index];
      const movement = bar.close - close;
      close = bar.close;
      if (index > 0 && index <= 14) {
        gain += Math.max(0, movement) / 14;
        loss += Math.max(0, -movement) / 14;
      } else if (index > 14) {
        gain += (Math.max(0, movement) - gain) / 14;
        loss += (Math.max(0, -movement) - loss) / 14;
      }
      ema20 = ema(ema20, close, 20);
      fast = ema(fast, close, 12);
      slow = ema(slow, close, 26);
      const macd = fast - slow;
      signal = ema(signal, macd, 9);
      window.push(close);
      if (window.length > 50) window.shift();
      if (index < recent.length) continue;
      const tailIndex = index - recent.length;
      if (unchanged && this.previousLive[tailIndex] === bar && (tailIndex === 0 || output.at(-1) === this.output[tailIndex - 1])) {
        output.push(this.output[tailIndex]);
        continue;
      }
      const sample = window.slice(-20);
      const middle = sample.length === 20 ? mean(sample) : null;
      const deviation = middle === null ? 0 : Math.sqrt(mean(sample.map(value => (value - middle) ** 2)));
      output.push({
        ...bar, ema20, macd, signal, histogram: macd - signal,
        sma50: window.length === 50 ? mean(window) : null,
        rsi14: index < 14 ? null : loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss),
        middle, upper: middle === null ? null : middle + 2 * deviation,
        lower: middle === null ? null : middle - 2 * deviation,
      });
    }
    this.previousBars = history;
    this.previousLive = live;
    this.output = output;
    return output;
  }
}
