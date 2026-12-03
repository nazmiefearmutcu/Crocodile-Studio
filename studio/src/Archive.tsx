import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Database, Upload } from 'lucide-react';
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
type BistImport = {
  symbol: string; importedDays: number; skippedDays: number; matchedTrades: number;
  firstDate: string | null; lastDate: string | null;
};

export function Archive({ bistSymbol, onOpenBist }: { bistSymbol?: string; onOpenBist: (symbol: string) => void }) {
  const catalog = useRequest<ArchiveData>('/api/archive', 30000);
  const [selected, setSelected] = useState('');
  const [ticker, setTicker] = useState(bistSymbol?.replace(/@XIST$/, '') ?? '');
  const [tradebook, setTradebook] = useState<File>();
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string>();
  const [importResult, setImportResult] = useState<BistImport>();
  const uploadAbort = useRef<AbortController | null>(null);
  useEffect(() => () => { uploadAbort.current?.abort(); }, []);
  const channel = selected || catalog.data?.channels.find(item => item.available)?.id || '';
  const data = useRequest<ArchiveData>(channel ? `/api/archive?channel=${encodeURIComponent(channel)}` : null, 30000);
  const available = catalog.data?.channels.some(item => item.id === channel && item.available);

  async function importTradebook(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tradebook || importing) return;
    uploadAbort.current?.abort();
    const controller = new AbortController();
    uploadAbort.current = controller;
    setImporting(true);
    setImportError(undefined);
    setImportResult(undefined);
    try {
      const query = new URLSearchParams({ symbol: ticker.trim().toUpperCase(), filename: tradebook.name });
      const response = await fetch(`/api/volume-delta/import-bist?${query}`, {
        method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: tradebook, signal: controller.signal,
      });
      const result = await response.json().catch(() => undefined);
      if (controller.signal.aborted) return;
      if (!response.ok || !result) throw new Error(result?.error?.message ?? 'İşlem defteri içe aktarılamadı.');
      setImportResult(result as BistImport);
    } catch (error) {
      if (!controller.signal.aborted) {
        setImportError(error instanceof Error ? error.message : 'İşlem defteri içe aktarılamadı.');
      }
    } finally {
      if (uploadAbort.current === controller) {
        uploadAbort.current = null;
        setImporting(false);
      }
    }
  }

  return <section className="analysis-page archive-browser">
    <div className="page-title"><div><h1>Crocodile arşivi</h1><p>Arşive kaydedilen en yeni kayıtlar</p></div><Database size={22} /></div>
    <form className="bist-import" onSubmit={importTradebook} aria-label="BIST işlem defteri içe aktar">
      <h2>BIST işlem defteri</h2>
      <p className="muted">Günlük hacim deltası için DataStore’un aylık işlem defteri dosyasını seç.</p>
      <div className="bist-import-controls">
        <label className="alert-form-item">Hisse kodu<input value={ticker} maxLength={12} placeholder="THYAO" required disabled={importing}
          onChange={event => setTicker(event.target.value.toUpperCase())} /></label>
        <label className="alert-form-item">İşlem defteri dosyası<input type="file" accept=".zip,.csv" required disabled={importing}
          onChange={event => setTradebook(event.target.files?.[0])} /></label>
        <button type="submit" className="accent-button" disabled={importing || !ticker.trim() || !tradebook}><Upload size={15} /> İçe aktar</button>
      </div>
      {importing && <p role="status" className="muted">İşlem defteri okunuyor…</p>}
      {importError && <p role="alert" className="negative">{importError}</p>}
      {importResult && <div className="bist-import-result">
        <p role="status">{shortSymbol(importResult.symbol)} · {importResult.importedDays} gün aktarıldı
          {importResult.skippedDays > 0 ? ` · ${importResult.skippedDays} günün işlem yönü doğrulanamadı` : ''}</p>
        {importResult.firstDate && importResult.lastDate && <p className="muted">
          {importResult.firstDate.split('-').reverse().join('.')} – {importResult.lastDate.split('-').reverse().join('.')}
        </p>}
        {importResult.importedDays > 0 && <button type="button" className="quiet-button" onClick={() => onOpenBist(importResult.symbol)}>Günlük grafikte aç</button>}
      </div>}
    </form>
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
    {(catalog.error || data.error) && <div className="inline-error" role="alert">
      {catalog.error || data.error}{' '}
      <button type="button" className="text-button" onClick={() => { if (catalog.error) catalog.retry(); if (data.error) data.retry(); }}>Tekrar dene</button>
    </div>}
    {(catalog.loading || data.loading) && <div className="empty"><span className="spinner" /> Arşiv okunuyor…</div>}
    {!catalog.loading && !data.loading && !catalog.error && !data.error && !data.data?.rows.length &&
      <div className="empty">{available ? 'Bu sınıfta okunabilir kayıt yok.' : 'Bu arşivde seçilen sınıfa ait kayıt yok.'}</div>}
    {data.data?.rows.map((row, index) => {
      const rowKey = `${channel}:${String(row.symbol ?? '')}:${String(row.local_ts ?? row.ts ?? index)}`;
      return <ArchiveRecord key={rowKey} row={row} fallbackTitle={names[channel]} />;
    })}
  </section>;
}

function ArchiveRecord({ row, fallbackTitle }: { row: Record<string, unknown>; fallbackTitle: string }) {
  const [open, setOpen] = useState(false);
  return <details className="archive-record" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><strong>{typeof row.symbol === 'string' ? shortSymbol(row.symbol) : fallbackTitle}</strong>
      <time>{timestamp(Number(row.local_ts ?? row.ts) / 1e9)}</time></summary>
    {open && <pre>{JSON.stringify(row, null, 2)}</pre>}
  </details>;
}
