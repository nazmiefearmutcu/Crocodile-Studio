import { useMemo, useState } from 'react';
import { ArrowDownUp, ArrowUpRight, Grid2X2, List, Search, Star } from 'lucide-react';
import { amount, percent, price, shortSymbol, tone, type MarketRow, type Overview } from './data';

type Props = {
  overview?: Overview;
  error?: string;
  onOpen: (symbol: string) => void;
  onPin: (symbol: string) => void;
  watch: string[];
};
type Sort = 'quoteVolume' | 'change' | 'price';

export function Market({ overview, error, onOpen, onPin, watch }: Props) {
  const [filter, setFilter] = useState('');
  const [movement, setMovement] = useState('all');
  const [minimum, setMinimum] = useState('');
  const [sort, setSort] = useState<Sort>('quoteVolume');
  const [descending, setDescending] = useState(true);
  const [view, setView] = useState<'table' | 'map'>('table');
  const [limit, setLimit] = useState(50);
  const rows = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return (overview?.rows ?? [])
      .filter(row => row.quoteVolume >= (Number(minimum) || 0)
        && (movement === 'all' || (movement === 'up' && row.change > 0) || (movement === 'down' && row.change < 0))
        && (!query || row.label.toLowerCase().includes(query) || row.id.toLowerCase().includes(query)))
      .sort((a, b) => descending ? b[sort] - a[sort] : a[sort] - b[sort]);
  }, [overview, filter, minimum, movement, descending, sort]);
  const aggregate = overview?.rows ?? [];
  const advancing = aggregate.filter(row => row.change > 0).length;
  const declining = aggregate.filter(row => row.change < 0).length;

  function sortBy(column: Sort) {
    if (sort === column) setDescending(value => !value);
    else { setSort(column); setDescending(true); }
  }
  function tileStyle(row: MarketRow) {
    const strength = .10 + Math.min(.65, Math.abs(row.change) / 18);
    const color = row.change > 0 ? '23, 126, 102' : row.change < 0 ? '158, 62, 83' : '76, 105, 141';
    return { backgroundColor: `rgba(${color}, ${strength})` };
  }
  return <section className="analysis-page">
    <div className="page-title">
      <div><h1>Piyasa tarayıcısı</h1><p>Binance spot · USDT pariteleri · 24 saatlik görünüm</p></div>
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
      <span className="result-count">{rows.length} sonuç</span>
    </div>
    {error && <div className="inline-error" role="alert">{error}</div>}
    {!overview && !error ? <div className="empty">Piyasa verisi alınıyor…</div> : null}
    {overview && !rows.length ? <div className="empty">Bu filtrelerle eşleşen parite bulunamadı.</div> : null}
    {view === 'map' && rows.length > 0 && <div className="heatmap">
      {rows.slice(0, 60).map(row => <button key={row.id} style={tileStyle(row)} onClick={() => onOpen(row.id)} className="heat-tile">
        <span>{shortSymbol(row.id).split('/')[0]}</span><strong className={tone(row.change)}>{percent(row.change)}</strong>
        <small>{amount(row.quoteVolume)} USDT</small>
      </button>)}
    </div>}
    {view === 'table' && rows.length > 0 && <>
      <div className="table-scroll"><table>
        <thead><tr><th>Parite</th>
          {([['price', 'Fiyat'], ['change', '24 sa değişim'], ['quoteVolume', '24 sa hacim']] as const).map(([column, label]) =>
            <th key={column} aria-sort={sort === column ? descending ? 'descending' : 'ascending' : 'none'}>
              <button onClick={() => sortBy(column)}>{label}<ArrowDownUp size={13} /></button>
            </th>)}
          <th>Favori</th>
        </tr></thead>
        <tbody>{rows.slice(0, limit).map(row =>
          <tr key={row.id}><td><button className="table-symbol" onClick={() => onOpen(row.id)}>{shortSymbol(row.id)}<ArrowUpRight size={13} /></button></td>
            <td>{price(row.price)}</td><td className={tone(row.change)}>{percent(row.change)}</td><td>{amount(row.quoteVolume)}</td>
            <td><button className={watch.includes(row.id) ? 'tool starred' : 'tool'} onClick={() => onPin(row.id)}
              aria-label={`${shortSymbol(row.id)} favori`} aria-pressed={watch.includes(row.id)}><Star size={16} /></button></td></tr>)}</tbody>
      </table></div>
      {rows.length > limit && <button className="quiet-button more" onClick={() => setLimit(value => value + 50)}>Daha fazla göster</button>}
    </>}
  </section>;
}
