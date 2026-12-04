import { useEffect, useMemo, useState } from 'react';
import { ArrowDownUp, ArrowUpRight, Grid2X2, List, Search, Star } from 'lucide-react';
import { amount, percent, price, shortSymbol, tone, type Overview } from './data';
import { MarketHeatmap } from './MarketHeatmap';
import { TickerIcon } from './TickerIcon';

type Props = {
  overview?: Overview;
  error?: string;
  retry?: () => void;
  onOpen: (symbol: string) => void;
  onPin: (symbol: string) => void;
  watch: string[];
};
type Sort = 'quoteVolume' | 'change' | 'price';
const HEATMAP_LIMIT = 60;
const STABLECOIN_BASES = new Set([
  'AEUR', 'BUSD', 'DAI', 'EURC', 'EURI', 'FDUSD', 'FRXUSD', 'PYUSD', 'RLUSD', 'TUSD', 'U',
  'USD1', 'USDC', 'USDD', 'USDE', 'USDP', 'USDS', 'USDT', 'UST', 'USTC', 'XUSD',
]);

export function Market({ overview, error, retry, onOpen, onPin, watch }: Props) {
  const [filter, setFilter] = useState('');
  const [movement, setMovement] = useState('all');
  const [minimum, setMinimum] = useState('');
  const [sort, setSort] = useState<Sort>('quoteVolume');
  const [descending, setDescending] = useState(true);
  const [view, setView] = useState<'table' | 'map'>('table');
  const [limit, setLimit] = useState(50);
  useEffect(() => { setLimit(50); }, [filter, minimum, movement, sort, descending, view]);
  const aggregate = useMemo(() => (overview?.rows ?? [])
    .filter(row => !STABLECOIN_BASES.has(row.label.split('/', 1)[0])), [overview]);
  const rows = useMemo(() => {
    const query = filter.trim().toLowerCase();
    const column = view === 'map' ? 'quoteVolume' : sort;
    const direction = view === 'map' || descending ? -1 : 1;
    return aggregate
      .filter(row => row.quoteVolume >= (Number(minimum) || 0)
        && (movement === 'all' || (movement === 'up' && row.change > 0) || (movement === 'down' && row.change < 0))
        && (!query || row.label.toLowerCase().includes(query) || row.id.toLowerCase().includes(query)))
      .sort((a, b) => direction * (a[column] - b[column]));
  }, [aggregate, filter, minimum, movement, descending, sort, view]);
  const advancing = aggregate.filter(row => row.change > 0).length;
  const declining = aggregate.filter(row => row.change < 0).length;
  const topVolume = Math.max(1, ...rows.slice(0, 10).map(r => r.quoteVolume));

  function sortBy(column: Sort) {
    if (sort === column) setDescending(value => !value);
    else { setSort(column); setDescending(true); }
  }
  return <section className="analysis-page market-scanner">
    <div className="page-title">
      <div><h1>Piyasa tarayıcısı</h1><p>Binance Spot · Hacme göre sıralı USDT pariteleri · Sabit coinler hariç</p></div>
      <div className="segmented" aria-label="Görünüm">
        <button className={view === 'table' ? 'selected' : ''} onClick={() => setView('table')}><List size={16} /> Liste</button>
        <button className={view === 'map' ? 'selected' : ''} onClick={() => setView('map')}><Grid2X2 size={16} /> Isı haritası</button>
      </div>
    </div>
    <div className="market-metrics">
      <div><span>Pariteler</span><strong>{overview ? aggregate.length : '—'}</strong></div>
      <div><span>Yükselen</span><strong className="positive">{overview ? advancing : '—'}</strong></div>
      <div><span>Düşen</span><strong className="negative">{overview ? declining : '—'}</strong></div>
      <div><span>İşlem hacmi</span><strong>{overview ? amount(aggregate.reduce((sum, row) => sum + row.quoteVolume, 0)) : '—'} <small>USDT</small></strong></div>
    </div>
    <div className="table-controls">
      <label className="search-field"><Search size={17} /><input aria-label="Parite filtrele" placeholder="Parite filtrele" value={filter} onChange={event => setFilter(event.target.value)} /></label>
      <select aria-label="Fiyat yönü" value={movement} onChange={event => setMovement(event.target.value)}><option value="all">Tüm yönler</option><option value="up">Yükselenler</option><option value="down">Düşenler</option></select>
      <label className="inline-label">Asgari hacim <input aria-label="Asgari 24 saatlik hacim" type="number" min={0} placeholder="USDT" value={minimum} onChange={event => setMinimum(event.target.value)} /></label>
      <span className="result-count">{view === 'map' && rows.length > HEATMAP_LIMIT ? `${HEATMAP_LIMIT} / ${rows.length} parite` : `${rows.length} sonuç`}</span>
    </div>
    {error && <div className="inline-error" role="alert">{error} {retry && <button className="text-button" onClick={retry}>Tekrar dene</button>}</div>}
    {!overview && !error ? <div className="empty">Piyasa verisi alınıyor…</div> : null}
    {overview && !rows.length ? <div className="empty">Bu filtrelerle eşleşen parite bulunamadı.</div> : null}
    {view === 'map' && rows.length > 0 && <MarketHeatmap rows={rows.slice(0, HEATMAP_LIMIT)} onOpen={onOpen} />}
    {view === 'table' && rows.length > 0 && <>
      <div className="table-scroll"><table>
        <thead><tr><th>Parite</th>
          {([['price', 'Fiyat'], ['change', '24 sa değişim'], ['quoteVolume', '24 sa hacim']] as const).map(([column, label]) =>
            <th key={column} aria-sort={sort === column ? descending ? 'descending' : 'ascending' : 'none'}>
              <button onClick={() => sortBy(column)}>{label}<ArrowDownUp size={13} /></button>
            </th>)}
          <th>Favori</th>
        </tr></thead>
        <tbody>{rows.slice(0, limit).map(row => {
          const volPct = Math.min(100, Math.round((row.quoteVolume / topVolume) * 100));
          return <tr key={row.id}>
            <td><button className="table-symbol" onClick={() => onOpen(row.id)}>
              <TickerIcon symbol={row.id} kind={row.kind} size={22} />
              <span>{shortSymbol(row.id)}</span><ArrowUpRight size={13} />
            </button></td>
            <td className="num-strong">{price(row.price)}</td>
            <td><span className={`scanner-chg ${tone(row.change)}`}>{percent(row.change)}</span></td>
            <td className="vol-cell">
              <div className="vol-cell-wrap"><i style={{ width: `${volPct}%` }} /><span>{amount(row.quoteVolume)}</span></div>
            </td>
            <td><button className={watch.includes(row.id) ? 'tool starred' : 'tool'} onClick={() => onPin(row.id)}
              aria-label={`${shortSymbol(row.id)} favori`} aria-pressed={watch.includes(row.id)}><Star size={16} /></button></td>
          </tr>;
        })}</tbody>
      </table></div>
      {rows.length > limit && <button className="quiet-button more" onClick={() => setLimit(value => value + 50)}>Daha fazla göster</button>}
    </>}
  </section>;
}
