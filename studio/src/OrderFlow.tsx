import { useMemo, useState } from 'react';
import { ArrowDownUp, BarChartHorizontal, List } from 'lucide-react';
import { amount, price, timestamp, tone, useRequest } from './data';

type Trade = { time: number; price: number; amount: number; side: 'buy' | 'sell' };
type Sample = { source: string; firstAt: number | null; lastAt: number | null; trades: Trade[] };
type Level = { low: number; high: number; buy: number; sell: number };

function profile(trades: Trade[], groups: number) {
  if (!trades.length) return [];
  const low = Math.min(...trades.map(trade => trade.price));
  const high = Math.max(...trades.map(trade => trade.price));
  const step = (high - low) / groups;
  const levels: Level[] = Array.from({ length: step ? groups : 1 }, (_, index) => ({
    low: low + step * index, high: low + step * (index + 1), buy: 0, sell: 0,
  }));
  for (const trade of trades) {
    const index = step ? Math.min(levels.length - 1, Math.floor((trade.price - low) / step)) : 0;
    levels[index][trade.side] += trade.amount;
  }
  return levels.reverse();
}

export function OrderFlow({ symbol }: { symbol: string }) {
  const request = useRequest<Sample>(`/api/orderflow?symbol=${encodeURIComponent(symbol)}`, 12000);
  const [view, setView] = useState<'profile' | 'trades'>('profile');
  const [groups, setGroups] = useState(12);
  const levels = useMemo(() => profile(request.data?.trades ?? [], groups), [request.data, groups]);
  const max = Math.max(1e-12, ...levels.map(level => level.buy + level.sell));
  const buy = levels.reduce((total, level) => total + level.buy, 0);
  const sell = levels.reduce((total, level) => total + level.sell, 0);
  const last = request.data?.lastAt;
  const first = request.data?.firstAt;
  const dated = first != null && last != null;
  return <div className="flow-panel">
    <div className="flow-header">
      <div><h2><ArrowDownUp size={17} /> Emir akışı</h2><p>Binance Spot · Son {request.data?.trades.length ?? '—'} toplu işlem örneği</p></div>
      <div className="segmented" aria-label="Emir akışı görünümü">
        <button className={view === 'profile' ? 'selected' : ''} onClick={() => setView('profile')}><BarChartHorizontal size={16} /> Hacim profili</button>
        <button className={view === 'trades' ? 'selected' : ''} onClick={() => setView('trades')}><List size={16} /> İşlemler</button>
      </div>
    </div>
    {request.error && <div className="inline-error" role="alert">{request.error} <button className="text-button" onClick={request.retry}>Tekrar dene</button></div>}
    {request.loading && <div className="empty">Son işlemler alınıyor…</div>}
    {request.data?.trades.length === 0 && <div className="empty">Binance bu sembol için işlem göndermedi.</div>}
    {dated && levels.length > 0 && <>
      <div className="flow-meta">
        <span>{timestamp(first, true)} – {timestamp(last, true)} · {amount(last - first)} sn</span>
        <span className="positive">Alış {amount(buy)}</span><span className="negative">Satış {amount(sell)}</span>
        <span className={tone(buy - sell)}>Delta {amount(buy - sell)}</span>
        {view === 'profile' && <select aria-label="Profil kademe sayısı" value={groups} onChange={event => setGroups(Number(event.target.value))}>
          <option value="12">12 kademe</option><option value="24">24 kademe</option><option value="48">48 kademe</option>
        </select>}
      </div>
      {view === 'profile' ? <div className="profile">
        <div className="profile-head"><span>Fiyat aralığı (USDT)</span><span>Alış ve satış hacmi</span><span>Toplam</span></div>
        {levels.map(level => <div className="profile-level" key={level.low}>
          <span>{price(level.low)}{level.low !== level.high ? ` – ${price(level.high)}` : ''}</span>
          <div className="profile-track" aria-label={`Alış ${price(level.buy)}, satış ${price(level.sell)}`}>
            <i style={{ width: `${level.buy / max * 100}%` }} /><i style={{ width: `${level.sell / max * 100}%` }} />
          </div><span>{amount(level.buy + level.sell)}</span>
        </div>)}
      </div> : <div className="table-scroll tape"><table>
        <thead><tr><th>Son 30 toplu işlem</th><th>Agresör</th><th>Fiyat (USDT)</th><th>Miktar</th></tr></thead>
        <tbody>{request.data!.trades.slice(-30).reverse().map((trade, index) => <tr key={`${trade.time}:${index}`}>
          <td>{timestamp(trade.time, true)}</td><td className={trade.side === 'buy' ? 'positive' : 'negative'}>{trade.side === 'buy' ? 'Alış' : 'Satış'}</td>
          <td>{price(trade.price)}</td><td>{price(trade.amount)}</td>
        </tr>)}</tbody>
      </table></div>}
    </>}
  </div>;
}
