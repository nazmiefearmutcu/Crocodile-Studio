import { useMemo, useState } from 'react';
import { ArrowDownUp, BarChartHorizontal, List } from 'lucide-react';
import { amount, price, timestamp, tone, useRequest, type Mode } from './data';

type TradeSide = 'buy' | 'sell' | 'unknown';
type Trade = { time: number; price: number; amount: number; side: TradeSide };
type Sample = {
  source: string;
  sourceLabel?: string;
  basis?: string;
  derived?: boolean;
  currency?: string | null;
  firstAt: number | null;
  lastAt: number | null;
  trades: Trade[];
  rangeProfile?: [number, number][];
};
type Level = { low: number; high: number; buy: number; sell: number; unknown: number };

function profile(trades: Trade[], groups: number) {
  if (!trades.length) return [];
  let low = trades[0].price;
  let high = trades[0].price;
  for (let i = 1; i < trades.length; i++) {
    const p = trades[i].price;
    if (p < low) low = p;
    if (p > high) high = p;
  }
  const step = (high - low) / groups;
  const levels: Level[] = Array.from({ length: step ? groups : 1 }, (_, index) => ({
    low: low + step * index, high: low + step * (index + 1), buy: 0, sell: 0, unknown: 0,
  }));
  for (const trade of trades) {
    const index = step ? Math.min(levels.length - 1, Math.floor((trade.price - low) / step)) : 0;
    const side: TradeSide = trade.side === 'buy' || trade.side === 'sell' ? trade.side : 'unknown';
    levels[index][side] += trade.amount;
  }
  return levels.reverse();
}

export function OrderFlow({ mode = 'live', symbol }: { mode?: Mode; symbol: string }) {
  const url = `/api/orderflow?mode=${mode}&symbol=${encodeURIComponent(symbol)}`;
  const request = useRequest<Sample>(url, mode === 'stock' ? 15000 : 12000);
  const [view, setView] = useState<'profile' | 'trades'>('profile');
  const [groups, setGroups] = useState(12);
  const trades = request.data?.trades ?? [];
  const rangeProfile = request.data?.rangeProfile ?? [];
  const levels = useMemo(() => profile(trades, groups), [trades, groups]);
  let max = 1e-12;
  for (const level of levels) {
    const total = level.buy + level.sell + level.unknown;
    if (total > max) max = total;
  }
  let rangeMax = 1e-12;
  for (const bucket of rangeProfile) {
    if (bucket[1] > rangeMax) rangeMax = bucket[1];
  }
  const buy = levels.reduce((total, level) => total + level.buy, 0);
  const sell = levels.reduce((total, level) => total + level.sell, 0);
  const unknown = levels.reduce((total, level) => total + level.unknown, 0);
  const last = request.data?.lastAt;
  const first = request.data?.firstAt;
  const dated = first != null && last != null;
  const unit = request.data?.currency ?? (mode === 'live' ? 'USDT' : '');
  const subtitle = request.data?.derived
    ? (trades.length
      ? `${request.data.sourceLabel ?? 'Türetilmiş akış'} · ${trades.length} dakika barı`
      : (request.data.sourceLabel ?? 'Seans aralığı profili'))
    : `Binance Spot · Son ${request.data?.trades.length ?? '—'} toplu işlem örneği`;

  return <div className="flow-panel">
    <div className="flow-header">
      <div><h2><ArrowDownUp size={17} /> Emir akışı</h2><p>{subtitle}</p></div>
      <div className="segmented" aria-label="Emir akışı görünümü">
        <button className={view === 'profile' ? 'selected' : ''} onClick={() => setView('profile')}><BarChartHorizontal size={16} /> Hacim profili</button>
        <button className={view === 'trades' ? 'selected' : ''} onClick={() => setView('trades')}><List size={16} /> İşlemler</button>
      </div>
    </div>
    {request.error && <div className="inline-error" role="alert">{request.error} <button className="text-button" onClick={request.retry}>Tekrar dene</button></div>}
    {request.loading && <div className="empty">Son işlemler alınıyor…</div>}
    {request.data && !trades.length && !rangeProfile.length && <div className="empty">Bu sembol için işlem akışı verisi bulunamadı.</div>}
    {!trades.length && rangeProfile.length > 0 && <div className="profile">
      <div className="profile-head"><span>Fiyat{unit ? ` (${unit})` : ''}</span><span>Seans aralığı profili (tahmini)</span><span>Hacim</span></div>
      {[...rangeProfile].reverse().map(([bucketPrice, bucketVolume]) => <div className="profile-level" key={bucketPrice}>
        <span>{price(bucketPrice)}</span>
        <div className="profile-track" aria-label={`Fiyat ${price(bucketPrice)}, tahmini hacim ${amount(bucketVolume)}`}>
          <i className="range-track" style={{ width: `${bucketVolume / rangeMax * 100}%` }} />
        </div><span>{amount(bucketVolume)}</span>
      </div>)}
    </div>}
    {dated && levels.length > 0 && <>
      <div className="flow-meta">
        <span>{timestamp(first, true)} – {timestamp(last, true)} · {amount(last - first)} sn</span>
        <span className="positive">Alış {amount(buy)}</span><span className="negative">Satış {amount(sell)}</span>
        {unknown > 0 && <span className="muted">Belirsiz {amount(unknown)}</span>}
        <span className={tone(buy - sell)}>Delta {amount(buy - sell)}</span>
        {view === 'profile' && <select aria-label="Profil kademe sayısı" value={groups} onChange={event => setGroups(Number(event.target.value))}>
          <option value="12">12 kademe</option><option value="24">24 kademe</option><option value="48">48 kademe</option>
        </select>}
      </div>
      {view === 'profile' ? <div className="profile">
        <div className="profile-head"><span>Fiyat aralığı{unit ? ` (${unit})` : ''}</span><span>Alış ve satış hacmi</span><span>Toplam</span></div>
        {levels.map(level => <div className="profile-level" key={level.low}>
          <span>{price(level.low)}{level.low !== level.high ? ` – ${price(level.high)}` : ''}</span>
          <div className="profile-track" aria-label={`Alış ${price(level.buy)}, satış ${price(level.sell)}${level.unknown ? `, belirsiz ${price(level.unknown)}` : ''}`}>
            <i style={{ width: `${level.buy / max * 100}%` }} />
            <i className="sell-track" style={{ width: `${level.sell / max * 100}%` }} />
            {level.unknown > 0 && <i className="unknown-track" style={{ width: `${level.unknown / max * 100}%` }} />}
          </div><span>{amount(level.buy + level.sell + level.unknown)}</span>
        </div>)}
      </div> : <div className="table-scroll tape"><table>
        <thead><tr><th>{request.data?.derived ? 'Dakika barı' : 'Son 30 toplu işlem'}</th><th>Agresör</th><th>Fiyat{unit ? ` (${unit})` : ''}</th><th>Miktar</th></tr></thead>
        <tbody>{trades.slice(-30).reverse().map((trade, index) => {
          const sideClass = trade.side === 'buy' ? 'positive' : trade.side === 'sell' ? 'negative' : 'muted';
          const sideLabel = trade.side === 'buy' ? 'Alış' : trade.side === 'sell' ? 'Satış' : 'Belirsiz';
          return <tr key={`${trade.time}:${index}`}>
            <td>{timestamp(trade.time, true)}</td><td className={sideClass}>{sideLabel}</td>
            <td>{price(trade.price)}</td><td>{amount(trade.amount)}</td>
          </tr>;
        })}</tbody>
      </table></div>}
    </>}
  </div>;
}
