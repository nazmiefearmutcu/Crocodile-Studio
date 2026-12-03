import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Activity, Bell, Check, CirclePause, CirclePlay, Plus, Trash2, X } from 'lucide-react';
import {
  alertFields, alertOperators, intervals, intervalLabel, price, shortSymbol, stockIntervals, timestamp, useRequest, writeRequest,
  type AlertField, type AlertOperator, type AlertState, type Interval, type Mode, type Overview,
  type SymbolInfo, type TechnicalCondition,
} from './data';

type ConditionDraft = { field: AlertField; operator: AlertOperator; target: string; kind: 'number' | 'study' };
const fresh = (): ConditionDraft => ({ field: 'close', operator: 'cross-up', target: '', kind: 'number' });
const fieldOptions = Object.entries(alertFields).map(([field, label]) => <option key={field} value={field}>{label}</option>);
const operatorOptions = Object.entries(alertOperators).map(([operator, label]) => <option key={operator} value={operator}>{label}</option>);

function conditionText(condition: TechnicalCondition) {
  const target = typeof condition.target === 'number' ? price(condition.target) : alertFields[condition.target];
  const field = condition.field === 'close' ? 'Kapanış fiyatı' : alertFields[condition.field];
  const predicate: Record<TechnicalCondition['operator'], string> = {
    'cross-up': `${target} değerini aşarsa`,
    'cross-down': `${target} değerinin altına inerse`,
    gt: `${target} değerinden büyükse`,
    ge: `en az ${target} olursa`,
    lt: `${target} değerinden küçükse`,
    le: `en çok ${target} olursa`,
  };
  return `${field} ${predicate[condition.operator]}`;
}

export function TechnicalAlerts({ state, error, overview, selection, refresh, quick }: {
  state?: AlertState; error?: string; overview?: Overview;
  selection: { mode: Mode; symbol: string; interval: Interval }; refresh: () => void; quick?: () => void;
}) {
  const { mode } = selection;
  const [symbol, setSymbol] = useState(selection.symbol);
  const availableIntervals = mode === 'stock' ? stockIntervals : intervals;
  const [interval, setInterval] = useState(availableIntervals.includes(selection.interval) ? selection.interval : '1d');
  const [name, setName] = useState('');
  const [repeat, setRepeat] = useState(false);
  const [match, setMatch] = useState<'all' | 'any'>('all');
  const [conditions, setConditions] = useState<ConditionDraft[]>([fresh()]);
  const [feedback, setFeedback] = useState<{ text: string; failed: boolean }>();
  const [sending, setSending] = useState(false);
  const [eventsLimit, setEventsLimit] = useState(50);
  const mutationAbort = useRef<AbortController | null>(null);
  useEffect(() => () => mutationAbort.current?.abort(), []);
  const archive = useRequest<{ symbols: SymbolInfo[] }>(mode !== 'live' ? `/api/symbols?mode=${mode}` : null);
  const options = mode === 'live' ? overview?.rows ?? [] : archive.data?.symbols ?? [];
  const enabled = state?.rules.filter(rule => rule.enabled).length ?? 0;
  const validSymbol = symbol.length > 0 && (mode !== 'live' || symbol.startsWith('binance:'));
  const canSubmit = Boolean(state && name.trim() && validSymbol && conditions.every(condition =>
    condition.kind === 'study' || (!!condition.target.trim() && Number.isFinite(Number(condition.target)))));

  function setCondition(index: number, next: Partial<ConditionDraft>) {
    setConditions(items => items.map((item, offset) => index === offset ? { ...item, ...next } : item));
  }

  async function mutate(action: (signal: AbortSignal) => Promise<unknown>, message: string) {
    mutationAbort.current?.abort();
    const controller = new AbortController();
    mutationAbort.current = controller;
    setSending(true);
    setFeedback(undefined);
    try {
      await action(controller.signal);
      if (controller.signal.aborted) return false;
      refresh();
      setFeedback({ text: message, failed: false });
      return true;
    } catch (failure) {
      if (controller.signal.aborted) return false;
      setFeedback({ text: failure instanceof Error ? failure.message : 'İşlem tamamlanamadı.', failed: true });
      return false;
    } finally {
      if (mutationAbort.current === controller) {
        mutationAbort.current = null;
        setSending(false);
      }
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit || sending) return;
    const body = { name, symbol, interval, mode, repeat, match, conditions: conditions.map(condition => ({
      field: condition.field, operator: condition.operator,
      target: condition.kind === 'study' ? condition.target : Number(condition.target),
    })) };
    if (await mutate(signal => writeRequest('/api/alerts', 'POST', body, signal), 'Alarm kaydedildi.')) setName('');
  }

  return <section className="analysis-page alert-workbench">
    <div className="page-title">
      <div><h1>Alarmlar</h1><div className="monitor-tag"><Activity size={16} /><span>{state?.monitor.lastCycleAt ? 'Alarmlar izleniyor' : 'İzleme başlatılıyor…'}</span></div></div>
      {quick && <button className="accent-button" onClick={quick}><Bell size={16} /> Fiyat alarmı</button>}
    </div>
    <div className="market-metrics">
      <div><span>Etkin alarm</span><strong>{state ? enabled : '—'}</strong></div>
      <div><span>Kayıtlı alarm</span><strong>{state?.rules.length ?? '—'}</strong></div>
      <div><span>Tetiklenme sayısı</span><strong>{state?.events.length ?? '—'}</strong></div>
      <div><span>Son kontrol</span><strong>{timestamp(state?.monitor.lastCycleAt, true)}</strong></div>
    </div>
    {error && <div className="inline-error" role="alert">{error} <button className="text-button" onClick={refresh}>Tekrar dene</button></div>}
    <div className="alert-grid">
      <details className="advanced-alert">
      <summary>Göstergelerle alarm kur</summary>
      <form className="alert-composer" onSubmit={save}>
        <h2>Alarm oluştur</h2>
        <label className="alert-form-item">Ad <input placeholder="Örn. BTC momentum" maxLength={70} value={name} onChange={event => setName(event.target.value)} required /></label>
        <div className="alert-form-grid">
          <label className="alert-form-item">Sembol <select value={symbol} onChange={event => setSymbol(event.target.value)}>
            {!symbol && <option value="">Sembol seç</option>}
            {symbol && !options.some(item => item.id === symbol) && <option value={symbol}>{shortSymbol(symbol)}</option>}
            {options.map(item => <option key={item.id} value={item.id}>{shortSymbol(item.id)}</option>)}
          </select></label>
          <label className="alert-form-item">Aralık <select aria-label="Alarm aralığı" value={interval} onChange={event => setInterval(event.target.value as Interval)}>
            {availableIntervals.map(value => <option value={value} key={value}>{intervalLabel[value]}</option>)}
          </select></label>
        </div>
        <div className="alert-condition-title"><h3>Koşullar</h3><select aria-label="Koşul birleştirme" value={match} onChange={event => setMatch(event.target.value as 'all' | 'any')} disabled={conditions.length === 1}>
          <option value="all">Tümü sağlansın</option><option value="any">En az biri sağlansın</option>
        </select></div>
        {conditions.map((condition, index) =>
          <fieldset className="alert-condition" key={index}>
            <legend>Koşul {index + 1}</legend>
            <div><select aria-label={`Koşul ${index + 1} göstergesi`} value={condition.field} onChange={event => setCondition(index, { field: event.target.value as AlertField })}>{fieldOptions}</select>
              <select aria-label={`Koşul ${index + 1} karşılaştırması`} value={condition.operator} onChange={event => setCondition(index, { operator: event.target.value as AlertOperator })}>{operatorOptions}</select>
              <button className="tool" type="button" aria-label={`Koşul ${index + 1} sil`} disabled={conditions.length === 1}
                onClick={() => setConditions(items => items.filter((_, offset) => offset !== index))}><X size={15} /></button></div>
            <div><select aria-label={`Koşul ${index + 1} hedef türü`} value={condition.kind} onChange={event => {
              const kind = event.target.value as ConditionDraft['kind'];
              setCondition(index, { kind, target: kind === 'study' ? 'ema20' : '' });
            }}><option value="number">Sabit değer</option><option value="study">Gösterge</option></select>
            {condition.kind === 'number'
              ? <input type="number" step="any" aria-label={`Koşul ${index + 1} değeri`} placeholder="Eşik" value={condition.target} onChange={event => setCondition(index, { target: event.target.value })} />
              : <select aria-label={`Koşul ${index + 1} hedef göstergesi`} value={condition.target} onChange={event => setCondition(index, { target: event.target.value })}>{fieldOptions}</select>}</div>
          </fieldset>)}
        <button className="quiet-button add-condition" type="button" disabled={conditions.length >= 5} onClick={() => setConditions(items => [...items, fresh()])}><Plus size={16} /> Koşul ekle</button>
        <label className="alert-repeat"><input type="checkbox" checked={repeat} onChange={event => setRepeat(event.target.checked)} /> Koşul yeniden gerçekleştiğinde uyar</label>
        <button className="accent-button" type="submit" disabled={!canSubmit || sending}><Bell size={16} /> Alarmı kaydet</button>
        {feedback && <p role={feedback.failed ? 'alert' : 'status'} className={feedback.failed ? 'negative' : 'positive'}>{feedback.text}</p>}
      </form>
      </details>
      <div className="alert-inspector">
        <div className="alert-list">
          <h2>Kayıtlı alarmlar</h2>
          {state?.rules.length ? state.rules.map(rule => <article className="rule" key={rule.id}>
            <div className="rule-header"><div><h3>{rule.name}</h3><p>{shortSymbol(rule.symbol)} · {intervalLabel[rule.interval]}</p></div>
            <span className={rule.enabled ? 'positive' : 'muted'}>{rule.enabled ? 'Etkin' : 'Duraklatıldı'}</span>
            <button className="tool" disabled={sending} aria-label={`${rule.name} ${rule.enabled ? 'duraklat' : 'etkinleştir'}`} onClick={() => void mutate(
              signal => writeRequest(`/api/alerts/${encodeURIComponent(rule.id)}`, 'PATCH', { enabled: !rule.enabled }, signal),
              rule.enabled ? 'Alarm duraklatıldı.' : 'Alarm etkinleştirildi.',
            )}>{rule.enabled ? <CirclePause size={18} /> : <CirclePlay size={18} />}</button>
            <button className="tool" disabled={sending} aria-label={`${rule.name} sil`} onClick={() => void mutate(signal => writeRequest(`/api/alerts/${encodeURIComponent(rule.id)}`, 'DELETE', undefined, signal), 'Alarm silindi.')}><Trash2 size={16} /></button></div>
            <ul>{rule.conditions.map((condition, index) => <li key={index}>{conditionText(condition)}</li>)}</ul>
            <p className="rule-meta">{rule.conditions.length > 1 ? rule.match === 'all' ? 'Tüm koşullar · ' : 'En az bir koşul · ' : ''}{rule.repeat ? 'Yinelenen alarm' : 'Tek seferlik alarm'} · Son kontrol {timestamp(rule.checkedAt, true)}</p>
            {rule.error && <p className="negative">{rule.error}</p>}
          </article>) : <div className="empty">{state ? 'Kayıtlı alarm yok.' : 'Alarmlar yükleniyor…'}</div>}
        </div>
        <div className="alert-events">
          <h2>Tetiklenme geçmişi</h2>
          {state?.events.length ? <>
            {state.events.slice(0, eventsLimit).map(event => <details className="alert-event" key={event.id}>
              <summary><Check size={15} className="positive" /><strong>{event.name}</strong><span>{shortSymbol(event.symbol)}</span><time>{timestamp(event.observedAt)}</time></summary>
              <p>Mum {timestamp(event.barTime)} · Kapanış fiyatı {price(event.close)}</p>
              {event.conditions.map((condition, index) => <p key={index}>{alertFields[condition.field]} {price(condition.value)} · {alertOperators[condition.operator]} {price(condition.target)} · {condition.matched === null ? 'veri yok' : condition.matched ? 'sağlandı' : 'sağlanmadı'}</p>)}
            </details>)}
            {state.events.length > eventsLimit && <button type="button" className="quiet-button more" onClick={() => setEventsLimit(value => value + 50)}>Daha fazla göster</button>}
          </> : <p className="muted">Henüz tetiklenen alarm yok.</p>}
        </div>
      </div>
    </div>
    <p className="strategy-note">Crocodile çalıştığı sürece tarayıcı kapalıyken de alarmlar izlenir. Bağlantı geri geldiğinde son 240 mum kontrol edilir.</p>
  </section>;
}
