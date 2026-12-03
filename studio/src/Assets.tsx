import { useEffect, useState } from 'react';
import { ArrowUpRight, Search } from 'lucide-react';
import { categories, type Category } from './categories';
import { percent, price, shortSymbol, timestamp, tone, useRequest } from './data';

export { categories, type Category };
const ASSET_PAGE_SIZE = 100;
type AssetRow = {
  id: string; label: string; exchange: string; kind: string; currency?: string | null;
  price?: number | null; change?: number | null; delaySeconds?: number | null; source: string;
  chartSymbol?: string; asOf?: number | null; unit?: string; changeUnit?: string;
  strike?: number; expiry?: number; right?: string; bid?: number; ask?: number;
};

export function Assets({ category, onOpen }: { category: Exclude<Category, 'crypto' | 'archive'>; onOpen: (symbol: string) => void }) {
  const request = useRequest<{ rows: AssetRow[]; observedAt: number }>(`/api/assets?kind=${category}`, 120000);
  const [search, setSearch] = useState('');
  const [market, setMarket] = useState('');
  const [limit, setLimit] = useState(ASSET_PAGE_SIZE);
  useEffect(() => { setLimit(ASSET_PAGE_SIZE); }, [category, search, market]);
  const label = categories.find(item => item[0] === category)?.[1];
  const rows = request.data?.rows ?? [];
  const sources = [...new Set(rows.map(row => row.exchange))];
  const term = search.trim().toLowerCase();
  const matching = rows.filter(row => (!market || row.exchange === market)
    && (!term || `${row.label} ${row.id}`.toLowerCase().includes(term)));
  const shown = matching.slice(0, limit);
  return <section className="analysis-page">
    <div className="page-title"><div><h1>{label}</h1>
      <p>{category === 'options' ? 'BTC opsiyon zinciri' : 'Son sağlayıcı verisi'}</p></div></div>
    <div className="table-controls">
      <label className="search-field"><Search size={17} /><input aria-label="Varlık filtrele" placeholder="Sembol filtrele" value={search} onChange={event => setSearch(event.target.value)} /></label>
      {sources.length > 1 && <select aria-label="Piyasayı filtrele" value={market} onChange={event => setMarket(event.target.value)}>
        <option value="">Tüm piyasalar</option>{sources.map(source => <option key={source}>{source}</option>)}
      </select>}
    </div>
    {request.loading && <div className="empty"><span className="spinner" /> Veriler okunuyor…</div>}
    {request.error && <div className="inline-error" role="alert">{request.error} <button className="text-button" onClick={request.retry}>Tekrar dene</button></div>}
    {!request.loading && !matching.length && !request.error && <div className="empty">Görüntülenecek kayıt bulunamadı.</div>}
    {!!matching.length && <><div className="table-scroll"><table>
      <thead><tr><th>Sembol</th><th>Piyasa</th><th>{category === 'bonds' ? 'Getiri' : 'Son'}</th>
        {category === 'options' ? <><th>Kullanım fiyatı</th><th>Alış</th><th>Satış</th></> : <th>Değişim</th>}
        <th>Veri</th></tr></thead>
      <tbody>{shown.map(row => {
        const ticker = row.label || shortSymbol(row.chartSymbol ?? row.id);
        return <tr key={row.id}>
          <td>{row.chartSymbol ? <button className="table-symbol" title={row.label} onClick={() => onOpen(row.chartSymbol!)}>{ticker}<ArrowUpRight size={14} /></button> : ticker}</td>
          <td>{row.exchange}</td><td>{price(row.price)} {row.unit ?? row.currency}</td>
          {category === 'options' ? <><td>{price(row.strike)}</td><td>{price(row.bid)}</td><td>{price(row.ask)}</td></>
          : <td className={tone(row.change)}>{row.changeUnit === 'pp' ? `${price(row.change)} yp` : percent(row.change)}</td>}
          <td title={row.source}>{row.delaySeconds ? `${Math.ceil(row.delaySeconds / 60)} dk gecikmeli` : row.asOf ? timestamp(row.asOf) : row.source}</td>
        </tr>;
      })}</tbody>
    </table></div>
    {matching.length > limit && <button className="quiet-button more" onClick={() => setLimit(value => value + ASSET_PAGE_SIZE)}>Daha fazla göster</button>}
    </>}
  </section>;
}
