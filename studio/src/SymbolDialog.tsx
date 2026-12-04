import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Star, X } from 'lucide-react';
import { amount, percent, price, shortSymbol, tone, useRequest, type Mode, type Overview, type SymbolInfo } from './data';
import { ModalDialog } from './ModalDialog';
import type { SourcePreference } from './Settings';
import { TickerIcon } from './TickerIcon';

type DialogTab = 'all' | 'crypto' | 'us' | 'bist' | 'global' | 'other' | 'lake';
type StockBoardRow = { id: string; price?: number | null; change?: number | null; volume?: number | null };
type EnrichedItem = SymbolInfo & { mode: Mode; volume?: number | null; price?: number | null; change?: number | null };

const TABS: Array<[DialogTab, string]> = [
  ['all', 'Tümü'],
  ['crypto', 'Kripto'],
  ['us', 'ABD Hisseleri'],
  ['bist', 'BIST'],
  ['global', 'Dünya Borsaları'],
  ['other', 'ETF & Diğer'],
];

const US_EXCHANGES = new Set(['NASDAQ', 'NYSE', 'NYSE Arca', 'BATS', 'IEX']);

function bucketOf(item: EnrichedItem): Exclude<DialogTab, 'all'> {
  if (item.mode === 'live') return 'crypto';
  if (item.mode === 'lake') return 'lake';
  if (item.id.includes('@XIST') || item.exchange === 'BIST') return 'bist';
  if (item.kind !== 'equity') return 'other';
  if (US_EXCHANGES.has(item.exchange)) return 'us';
  return 'global';
}

export function SymbolDialog({ preference, overview, hasLake = false, watch, onSelect, onPin, close }: {
  preference: SourcePreference;
  overview?: Overview;
  hasLake?: boolean;
  watch: string[];
  onSelect: (symbol: string, mode: Mode) => void;
  onPin: (symbol: string, mode: Mode) => void;
  close: () => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const [tab, setTab] = useState<DialogTab>('all');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const raf = window.requestAnimationFrame(() => inputRef.current?.focus());
    const t = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(t);
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setFilter(query.trim()), 110);
    return () => window.clearTimeout(timer);
  }, [query]);

  const lookup = (mode: Mode) => preference === 'auto' || preference === mode
    ? `/api/symbols?mode=${mode}&q=${encodeURIComponent(filter)}` : null;
  const spot = useRequest<{ symbols: SymbolInfo[] }>(lookup('live'), 0, true);
  const equity = useRequest<{ symbols: SymbolInfo[] }>(lookup('stock'), 0, true);
  const saved = useRequest<{ symbols: SymbolInfo[] }>(hasLake ? lookup('lake') : null, 0, true);
  const stockBoard = useRequest<{ rows: StockBoardRow[] }>(preference === 'auto' || preference === 'stock' ? '/api/assets?kind=stock' : null, 0, true);

  const overviewById = useMemo(() => new Map((overview?.rows ?? []).map(r => [r.id, r])), [overview]);
  const boardById = useMemo(() => new Map((stockBoard.data?.rows ?? []).map(r => [r.id, r])), [stockBoard.data]);

  const allItems = useMemo(() => {
    const combined = new Map<string, EnrichedItem>();
    for (const row of overview?.rows ?? []) {
      combined.set(row.id, {
        id: row.id,
        label: row.label,
        exchange: row.exchange || 'Binance Spot',
        kind: row.kind || 'spot',
        currency: row.currency || 'USDT',
        mode: 'live',
        price: row.price,
        change: row.change,
        volume: row.quoteVolume,
      });
    }
    for (const [req, mode] of [[spot, 'live'], [equity, 'stock'], [saved, 'lake']] as const) {
      for (const info of req.data?.symbols ?? []) {
        const existing = combined.get(info.id);
        const ov = mode === 'live' ? overviewById.get(info.id) : undefined;
        const sb = mode === 'stock' ? boardById.get(info.id) : undefined;
        if (!existing) {
          combined.set(info.id, {
            ...info,
            mode,
            price: ov?.price ?? sb?.price ?? info.price,
            change: ov?.change ?? sb?.change ?? info.change,
            volume: ov?.quoteVolume ?? sb?.volume ?? info.volume,
          });
        } else if (sb || ov) {
          combined.set(info.id, {
            ...existing,
            name: existing.name ?? info.name,
            price: existing.price ?? ov?.price ?? sb?.price,
            change: existing.change ?? ov?.change ?? sb?.change,
            volume: existing.volume ?? ov?.quoteVolume ?? sb?.volume,
          });
        }
      }
    }
    return [...combined.values()];
  }, [overview, spot.data, equity.data, saved.data, overviewById, boardById]);

  const search = query.trim().toUpperCase();
  const filtering = query.trim() !== filter;
  const rank = (item: EnrichedItem) => {
    if (!search) return 0;
    const label = item.label.toUpperCase();
    const short = shortSymbol(item.id, item.label).toUpperCase();
    const base = short.split('/')[0];
    const name = (item.name ?? '').toUpperCase();
    const id = item.id.toUpperCase();
    if (label === search || short === search || id === search || base === search) return 0;
    if (name === search) return 1;
    if (label.startsWith(search) || short.startsWith(search) || base.startsWith(search)) return 2;
    if (name.startsWith(search)) return 3;
    return 4;
  };

  const results = useMemo(() => {
    const filtered = allItems.filter(item => {
      if (tab !== 'all' && bucketOf(item) !== tab) return false;
      if (!search) return true;
      return [item.label, item.id, shortSymbol(item.id, item.label), item.name ?? '', item.exchange]
        .some(value => value.toUpperCase().includes(search));
    });
    return filtered.sort((a, b) => {
      if (search) {
        const r = rank(a) - rank(b);
        if (r !== 0) return r;
      }
      const va = a.volume ?? -1;
      const vb = b.volume ?? -1;
      if (va !== vb) return vb - va;
      return (a.mode === 'stock' ? 0 : 1) - (b.mode === 'stock' ? 0 : 1) || a.label.localeCompare(b.label);
    });
  }, [allItems, tab, search]);

  const visibleTabs = hasLake ? [...TABS, ['lake', 'Arşiv'] as [DialogTab, string]] : TABS;
  const sections = useMemo(() => {
    if (tab !== 'all' || search) return [{ title: '', items: results.slice(0, 120) }];
    const order: Array<[Exclude<DialogTab, 'all'>, string]> = [
      ['crypto', 'Kripto piyasası · En yüksek hacimli pariteler'],
      ['us', 'ABD borsaları · NASDAQ & NYSE'],
      ['bist', 'Borsa İstanbul (BIST)'],
      ['global', 'Dünya borsaları'],
      ['other', 'ETF · Endeks · Döviz · Vadeli'],
      ...(hasLake ? [['lake', 'Yerel arşiv'] as [Exclude<DialogTab, 'all'>, string]] : []),
    ];
    return order
      .map(([key, title]) => ({
        title,
        items: results.filter(item => bucketOf(item) === key).slice(0, key === 'crypto' ? 25 : 18),
      }))
      .filter(sec => sec.items.length > 0);
  }, [tab, search, results, hasLake]);

  const loading = spot.loading || equity.loading || (hasLake && saved.loading);
  const failed = [spot, equity, saved].find(request => request.error);
  const firstResult = sections.find(sec => sec.items.length > 0)?.items[0];

  return (
    <ModalDialog className="dialog symbol-dialog-lg" ariaLabel="Sembol seç" onClose={close}>
      <div className="dialog-title">
        <div>
          <h2>Sembol ve piyasa seç</h2>
          <p>Hacme göre sıralı canlı kripto pariteleri ve global borsalar</p>
        </div>
        <button type="button" className="tool" aria-label="Kapat" onClick={close}><X size={20} /></button>
      </div>
      <label className="search-field dialog-search">
        <Search size={18} />
        <input
          ref={inputRef}
          autoFocus
          spellCheck={false}
          autoComplete="off"
          placeholder="Yazmaya başla… (örn. NVDA, THYAO, BTC)"
          aria-label="Sembol sorgusu"
          value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !filtering && firstResult) {
              onSelect(firstResult.id, firstResult.mode);
            }
          }}
        />
      </label>
      <div className="symbol-tabs" role="tablist" aria-label="Piyasa kategorileri">
        {visibleTabs.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={tab === id ? 'selected' : ''}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="dialog-list symbol-dialog-list">
        {failed?.error && (
          <div className="inline-error" role="alert">
            {failed.error}{' '}
            <button type="button" className="text-button" onClick={() => { for (const req of [spot, equity, saved]) if (req.error) req.retry(); }}>Tekrar dene</button>
          </div>
        )}
        {loading && !results.length && <div className="empty">Semboller aranıyor…</div>}
        {!loading && !filtering && !failed?.error && !results.length && <div className="empty">Eşleşen sembol bulunamadı.</div>}
        {sections.map(sec => (
          <div key={sec.title || 'list'} className="symbol-section">
            {sec.title && <div className="symbol-section-head">{sec.title}</div>}
            {sec.items.map(symbol => (
              <div className="dialog-row" key={symbol.id}>
                <button type="button" onClick={() => onSelect(symbol.id, symbol.mode)} title={symbol.name}>
                  <span className="dialog-symbol-main">
                    <TickerIcon symbol={symbol.id} kind={symbol.kind} size={24} />
                    <span>
                      <strong>{shortSymbol(symbol.id, symbol.label)}</strong>
                      {symbol.name && <small>{symbol.name}</small>}
                    </span>
                  </span>
                  <span className="dialog-symbol-stats">
                    {symbol.price != null && <b>{price(symbol.price)}</b>}
                    {symbol.change != null && <em className={tone(symbol.change)}>{percent(symbol.change)}</em>}
                    {symbol.volume != null && <small>Hacim {amount(symbol.volume)}</small>}
                    <span className="symbol-exchange-pill">{symbol.exchange}</span>
                  </span>
                </button>
                <button
                  type="button"
                  className={watch.includes(symbol.id) ? 'tool starred' : 'tool'}
                  onClick={() => onPin(symbol.id, symbol.mode)}
                  aria-pressed={watch.includes(symbol.id)}
                  aria-label={`${shortSymbol(symbol.id)} favori`}
                >
                  <Star size={16} />
                </button>
              </div>
            ))}
          </div>
        ))}
      </div>
    </ModalDialog>
  );
}
