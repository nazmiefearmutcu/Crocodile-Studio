import { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Search, Settings, Star, Trash2, X } from 'lucide-react';
import { useStored } from './data';
import { INDICATORS, INDICATOR_MAP } from './indicators/catalog';
import {
  CATEGORY_LABELS, createStudyInstance, formatInstanceCaption,
  type IndicatorCategory, type IndicatorSpec, type StudyInstance,
} from './indicators/types';

type FilterTab = 'all' | 'favorites' | IndicatorCategory;

const tabs: { id: FilterTab; label: string }[] = [
  { id: 'all', label: 'Tümü' },
  { id: 'favorites', label: 'Favoriler' },
  { id: 'ma', label: CATEGORY_LABELS.ma },
  { id: 'trend', label: CATEGORY_LABELS.trend },
  { id: 'momentum', label: CATEGORY_LABELS.momentum },
  { id: 'volatility', label: CATEGORY_LABELS.volatility },
  { id: 'volume', label: CATEGORY_LABELS.volume },
];

export function IndicatorPicker({
  studies, vwapAvailable, onAdd, onRemove, onConfigure, onResetDefault, onClear, close,
}: {
  studies: StudyInstance[];
  vwapAvailable: boolean;
  onAdd: (spec: IndicatorSpec) => void;
  onRemove: (id: string) => void;
  onConfigure: (id: string) => void;
  onResetDefault: () => void;
  onClear: () => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<FilterTab>('all');
  const [favorites, setFavorites] = useStored<string[]>('favorite-studies', [
    'rsi', 'macd', 'bb', 'ema', 'supertrend', 'ichimoku', 'vwap',
  ]);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  function toggleFavorite(id: string) {
    setFavorites(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]));
  }

  const countsByType = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of studies) counts.set(s.type, (counts.get(s.type) ?? 0) + 1);
    return counts;
  }, [studies]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return INDICATORS.filter(spec => {
      if (tab === 'favorites' && !favorites.includes(spec.id)) return false;
      if (tab !== 'all' && tab !== 'favorites' && spec.category !== tab) return false;
      if (!q) return true;
      const haystack = [spec.name, spec.shortName, spec.englishName, spec.id, ...(spec.keywords ?? [])]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [query, tab, favorites]);

  const tabCount = (id: FilterTab) => {
    if (id === 'all') return INDICATORS.length;
    if (id === 'favorites') return INDICATORS.filter(spec => favorites.includes(spec.id)).length;
    return INDICATORS.filter(spec => spec.category === id).length;
  };

  return <dialog ref={dialog} onCancel={close} className="dialog indicator-picker-dialog" aria-label="Göstergeler"
    onClick={event => {
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.target === event.currentTarget &&
        (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom)) {
        close();
      }
    }}>
    <div className="dialog-title">
      <div>
        <h2>Göstergeler ve Strateji Araçları</h2>
        <p>{INDICATORS.length} açık kaynak TradingView göstergesi</p>
      </div>
      <button type="button" className="tool" aria-label="Kapat" onClick={close}><X size={20} /></button>
    </div>

    <div className="picker-search-wrap">
      <label className="search-field">
        <Search size={17} />
        <input autoFocus placeholder="Gösterge ara (RSI, Ichimoku, SuperTrend, MACD, VWAP…)" aria-label="Gösterge ara"
          value={query} onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && filtered[0]) {
              const first = filtered[0];
              if (first.id === 'vwap' && !vwapAvailable) return;
              onAdd(first);
            }
          }} />
        {query && <button type="button" className="tool" aria-label="Aramayı temizle" onClick={() => setQuery('')}><X size={14} /></button>}
      </label>
    </div>

    {studies.length > 0 && <div className="picker-active-bar">
      <div className="picker-active-chips">
        {studies.map(inst => {
          const spec = INDICATOR_MAP[inst.type];
          if (!spec) return null;
          const color = Object.values(inst.plots)[0]?.color ?? '#85f0d4';
          return <span key={inst.id} className="picker-chip">
            <i className="study-dot" style={{ background: color }} />
            <span>{formatInstanceCaption(spec, inst)}</span>
            <button type="button" title="Ayarlar" aria-label={`${spec.shortName} ayarları`} onClick={() => { close(); onConfigure(inst.id); }}>
              <Settings size={12} />
            </button>
            <button type="button" title="Kaldır" aria-label={`${spec.shortName} kaldır`} onClick={() => onRemove(inst.id)}>
              <X size={12} />
            </button>
          </span>;
        })}
      </div>
      <div className="picker-active-actions">
        <button type="button" className="quiet-button" onClick={onResetDefault}>Varsayılan</button>
        <button type="button" className="quiet-button" onClick={onClear}><Trash2 size={13} /> Temizle</button>
      </div>
    </div>}

    <div className="picker-body">
      <nav className="picker-categories" aria-label="Gösterge kategorileri">
        {tabs.map(item => <button type="button" key={item.id} className={tab === item.id ? 'selected' : ''}
          onClick={() => setTab(item.id)}>
          <span>{item.label}</span>
          <small>{tabCount(item.id)}</small>
        </button>)}
      </nav>
      <div className="picker-list" role="list">
        {!filtered.length && <div className="empty">Eşleşen gösterge bulunamadı.</div>}
        {filtered.map(spec => {
          const count = countsByType.get(spec.id) ?? 0;
          const disabled = spec.id === 'vwap' && !vwapAvailable;
          const fav = favorites.includes(spec.id);
          const color = spec.plots[0]?.defaultColor ?? '#85f0d4';
          return <div key={spec.id} className={`picker-row${count > 0 ? ' active' : ''}${disabled ? ' disabled' : ''}`} role="listitem">
            <button type="button" className={fav ? 'tool starred' : 'tool'} aria-label={`${spec.shortName} favori`}
              aria-pressed={fav} onClick={() => toggleFavorite(spec.id)}>
              <Star size={14} />
            </button>
            <button type="button" className="picker-item-btn" disabled={disabled}
              title={disabled ? 'Saat dilimi bilinen gün içi mumlar gerekir' : undefined}
              onClick={() => {
                if (spec.singleton && count > 0) onRemove(spec.id);
                else onAdd(spec);
              }}>
              <i className="study-dot" style={{ background: color }} />
              <span className="picker-item-names">
                <strong>{spec.name}</strong>
                <small>{spec.englishName}</small>
              </span>
              <span className="picker-item-meta">
                {count > 0 && <span className="picker-count">{spec.singleton ? 'Etkin' : `${count}×`}</span>}
                <span className="picker-pane-tag">{spec.pane === 'main' ? 'Ana grafik' : 'Alt panel'}</span>
                <Plus size={15} className="picker-plus" />
              </span>
            </button>
          </div>;
        })}
      </div>
    </div>
  </dialog>;
}

export { createStudyInstance };
