import { useState } from 'react';
import { Database } from 'lucide-react';
import { shortSymbol, timestamp, useRequest } from './data';

const names: Record<string, string> = {
  ohlcv: 'Mumlar (OHLCV)', bar: 'Seans barları', trade: 'İşlemler', quote: 'Kotasyonlar',
  book_snapshot: 'Emir defteri', book_delta: 'Emir defteri değişimleri', book_ticker: 'En iyi alış ve satış',
  depth: 'Derinlik profili', derivative_ticker: 'Türev fiyatları', options_chain: 'Opsiyon zinciri',
  option_quote: 'Opsiyon kotasyonları', funding: 'Fonlama oranı', open_interest: 'Açık pozisyon',
  liquidation: 'Likidasyon', auction: 'Açılış ve kapanış ihaleleri', trading_status: 'İşlem durumu',
  instrument: 'Enstrüman bilgileri', corp_action: 'Şirket işlemleri', fundamental: 'Temel veriler',
  insider: 'İçeriden işlemler', holding_13f: 'Kurumsal portföyler (13F)', short_interest: 'Açığa satış pozisyonu',
  short_volume: 'Açığa satış hacmi', filing: 'Resmî bildirimler', index_value: 'Endeks değerleri',
  macro_series: 'Makroekonomik seriler', farcaster_correlation: 'Farcaster korelasyonu',
  reserve_data_updated: 'Zincir üstü rezervler', liquidation_call: 'Zincir üstü likidasyon',
  limit_order_fill: 'Zincir üstü emir gerçekleşmeleri', balance_correction: 'Bakiye düzeltmeleri',
  por_update: 'Rezerv kanıtı',
};

type ArchiveData = { channels: { id: string; available: boolean }[]; rows: Record<string, unknown>[] };

export function Archive() {
  const catalog = useRequest<ArchiveData>('/api/archive', 30000);
  const [selected, setSelected] = useState('');
  const channel = selected || catalog.data?.channels.find(item => item.available)?.id || '';
  const data = useRequest<ArchiveData>(channel ? `/api/archive?channel=${encodeURIComponent(channel)}` : null, 30000);
  const available = catalog.data?.channels.some(item => item.id === channel && item.available);
  return <section className="analysis-page archive-browser">
    <div className="page-title"><div><h1>Crocodile arşivi</h1><p>Arşive kaydedilen en yeni kayıtlar</p></div><Database size={22} /></div>
    <div className="table-controls">
      <label className="alert-form-item">Veri sınıfı
        <select value={channel} onChange={event => setSelected(event.target.value)}>
          <option value="" disabled>Veri sınıfı seç</option>
          {catalog.data?.channels.map(item => <option key={item.id} value={item.id}>
            {names[item.id] ?? item.id}{item.available ? '' : ' · kayıt yok'}
          </option>)}
        </select>
      </label>
    </div>
    {(catalog.error || data.error) && <div className="inline-error" role="alert">{catalog.error || data.error}</div>}
    {(catalog.loading || data.loading) && <div className="empty"><span className="spinner" /> Arşiv okunuyor…</div>}
    {!catalog.loading && !data.loading && !catalog.error && !data.error && !data.data?.rows.length &&
      <div className="empty">{available ? 'Bu sınıfta okunabilir kayıt yok.' : 'Bu arşivde seçilen sınıfa ait kayıt yok.'}</div>}
    {data.data?.rows.map((row, index) =>
      <details className="archive-record" key={index}>
        <summary><strong>{typeof row.symbol === 'string' ? shortSymbol(row.symbol) : names[channel]}</strong>
          <time>{timestamp(Number(row.local_ts ?? row.ts) / 1e9)}</time></summary>
        <pre>{JSON.stringify(row, null, 2)}</pre>
      </details>)}
  </section>;
}
