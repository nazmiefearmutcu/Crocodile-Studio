import { useEffect, useMemo, useState } from 'react';
import { ArrowDownUp, ArrowUpRight, Search, Star } from 'lucide-react';
import { categories, type Category } from './categories';
import { amount, percent, price, shortSymbol, timestamp, tone, useRequest } from './data';
import { TickerIcon } from './TickerIcon';

export { categories, type Category };
const ASSET_PAGE_SIZE = 100;
type AssetRow = {
  id: string; label: string; name?: string; exchange: string; kind: string; currency?: string | null;
  price?: number | null; change?: number | null; volume?: number | null; delaySeconds?: number | null; source: string;
  chartSymbol?: string; asOf?: number | null; unit?: string; changeUnit?: string;
  strike?: number; expiry?: number; right?: string; bid?: number; ask?: number;
};

export function Assets({ category, watch = [], onPin, onOpen }: {
  category: Exclude<Category, 'crypto' | 'archive'>;
  watch?: string[];
  onPin?: (symbol: string) => void;
  onOpen: (symbol: string) => void;
}) {
  const request = useRequest<{ rows: AssetRow[]; observedAt: number }>(`/api/assets?kind=${category}`, 120000);
  const [search, setSearch] = useState('');
  const [market, setMarket] = useState('');
  const [sortBy, setSortBy] = useState<'volume' | 'change' | 'price'>('volume');
  const [descending, setDescending] = useState(true);
  const [limit, setLimit] = useState(ASSET_PAGE_SIZE);
  useEffect(() => { setLimit(ASSET_PAGE_SIZE); }, [category, search, market]);
  const label = categories.find(item => item[0] === category)?.[1];
  const rows = request.data?.rows ?? [];
  const sources = [...new Set(rows.map(row => row.exchange))];
  const term = search.trim().toLowerCase();
  const hasVolume = category !== 'options' && rows.some(r => r.volume != null);

  const matching = useMemo(() => {
    const filtered = rows.filter(row => (!market || row.exchange === market)
      && (!term || `${row.label} ${row.id} ${row.name ?? ''}`.toLowerCase().includes(term)));
    if (category === 'options') return filtered;
    const dir = descending ? -1 : 1;
    return filtered.sort((a, b) => {
      const av = (a[sortBy] ?? -Infinity) as number;
      const bv = (b[sortBy] ?? -Infinity) as number;
      if (av === bv) return 0;
      return dir * (av - bv);
    });
  }, [rows, market, term, category, sortBy, descending]);

  const topVolume = Math.max(1, ...matching.slice(0, 10).map(r => r.volume ?? 0));
  const shown = matching.slice(0, limit);
  const toggleSort = (col: 'volume' | 'change' | 'price') => {
    if (sortBy === col) setDescending(d => !d);
    else { setSortBy(col); setDescending(true); }
  };

  return <section className="analysis-page market-scanner">
    <div className="page-title"><div><h1>{label}</h1>
      <p>{category === 'options' ? 'BTC opsiyon zinciri' : 'Hacme göre sıralı son sağlayıcı verileri'}</p></div></div>
    <div className="table-controls">
      <label className="search-field"><Search size={17} /><input aria-label="Varlık filtrele" placeholder="Sembol filtrele" value={search} onChange={event => setSearch(event.target.value)} /></label>
      {sources.length > 1 && <select aria-label="Piyasayı filtrele" value={market} onChange={event => setMarket(event.target.value)}>
        <option value="">Tüm piyasalar</option>{sources.map(source => <option key={source}>{source}</option>)}
      </select>}
      <span className="result-count">{matching.length} sonuç</span>
    </div>
    {request.loading && <div className="empty"><span className="spinner" /> Veriler okunuyor…</div>}
    {request.error && <div className="inline-error" role="alert">{request.error} <button className="text-button" onClick={request.retry}>Tekrar dene</button></div>}
    {!request.loading && !matching.length && !request.error && <div className="empty">Görüntülenecek kayıt bulunamadı.</div>}
    {!!matching.length && <><div className="table-scroll"><table>
      <thead><tr><th>Sembol</th><th>Piyasa</th>
        <th><button type="button" onClick={() => toggleSort('price')}>{category === 'bonds' ? 'Getiri' : 'Son'}<ArrowDownUp size={13} /></button></th>
        {category === 'options' ? <><th>Kullanım fiyatı</th><th>Alış</th><th>Satış</th></> : <>
          <th><button type="button" onClick={() => toggleSort('change')}>Değişim<ArrowDownUp size={13} /></button></th>
          {hasVolume && <th><button type="button" onClick={() => toggleSort('volume')}>Hacim<ArrowDownUp size={13} /></button></th>}
        </>}
        <th>Veri</th>{onPin && <th>Favori</th>}</tr></thead>
      <tbody>{shown.map(row => {
        const ticker = row.label || shortSymbol(row.chartSymbol ?? row.id);
        const symId = row.chartSymbol ?? row.id;
        const volPct = row.volume ? Math.min(100, Math.round((row.volume / topVolume) * 100)) : 0;
        return <tr key={row.id}>
          <td>{row.chartSymbol ? <button className="table-symbol" title={row.name ?? row.label} onClick={() => onOpen(row.chartSymbol!)}>
            <TickerIcon symbol={symId} kind={row.kind} size={22} /><span>{ticker}</span><ArrowUpRight size={14} /></button>
            : <span className="table-symbol"><TickerIcon symbol={symId} kind={row.kind} size={22} /><span>{ticker}</span></span>}</td>
          <td><span className="symbol-exchange-pill">{row.exchange}</span></td>
          <td className="num-strong">{price(row.price)} {row.unit ?? row.currency}</td>
          {category === 'options' ? <><td>{price(row.strike)}</td><td>{price(row.bid)}</td><td>{price(row.ask)}</td></>
            : <>
              <td><span className={`scanner-chg ${tone(row.change)}`}>{row.changeUnit === 'pp' ? `${price(row.change)} yp` : percent(row.change)}</span></td>
              {hasVolume && <td className="vol-cell"><div className="vol-cell-wrap"><i style={{ width: `${volPct}%` }} /><span>{amount(row.volume)}</span></div></td>}
            </>}
          <td title={row.source}>{row.delaySeconds ? `${Math.ceil(row.delaySeconds / 60)} dk gecikmeli` : row.asOf ? timestamp(row.asOf) : row.source}</td>
          {onPin && <td><button className={watch.includes(symId) ? 'tool starred' : 'tool'} onClick={() => onPin(symId)}
            aria-label={`${ticker} favori`} aria-pressed={watch.includes(symId)}><Star size={16} /></button></td>}
        </tr>;
      })}</tbody>
    </table></div>
    {matching.length > limit && <button className="quiet-button more" onClick={() => setLimit(value => value + ASSET_PAGE_SIZE)}>Daha fazla göster</button>}
    </>}
  </section>;
}
