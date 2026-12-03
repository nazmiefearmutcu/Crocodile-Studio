import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { INDICATOR_MAP, SOURCE_OPTIONS } from './indicators/catalog';
import { ModalDialog } from './ModalDialog';
import {
  createStudyInstance, normalizeHex, TRADINGVIEW_SWATCHES,
  type LineStyleName, type StudyInstance,
} from './indicators/types';

function ColorField({ label, value, onChange }: { label?: string; value: string; onChange: (hex: string) => void }) {
  const hex = normalizeHex(value);
  return <div className="tv-color-field">
    {label && <span className="tv-color-sub">{label}</span>}
    <label className="tv-color-chip" title={hex}>
      <input type="color" value={hex} aria-label={label ?? 'Renk seç'} onChange={event => onChange(event.target.value)} />
      <span className="tv-color-preview" style={{ background: hex }} />
    </label>
    <div className="tv-swatches">
      {TRADINGVIEW_SWATCHES.slice(0, 8).map(swatch => (
        <button type="button" key={swatch} className={`tv-swatch${hex === swatch ? ' selected' : ''}`}
          style={{ background: swatch }} aria-label={`Renk ${swatch}`} aria-pressed={hex === swatch} onClick={() => onChange(swatch)} />
      ))}
    </div>
  </div>;
}

export function IndicatorSettings({
  instance, onPreview, onCommit, onCancel,
}: {
  instance: StudyInstance;
  onPreview: (draft: StudyInstance) => void;
  onCommit: (draft: StudyInstance) => void;
  onCancel: () => void;
}) {
  const spec = INDICATOR_MAP[instance.type];
  const [tab, setTab] = useState<'inputs' | 'style'>(spec?.inputs.length ? 'inputs' : 'style');
  const [draft, setDraft] = useState<StudyInstance>(() => structuredClone(instance));
  const [numberDrafts, setNumberDrafts] = useState<Record<string, string>>({});
  const baseId = useId();
  const inputsTabRef = useRef<HTMLButtonElement>(null);
  const styleTabRef = useRef<HTMLButtonElement>(null);

  if (!spec) return null;

  const hasInputs = spec.inputs.length > 0;
  const inputsTabId = `${baseId}-inputs-tab`;
  const inputsPanelId = `${baseId}-inputs-panel`;
  const styleTabId = `${baseId}-style-tab`;
  const stylePanelId = `${baseId}-style-panel`;

  function apply(next: StudyInstance) {
    setDraft(next);
    onPreview(next);
  }

  function updateInput(key: string, value: number | string | boolean) {
    apply({ ...draft, inputs: { ...draft.inputs, [key]: value } });
  }

  function updatePlot(key: string, patch: Partial<StudyInstance['plots'][string]>) {
    apply({
      ...draft,
      plots: { ...draft.plots, [key]: { ...draft.plots[key], ...patch } },
    });
  }

  function updateLevel(key: string, patch: Partial<NonNullable<StudyInstance['levels']>[string]>) {
    if (!draft.levels) return;
    apply({
      ...draft,
      levels: { ...draft.levels, [key]: { ...draft.levels[key], ...patch } },
    });
  }

  function updateFill(patch: Partial<NonNullable<StudyInstance['fill']>>) {
    if (!draft.fill) return;
    apply({
      ...draft,
      fill: { ...draft.fill, ...patch },
    });
  }

  function resetDefaults() {
    apply(createStudyInstance(spec, { id: draft.id, visible: true }));
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!hasInputs) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const next = tab === 'inputs' ? 'style' : 'inputs';
      setTab(next);
      (next === 'inputs' ? inputsTabRef : styleTabRef).current?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      setTab('inputs');
      inputsTabRef.current?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      setTab('style');
      styleTabRef.current?.focus();
    }
  }

  return <ModalDialog className="dialog indicator-settings-dialog" ariaLabel={`${spec.name} ayarları`} onClose={onCancel}>
    <div className="dialog-title">
      <div>
        <h2>{spec.name}</h2>
        <p>{spec.englishName}</p>
      </div>
      <button type="button" className="tool" aria-label="Kapat" onClick={onCancel}><X size={20} /></button>
    </div>

    <div className="tv-settings-tabs" role="tablist" aria-label={`${spec.name} sekmeleri`} onKeyDown={handleTabKeyDown}>
      {hasInputs && (
        <button ref={inputsTabRef} id={inputsTabId} type="button" role="tab" aria-selected={tab === 'inputs'}
          aria-controls={inputsPanelId} tabIndex={tab === 'inputs' ? 0 : -1}
          className={tab === 'inputs' ? 'selected' : ''} onClick={() => setTab('inputs')}>Girdiler</button>
      )}
      <button ref={styleTabRef} id={styleTabId} type="button" role="tab" aria-selected={tab === 'style'}
        aria-controls={stylePanelId} tabIndex={tab === 'style' ? 0 : -1}
        className={tab === 'style' ? 'selected' : ''} onClick={() => setTab('style')}>Stil</button>
    </div>

    <div className="tv-settings-body" role="tabpanel" id={tab === 'inputs' ? inputsPanelId : stylePanelId}
      aria-labelledby={tab === 'inputs' ? inputsTabId : styleTabId}>
      {tab === 'inputs' && <div className="tv-inputs-grid">
        {spec.inputs.map(def => {
          const val = draft.inputs[def.key] ?? def.default;
          if (def.type === 'number') {
            return <label key={def.key} className="tv-input-row">
              <span>{def.label}</span>
              <input type="number" min={def.min} max={def.max} step={def.step ?? 1} value={numberDrafts[def.key] ?? String(val)}
                onChange={event => {
                  const raw = event.target.value;
                  setNumberDrafts(prev => ({ ...prev, [def.key]: raw }));
                  if (raw.trim() === '') return;
                  const parsed = Number(raw);
                  if (Number.isFinite(parsed) && parsed >= def.min && parsed <= def.max) {
                    updateInput(def.key, parsed);
                  }
                }}
                onBlur={() => {
                  const raw = numberDrafts[def.key];
                  setNumberDrafts(prev => {
                    const next = { ...prev };
                    delete next[def.key];
                    return next;
                  });
                  if (raw === undefined || raw.trim() === '') return;
                  const parsed = Number(raw);
                  if (Number.isFinite(parsed)) {
                    updateInput(def.key, Math.min(def.max, Math.max(def.min, parsed)));
                  }
                }} />
            </label>;
          }
          if (def.type === 'source') {
            return <label key={def.key} className="tv-input-row">
              <span>{def.label}</span>
              <select value={String(val)} onChange={event => updateInput(def.key, event.target.value)}>
                {SOURCE_OPTIONS.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
              </select>
            </label>;
          }
          if (def.type === 'select') {
            return <label key={def.key} className="tv-input-row">
              <span>{def.label}</span>
              <select value={String(val)} onChange={event => updateInput(def.key, event.target.value)}>
                {def.options.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
              </select>
            </label>;
          }
          return <label key={def.key} className="tv-input-check">
            <input type="checkbox" checked={Boolean(val)} onChange={event => updateInput(def.key, event.target.checked)} />
            <span>{def.label}</span>
          </label>;
        })}
      </div>}

      {tab === 'style' && <div className="tv-style-list">
        {spec.plots.map(plot => {
          const style = draft.plots[plot.key];
          if (!style) return null;
          return <div key={plot.key} className="tv-style-block">
            <div className="tv-style-row">
              <label className="tv-style-name">
                <input type="checkbox" checked={style.visible}
                  onChange={event => updatePlot(plot.key, { visible: event.target.checked })} />
                <span>{plot.label}</span>
              </label>
              <div className="tv-style-controls">
                {plot.kind === 'line' && <>
                  <select aria-label={`${plot.label} kalınlık`} value={style.width}
                    onChange={event => updatePlot(plot.key, { width: Number(event.target.value) as 1 | 2 | 3 | 4 })}>
                    <option value={1}>1 px</option><option value={2}>2 px</option>
                    <option value={3}>3 px</option><option value={4}>4 px</option>
                  </select>
                  <select aria-label={`${plot.label} çizgi stili`} value={style.lineStyle}
                    onChange={event => updatePlot(plot.key, { lineStyle: event.target.value as LineStyleName })}>
                    <option value="solid">Düz</option>
                    <option value="dashed">Kesikli</option>
                    <option value="dotted">Noktalı</option>
                  </select>
                </>}
                {spec.id !== 'volume' && spec.id !== 'delta' && (
                  <label className="tv-axis-check" title="Sağ eksende son değeri göster">
                    <input type="checkbox" checked={style.axisLabel}
                      onChange={event => updatePlot(plot.key, { axisLabel: event.target.checked })} />
                    <span>Eksen</span>
                  </label>
                )}
              </div>
            </div>

            {plot.histogramPalette ? <div className="tv-multi-colors">
              <ColorField label="Artan (+)" value={style.color} onChange={color => updatePlot(plot.key, { color })} />
              <ColorField label="Azalan (+)" value={style.color2 ?? style.color} onChange={color2 => updatePlot(plot.key, { color2 })} />
              <ColorField label="Artan (−)" value={style.color3 ?? '#ff5252'} onChange={color3 => updatePlot(plot.key, { color3 })} />
              <ColorField label="Azalan (−)" value={style.color4 ?? '#ffcdd2'} onChange={color4 => updatePlot(plot.key, { color4 })} />
            </div> : plot.twoToneLabels ? <div className="tv-multi-colors">
              <ColorField label={plot.twoToneLabels[0]} value={style.color} onChange={color => updatePlot(plot.key, { color })} />
              <ColorField label={plot.twoToneLabels[1]} value={style.color2 ?? '#ef5350'} onChange={color2 => updatePlot(plot.key, { color2 })} />
            </div> : <ColorField value={style.color} onChange={color => updatePlot(plot.key, { color })} />}
          </div>;
        })}

        {spec.levels && draft.levels && <div className="tv-style-section">
          <h3>Referans Seviyeleri</h3>
          {spec.levels.map(lvl => {
            const st = draft.levels![lvl.key];
            if (!st) return null;
            return <div key={lvl.key} className="tv-style-block">
              <div className="tv-style-row">
                <label className="tv-style-name">
                  <input type="checkbox" checked={st.visible}
                    onChange={event => updateLevel(lvl.key, { visible: event.target.checked })} />
                  <span>{lvl.label} ({lvl.inputKey ? draft.inputs[lvl.inputKey] : lvl.defaultValue})</span>
                </label>
                <div className="tv-style-controls">
                  <select aria-label={`${lvl.label} çizgi stili`} value={st.lineStyle}
                    onChange={event => updateLevel(lvl.key, { lineStyle: event.target.value as LineStyleName })}>
                    <option value="solid">Düz</option>
                    <option value="dashed">Kesikli</option>
                    <option value="dotted">Noktalı</option>
                  </select>
                </div>
              </div>
              <ColorField value={st.color} onChange={color => updateLevel(lvl.key, { color })} />
            </div>;
          })}
        </div>}

        {spec.fill && draft.fill && <div className="tv-style-section">
          <h3>Dolgular ve Eşik Renkleri</h3>
          <div className="tv-style-block">
            <div className="tv-style-row">
              <label className="tv-style-name">
                <input type="checkbox" checked={draft.fill.visible}
                  onChange={event => updateFill({ visible: event.target.checked })} />
                <span>{spec.fill.label}</span>
              </label>
              <label className="tv-opacity-slider">
                <span>Şeffaflık {Math.round(draft.fill.opacity * 100)}%</span>
                <input type="range" min={0} max={100} value={Math.round(draft.fill.opacity * 100)}
                  onChange={event => updateFill({ opacity: Number(event.target.value) / 100 })} />
              </label>
            </div>
            {spec.fill.kind === 'cloud' ? <div className="tv-multi-colors">
              <ColorField label="Yükseliş bulutu" value={draft.fill.color} onChange={color => updateFill({ color })} />
              <ColorField label="Düşüş bulutu" value={draft.fill.bearishColor ?? '#ef5350'} onChange={bearishColor => updateFill({ bearishColor })} />
            </div> : spec.id !== 'volume' && <ColorField value={draft.fill.color} onChange={color => updateFill({ color })} />}
          </div>

          {spec.fill.extremes && <div className="tv-style-block">
            <div className="tv-style-row">
              <span className="tv-style-subhead">Eşik dışı renkler (Yeşil / Kırmızı)</span>
              <label className="tv-opacity-slider">
                <span>Dolgu {Math.round((draft.fill.extremeOpacity ?? spec.fill.extremes.defaultOpacity) * 100)}%</span>
                <input type="range" min={0} max={100}
                  value={Math.round((draft.fill.extremeOpacity ?? spec.fill.extremes.defaultOpacity) * 100)}
                  onChange={event => updateFill({ extremeOpacity: Number(event.target.value) / 100 })} />
              </label>
            </div>
            <div className="tv-multi-colors">
              <ColorField label="Aşırı alım dolgu" value={draft.fill.overColor ?? spec.fill.extremes.overColor}
                onChange={overColor => updateFill({ overColor })} />
              <ColorField label="Aşırı alım çizgi" value={draft.fill.overLineColor ?? spec.fill.extremes.overLineColor}
                onChange={overLineColor => updateFill({ overLineColor })} />
              <ColorField label="Aşırı satım dolgu" value={draft.fill.underColor ?? spec.fill.extremes.underColor}
                onChange={underColor => updateFill({ underColor })} />
              <ColorField label="Aşırı satım çizgi" value={draft.fill.underLineColor ?? spec.fill.extremes.underLineColor}
                onChange={underLineColor => updateFill({ underLineColor })} />
            </div>
          </div>}
        </div>}
      </div>}
    </div>

    <div className="tv-settings-foot">
      <button type="button" className="quiet-button" onClick={() => { setNumberDrafts({}); resetDefaults(); }}>
        <RotateCcw size={14} /> Varsayılanlara sıfırla
      </button>
      <div className="tv-settings-actions">
        <button type="button" className="quiet-button" onClick={onCancel}>İptal</button>
        <button type="button" className="accent-button" onClick={() => {
          const flushed = structuredClone(draft);
          for (const def of spec.inputs) {
            if (def.type !== 'number') continue;
            const raw = numberDrafts[def.key];
            if (raw === undefined || raw.trim() === '') continue;
            const parsed = Number(raw);
            if (Number.isFinite(parsed)) {
              flushed.inputs[def.key] = Math.min(def.max, Math.max(def.min, parsed));
            }
          }
          onCommit(flushed);
        }}>Tamam</button>
      </div>
    </div>
  </ModalDialog>;
}
