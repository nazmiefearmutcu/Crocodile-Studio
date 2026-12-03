import { useLayoutEffect, useRef, useState } from 'react';
import { amount, percent, shortSymbol, tone, type MarketRow } from './data';

type Rect = { x: number; y: number; width: number; height: number };
const compactVolume = new Intl.NumberFormat('tr-TR', { notation: 'compact', maximumSignificantDigits: 2 });

function tileBounds(rows: MarketRow[], width: number, height: number) {
  if (!rows.length) return [];
  // Square-root scaling keeps low-volume pairs visible in a highly skewed market.
  const largestVolume = Math.max(1, rows[0].quoteVolume);
  const weights = rows.map(row => Math.sqrt(row.quoteVolume / largestVolume) + 0.02);
  const bounds: Rect[] = [];

  function split(start: number, end: number, weight: number, rect: Rect) {
    if (end - start === 1) {
      bounds.push(rect);
      return;
    }

    let middle = start + 1;
    let firstWeight = weights[start];
    while (middle < end - 1 && firstWeight + weights[middle] / 2 < weight / 2) {
      firstWeight += weights[middle++];
    }
    const share = firstWeight / weight;
    if (rect.width >= rect.height) {
      const firstWidth = rect.width * share;
      split(start, middle, firstWeight, { ...rect, width: firstWidth });
      split(middle, end, weight - firstWeight, { ...rect, x: rect.x + firstWidth, width: rect.width - firstWidth });
    } else {
      const firstHeight = rect.height * share;
      split(start, middle, firstWeight, { ...rect, height: firstHeight });
      split(middle, end, weight - firstWeight, { ...rect, y: rect.y + firstHeight, height: rect.height - firstHeight });
    }
  }

  split(0, rows.length, weights.reduce((sum, weight) => sum + weight, 0), { x: 0, y: 0, width, height });
  return bounds;
}

function heatColor(change: number) {
  const strength = .10 + Math.min(.65, Math.abs(change) / 18);
  const color = change > 0 ? '23, 126, 102' : change < 0 ? '158, 62, 83' : '76, 105, 141';
  return `rgba(${color}, ${strength})`;
}

export function MarketHeatmap({ rows, onOpen }: { rows: MarketRow[]; onOpen: (symbol: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [availableWidth, setAvailableWidth] = useState(0);

  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    setAvailableWidth(Math.floor(element.getBoundingClientRect().width));
    const observer = new ResizeObserver(([entry]) => setAvailableWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  if (!rows.length) return null;
  const width = Math.min(availableWidth, 152 * rows.length);
  const height = width ? Math.min(76 + 64 * Math.sqrt(rows.length - 1), Math.max(76, width * .38, rows.length * 2900 / width)) : 0;
  const bounds = width ? tileBounds(rows, width, height) : [];

  return <div className="heatmap-section">
    <p className="heatmap-legend" title="Küçük pariteleri görünür tutmak için hacim karekök ölçeğinde gösterilir.">
      Alan 24 saatlik hacme, renk fiyat değişimine göre belirlenir.
    </p>
    <div ref={host}>
      <div className="heatmap" role="group" aria-label="24 saatlik hacme göre ısı haritası" style={{ width, height }}>
        {bounds.map((rect, index) => {
          const row = rows[index];
          const pair = shortSymbol(row.id);
          const change = percent(row.change);
          const details = `${pair}, 24 saatlik değişim ${change}, 24 saatlik hacim ${amount(row.quoteVolume)} USDT`;
          const showChange = rect.width >= 49 && rect.height >= 34;
          const showVolume = rect.width >= 90 && rect.height >= 46;
          const size = rect.width >= 136 && rect.height >= 76 ? ' heat-tile-large' : '';
          return <button key={row.id} type="button" className={`heat-tile${size}`} title={details} aria-label={details}
            style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, backgroundColor: heatColor(row.change) }}
            onClick={() => onOpen(row.id)}>
            <span className="heat-symbol">{pair.split('/')[0]}</span>
            {showChange && <strong className={tone(row.change)}>{change}</strong>}
            {showVolume && <small className="heat-volume">{compactVolume.format(row.quoteVolume)}</small>}
          </button>;
        })}
      </div>
    </div>
  </div>;
}
