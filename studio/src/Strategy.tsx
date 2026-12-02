import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowDownToLine, ArrowUpToLine, FlaskConical, Play, Plus, Settings2, X } from 'lucide-react';
import {
  alertFields, alertOperators, intervalLabel, intervals, parseLocalDateTime, seconds, shortSymbol, stockIntervals, writeRequest,
  type AlertField, type AlertOperator, type Interval, type Mode,
} from './data';
import { defaults, presetRules, recentPeriod, serializeRules, type DraftCondition, type DraftGroup, type Preset, type StrategyNumbers, type StrategyQuery, type StrategyReport } from './strategy-model';
import { StrategyResults } from './StrategyResults';

const fieldOptions = Object.entries(alertFields).map(([id, label]) => <option value={id} key={id}>{label}</option>);
const operations = Object.entries(alertOperators).map(([id, label]) => <option value={id} key={id}>{label}</option>);
const inputs = [
  { id: 'initialCapital', label: 'Başlangıç sermayesi', min: 1, max: 1e9, step: 'any' },
  { id: 'allocationPct', label: 'Pozisyon boyutu %', min: .01, max: 100, step: 'any' },
  { id: 'feePct', label: 'Komisyon %', min: 0, max: 10, step: 'any' },
  { id: 'slippagePct', label: 'Kayma %', min: 0, max: 10, step: 'any' },
  { id: 'stopPct', label: 'Zarar durdur %', min: 0, max: 99, step: 'any' },
  { id: 'takePct', label: 'Kâr al %', min: 0, max: 1000, step: 'any' },
  { id: 'maxBars', label: 'Tutma sınırı (bar)', min: 0, max: 15000, step: 1 },
] as const;

const guidedPresets = ['average', 'rsi', 'breakout'] as const;
const guidedLabels = {
  entry: {
    average: 'Yükseliş eğilimi başlarsa', rsi: 'RSI 30’u geçerse',
    breakout: 'Üst bant aşılırsa', level: 'Belirlediğim fiyata gelirse',
  },
  exit: {
    average: 'Düşüş eğilimi başlarsa', rsi: 'RSI 70’in altına inerse',
    breakout: 'Alt bant kırılırsa', level: 'Belirlediğim fiyata gelirse',
  },
};

function GuidedRule({ side, group, update }: { side: 'entry' | 'exit'; group: DraftGroup; update: (value: DraftGroup) => void }) {
  const first = group.conditions[0];
  const crossing = side === 'entry' ? 'cross-up' : 'cross-down';
  const isLevel = group.conditions.length === 1 && first.field === 'close' && first.kind === 'number'
    && (first.operator === 'cross-up' || first.operator === 'cross-down');
  const selected = isLevel ? 'level' : guidedPresets.find(name => JSON.stringify(presetRules(name)[side].conditions) === JSON.stringify(group.conditions)) ?? 'custom';
  const Icon = side === 'entry' ? ArrowDownToLine : ArrowUpToLine;
  return <div className={`guided-rule ${side}`}>
    <Icon size={19} />
    <label>{side === 'entry' ? 'Ne zaman al?' : 'Ne zaman sat?'}
      <select value={selected} onChange={event => {
        const next = event.target.value;
        if (next === 'level') update({ match: 'all', conditions: [{ field: 'close', operator: crossing, kind: 'number', target: '' }] });
        if (next === 'average' || next === 'rsi' || next === 'breakout') update(presetRules(next)[side]);
      }}>
        {selected === 'custom' && <option value="custom">Özel koşullar</option>}
        {Object.entries(guidedLabels[side]).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select>
    </label>
    {isLevel && <div className="guided-price">
      <label className="alert-form-item">Hedef fiyat
        <input type="number" min="0" step="any" required inputMode="decimal" value={first.target}
          onChange={event => update({ match: 'all', conditions: [{ ...first, target: event.target.value }] })} />
      </label>
      <select aria-label={`${side === 'entry' ? 'Alış' : 'Satış'} fiyat yönü`} value={first.operator}
        onChange={event => update({ match: 'all', conditions: [{ ...first, operator: event.target.value as AlertOperator }] })}>
        <option value="cross-up">Bu fiyata yükselirse</option>
        <option value="cross-down">Bu fiyata düşerse</option>
      </select>
    </div>}
  </div>;
}

function RuleEditor({ title, group, change }: { title: string; group: DraftGroup; change: (group: DraftGroup) => void }) {
  const [picker, setPicker] = useState(false);
  function edit(index: number, update: Partial<DraftCondition>) {
    change({ ...group, conditions: group.conditions.map((row, current) => current === index ? { ...row, ...update } : row) });
  }
  function add(condition: DraftCondition) {
    change({ ...group, conditions: [...group.conditions, condition] });
    setPicker(false);
  }
  return <div className="strategy-rule">
    <div className="alert-condition-title"><h3>{title}</h3>
      <select aria-label={`${title} bağlacı`} value={group.match} disabled={group.conditions.length === 1}
        onChange={event => change({ ...group, match: event.target.value as DraftGroup['match'] })}>
        <option value="all">Tümü</option><option value="any">Herhangi biri</option>
      </select>
    </div>
    {group.conditions.map((row, index) => {
      const label = `${title} ${index + 1}`;
      return <fieldset className="alert-condition" key={index}>
        <legend>{index + 1}. koşul</legend>
        <div>
          <select aria-label={`${label} alanı`} value={row.field} onChange={event => edit(index, { field: event.target.value as AlertField })}>{fieldOptions}</select>
          <select aria-label={`${label} işlemi`} value={row.operator} onChange={event => edit(index, { operator: event.target.value as AlertOperator })}>{operations}</select>
          <button type="button" className="tool" disabled={group.conditions.length === 1} aria-label={`${label} sil`} onClick={() =>
            change({ ...group, conditions: group.conditions.filter((_, offset) => offset !== index) })}><X size={15} /></button>
        </div>
        <div>
          <select aria-label={`${label} hedef türü`} value={row.kind} onChange={event => {
            const kind = event.target.value as DraftCondition['kind'];
            edit(index, { kind, target: kind === 'study' ? 'ema20' : '' });
          }}><option value="number">Sabit değer</option><option value="study">Gösterge</option></select>
          {row.kind === 'number'
            ? <input aria-label={`${label} eşik`} placeholder="Değer" type="number" step="any" required value={row.target}
              onChange={event => edit(index, { target: event.target.value })} />
            : <select aria-label={`${label} hedefi`} value={row.target} onChange={event => edit(index, { target: event.target.value })}>{fieldOptions}</select>}
        </div>
      </fieldset>;
    })}
    <button className="quiet-button add-condition" type="button" disabled={group.conditions.length >= 5} aria-label={`${title} koşulu ekle`}
      aria-expanded={picker} onClick={() => setPicker(open => !open)}><Plus size={15} /> Koşul ekle</button>
    {picker && <div role="group" aria-label={`${title} koşul türleri`} className="rule-picker">
      <button className="quiet-button" type="button" onClick={() => add({ field: 'close', operator: 'gt', kind: 'number', target: '' })}>Fiyat</button>
      <button className="quiet-button" type="button" onClick={() => add({ field: 'volume', operator: 'ge', kind: 'number', target: '' })}>Hacim</button>
      <button className="quiet-button" type="button" onClick={() => add({ field: 'rsi14', operator: 'gt', kind: 'number', target: '50' })}>RSI</button>
      <button className="quiet-button" type="button" onClick={() => add({ field: 'ema20', operator: 'gt', kind: 'study', target: 'sma50' })}>Ortalama</button>
    </div>}
  </div>;
}

export function Strategy({ mode, symbol, interval }: { mode: Mode; symbol: string; interval: Interval }) {
  const initialInterval: Interval = mode === 'stock' && !stockIntervals.includes(interval) ? '1d' : interval;
  const [barInterval, setBarInterval] = useState<Interval>(initialInterval);
  const [dates, setDates] = useState(() => recentPeriod(initialInterval));
  const [choice, setChoice] = useState<Preset>('average');
  const [rules, setRules] = useState(() => presetRules('average'));
  const [values, setValues] = useState(defaults);
  const [split, setSplit] = useState(false);
  const [closeAtEnd, setCloseAtEnd] = useState(true);
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [completed, setCompleted] = useState<{ query: StrategyQuery; report: StrategyReport; sequence: number }>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  function query(): StrategyQuery {
    const numbers = Object.fromEntries(inputs.map(({ id }) => [id, values[id].trim() ? Number(values[id]) : Number.NaN])) as StrategyNumbers;
    return {
      mode, symbol, interval: barInterval, start: parseLocalDateTime(dates.start),
      end: parseLocalDateTime(dates.end), splitAt: split ? parseLocalDateTime(dates.split) : null,
      settings: { ...numbers, closeAtEnd, entry: serializeRules(rules.entry), exit: serializeRules(rules.exit) },
    };
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (active.current) return;
    const parameters = query();
    setError(undefined);
    const { start, end, splitAt } = parameters;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      setError('Başlangıç ve bitiş zamanını kontrol et.');
      return;
    }
    if ((end - start) / seconds[barInterval] > 15000) {
      setError('En fazla 15.000 barlık bir dönem seç.');
      return;
    }
    if (splitAt !== null && (!Number.isFinite(splitAt) || splitAt <= start || splitAt >= end)) {
      setError('Doğrulama başlangıcı seçilen dönemin içinde olmalı.');
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    try {
      const report = await writeRequest<StrategyReport>('/api/strategy', 'POST', parameters, controller.signal);
      if (!controller.signal.aborted) setCompleted(previous => ({ query: parameters, report, sequence: (previous?.sequence ?? 0) + 1 }));
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Test çalıştırılamadı.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      active.current = null;
    }
  }

  return <section className="analysis-page strategy-lab">
    <div className="page-title"><div><h1>Strateji laboratuvarı</h1>
      <p>{shortSymbol(symbol)} · {intervalLabel[barInterval]} · Geçmiş fiyat simülasyonu</p></div><FlaskConical size={25} /></div>
    <div className="strategy-grid">
      <form className="strategy-form" onSubmit={submit}>
        <div className="guided-strategy">
          <GuidedRule side="entry" group={rules.entry} update={entry => { setChoice('custom'); setRules({ ...rules, entry }); }} />
          <GuidedRule side="exit" group={rules.exit} update={exit => { setChoice('custom'); setRules({ ...rules, exit }); }} />
          <button type="button" className="quiet-button" aria-expanded={advanced} onClick={() => setAdvanced(value => !value)}>
            <Settings2 size={16} /> {advanced ? 'Ayrıntıları gizle' : 'Ayrıntılı ayarlar'}
          </button>
        </div>
        {advanced && <>
        <details className="strategy-inputs strategy-options">
          <summary>Veri aralığı</summary>
          <label className="alert-form-item">Bar aralığı <select aria-label="Test bar aralığı" value={barInterval} onChange={event => {
            const next = event.target.value as Interval;
            setBarInterval(next);
            setDates(recentPeriod(next));
          }}>{(mode === 'stock' ? stockIntervals : intervals).map(value => <option value={value} key={value}>{intervalLabel[value]}</option>)}</select></label>
          <div className="strategy-range">
            <label className="alert-form-item">Başlangıç <input aria-label="Test başlangıcı" type="datetime-local" step={barInterval === '1s' ? 1 : 60} required value={dates.start} onChange={event => setDates({ ...dates, start: event.target.value })} /></label>
            <label className="alert-form-item">Bitiş <input aria-label="Test bitişi" type="datetime-local" step={barInterval === '1s' ? 1 : 60} required value={dates.end} onChange={event => setDates({ ...dates, end: event.target.value })} /></label>
          </div>
          <div className="strategy-quick-range" aria-label="Hazır geçmiş aralıkları">
            {[500, 3000, 15000].map(count => <button type="button" className="quiet-button" key={count} onClick={() => setDates(recentPeriod(barInterval, count))}>
              {count.toLocaleString('tr-TR')} bar
            </button>)}
          </div>
          <label className="alert-repeat"><input type="checkbox" checked={split} onChange={event => setSplit(event.target.checked)} /> Doğrulama dönemi ayır</label>
          {split && <label className="alert-form-item">Doğrulama başlangıcı <input type="datetime-local" step={barInterval === '1s' ? 1 : 60} required value={dates.split} onChange={event => setDates({ ...dates, split: event.target.value })} /></label>}
        </details>
        <div className="strategy-inputs">
          <h2>Sinyaller</h2>
          <label className="alert-form-item">Şablon <select aria-label="Strateji şablonu" value={choice} onChange={event => {
            const next = event.target.value as Preset;
            setChoice(next);
            if (next !== 'custom') setRules(presetRules(next));
          }}>
            <option value="average">EMA 20 / SMA 50</option><option value="rsi">RSI dönüşü</option><option value="breakout">Bollinger kırılımı</option><option value="custom">Özel koşullar</option>
          </select></label>
          <RuleEditor title="Giriş" group={rules.entry} change={entry => { setChoice('custom'); setRules({ ...rules, entry }); }} />
          <RuleEditor title="Çıkış" group={rules.exit} change={exit => { setChoice('custom'); setRules({ ...rules, exit }); }} />
        </div>
        <details className="strategy-inputs strategy-options">
          <summary>Yürütme ve risk</summary>
          <div className="strategy-range">{inputs.map(({ id, label, ...bounds }) => <label className="alert-form-item" key={id}>{label}
            <input type="number" required {...bounds} value={values[id]} onChange={event => setValues({ ...values, [id]: event.target.value })} />
          </label>)}</div>
          <p className="muted">Risk alanlarında 0 sınırı kapatır.</p>
          <label className="alert-repeat"><input type="checkbox" checked={closeAtEnd} onChange={event => setCloseAtEnd(event.target.checked)} /> Dönem sonunda pozisyonu kapat</label>
        </details>
        </>}
        <div className="strategy-submit">
          <button className="accent-button" type="submit" disabled={busy}><Play size={17} /> {busy ? 'Test çalışıyor…' : 'Testi çalıştır'}</button>
          {error && <p className="negative" role="alert">{error}</p>}
        </div>
      </form>
      <div className="strategy-output">
        {busy && <div className="test-loading" role="status"><span className="spinner" /> Kapanmış barlar okunuyor ve kurallar yürütülüyor…</div>}
        {completed ? <StrategyResults key={completed.sequence} report={completed.report} query={completed.query}
          changed={JSON.stringify(completed.query) !== JSON.stringify(query())} /> : <div className="empty strategy-empty">
            <FlaskConical size={27} /><strong>Test sonuçları</strong><span>Alış ve satış koşullarını seçip testi çalıştır.</span>
          </div>}
        <details className="strategy-method"><summary>Simülasyon nasıl yürütülür?</summary>
          <p>Kapanışta hesaplanan sinyal izleyen mevcut barın açılışında uygulanır. Pozisyon nakitle alınır. Komisyon ve olumsuz fiyat kayması her dolumda uygulanır.</p>
          <p>Açılış seviyeyi aşmışsa açılış fiyatı kullanılır. Aynı barda kâr al ve stop seviyesi görülürse stop önce işlenir. Düşüş grafiği kapanıştaki özsermayeyi ölçer.</p>
          <p>Al ve tut aynı pozisyon boyutuyla ilk açılışta alır. Araştırma ve doğrulama ayrı başlangıç sermayesiyle ölçülür.</p>
        </details>
      </div>
    </div>
  </section>;
}
