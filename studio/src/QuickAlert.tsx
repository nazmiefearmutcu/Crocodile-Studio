import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDownRight, ArrowUpRight, Bell, X } from 'lucide-react';
import { price, shortSymbol, writeRequest, type Interval, type Mode } from './data';
import { ModalDialog } from './ModalDialog';

export type AlertIntent = { mode: Mode; symbol: string; interval: Interval; price?: number; marketPrice?: number; currency?: string | null };

const priceInput = new Intl.NumberFormat('tr-TR', { useGrouping: false, maximumSignificantDigits: 10 });
const closingPeriod: Record<Interval, string> = {
  '1s': 'Bir saniyelik', '1m': 'Bir dakikalık', '5m': 'Beş dakikalık',
  '15m': '15 dakikalık', '30m': '30 dakikalık', '1h': 'Saatlik',
  '4h': 'Dört saatlik', '1d': 'Günlük', '1w': 'Haftalık',
};

export function QuickAlert({ target, close, saved }: { target: AlertIntent; close: () => void; saved: () => void }) {
  const inFlight = useRef<AbortController | null>(null);
  const [manualDirection, setManualDirection] = useState<'up' | 'down'>();
  const [threshold, setThreshold] = useState(target.price != null ? priceInput.format(target.price) : '');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const input = threshold.trim();
  const value = Number(input.includes(',') ? input.replaceAll('.', '').replace(',', '.') : input);
  const valid = /^(?:\d+(?:[.,]\d+)?|\d{1,3}(?:\.\d{3})+,\d+)$/.test(input) && Number.isFinite(value) && value > 0;
  const direction = manualDirection ?? (target.marketPrice != null && value < target.marketPrice ? 'down' : 'up');
  const DirectionIcon = direction === 'up' ? ArrowUpRight : ArrowDownRight;
  const symbol = shortSymbol(target.symbol);
  const interval = target.mode === 'live' ? '1s' : target.interval;
  useEffect(() => () => { inFlight.current?.abort(); }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || sending) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setSending(true);
    try {
      await writeRequest('/api/alerts', 'POST', {
        name: `${symbol} · ${priceInput.format(value)} ${direction === 'up' ? 'üstü' : 'altı'}`,
        symbol: target.symbol, mode: target.mode, interval, repeat: false, match: 'all',
        conditions: [{ field: 'close', operator: direction === 'up' ? 'cross-up' : 'cross-down', target: value }],
      }, controller.signal);
      if (!controller.signal.aborted) saved();
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error ? failure.message : 'Alarm kaydedilemedi.');
      }
    } finally {
      if (inFlight.current === controller) {
        inFlight.current = null;
        setSending(false);
      }
    }
  }

  return <ModalDialog className="dialog quick-alert" ariaLabel="Fiyat alarmı" onClose={close}>
    <div className="dialog-title"><div><h2>{symbol} fiyat alarmı</h2>
      {target.marketPrice != null && <p>Son fiyat {price(target.marketPrice)} {target.currency}</p>}</div>
      <button type="button" className="tool" aria-label="Kapat" onClick={close}><X size={20} /></button></div>
    <form className="quick-alert-body" onSubmit={submit}>
      <label className="alert-form-item quick-price">Hedef fiyat
        <div><input type="text" autoFocus required maxLength={32} inputMode="decimal" placeholder="0,00"
          value={threshold} onFocus={event => event.currentTarget.select()}
          onChange={event => { setThreshold(event.target.value); setError(''); }} />
          {target.currency && <span>{target.currency}</span>}</div>
      </label>
      <div className="quick-direction">
        <DirectionIcon size={19} className={direction === 'up' ? 'positive' : 'negative'} />
        <select aria-label="Alarm yönü" value={manualDirection ?? ''} onChange={event => setManualDirection((event.target.value || undefined) as 'up' | 'down' | undefined)}>
          <option value="">Yönü otomatik seç</option>
          <option value="up">Fiyat bu seviyeyi aşarsa</option>
          <option value="down">Fiyat bu seviyenin altına inerse</option>
        </select>
      </div>
      {valid && <p className="quick-summary">{direction === 'up' ? 'Fiyat bu seviyeyi aştığında alarm tetiklenir.' : 'Fiyat bu seviyenin altına indiğinde alarm tetiklenir.'}</p>}
      <button className="accent-button" type="submit" disabled={sending || !valid}>
        <Bell size={16} /> {sending ? 'Kaydediliyor…' : 'Alarmı kur'}
      </button>
      <small className="muted">{closingPeriod[interval]} mumun kapanış fiyatı esas alınır.</small>
      {error && <p role="alert" className="negative">{error}</p>}
    </form>
  </ModalDialog>;
}
