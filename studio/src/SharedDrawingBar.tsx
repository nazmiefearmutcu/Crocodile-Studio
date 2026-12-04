import { useEffect, useId, useRef, useState } from 'react';
import {
  ArrowDownUp, ArrowRightToLine, ArrowUpRight, ChevronRight, Circle, Crosshair, GitCommitHorizontal,
  Grid2X2, Layers2, Magnet, MessageSquare, Minus, MoveDiagonal, MoveHorizontal, MoveVertical,
  PencilRuler, Repeat2, Ruler, Square, Target, TrendingDown, TrendingUp, Triangle,
  Type, UnfoldVertical, Waypoints, type LucideIcon,
} from 'lucide-react';
import type { DrawingTool } from './data';
import './drawings.css';

export type DrawingMode = 'cursor' | 'edit' | 'ruler' | DrawingTool;

export const drawingTools: Record<DrawingTool, { label: string; icon: LucideIcon; steps: string[]; color?: string }> = {
  price: { label: 'Yatay çizgi', icon: Minus, steps: ['Fiyat seviyesini seç'] },
  priceRay: { label: 'Yatay ışın', icon: ArrowRightToLine, steps: ['Başlangıç seviyesini seç'] },
  vertical: { label: 'Dikey çizgi', icon: UnfoldVertical, steps: ['Zamanı seç'] },
  trend: { label: 'Trend çizgisi', icon: TrendingUp, steps: ['Başlangıcı seç', 'Bitişi seç'] },
  ray: { label: 'Trend ışını', icon: ArrowUpRight, steps: ['Başlangıcı seç', 'Yönü seç'] },
  extended: { label: 'Sonsuz çizgi', icon: MoveDiagonal, steps: ['İlk noktayı seç', 'Yönü seç'] },
  rect: { label: 'Dikdörtgen', icon: Square, steps: ['İlk köşeyi seç', 'Karşı köşeyi seç'], color: '#85f0d4' },
  fib: { label: 'Fibonacci düzeltmesi', icon: Layers2, steps: ['Başlangıcı seç', 'Bitişi seç'], color: '#cba5ea' },
  label: { label: 'Metin etiketi', icon: Type, steps: ['Etiket konumunu seç'], color: '#c2d8f4' },
  measure: { label: 'Fiyat ve zaman aralığı', icon: Ruler, steps: ['Başlangıcı seç', 'Bitişi seç'], color: '#91bcfa' },
  risk: { label: 'Risk / getiri', icon: Target, steps: ['Giriş seviyesini seç', 'Hedefi seç', 'Girişin karşı tarafında stop seç'], color: '#c2d8f4' },
  channel: { label: 'Paralel kanal', icon: ArrowDownUp, steps: ['İlk noktayı seç', 'Taban çizgisinin sonunu seç', 'Paralel kenarı seç'], color: '#85f0d4' },
  arrow: { label: 'Ok çizgisi', icon: ArrowUpRight, steps: ['Başlangıcı seç', 'Ok ucunu seç'] },
  ellipse: { label: 'Elips', icon: Circle, steps: ['İlk köşeyi seç', 'Karşı köşeyi seç'], color: '#85f0d4' },
  fibExtension: { label: 'Fibonacci uzatma', icon: Layers2, steps: ['Hareketin başını seç', 'Hareketin sonunu seç', 'Projeksiyon başlangıcını seç'], color: '#cba5ea' },
  fibTime: { label: 'Fibonacci zaman bölgeleri', icon: UnfoldVertical, steps: ['Başlangıcı seç', 'İkinci zamanı seç'], color: '#cba5ea' },
  fork: { label: 'Andrews dirgeni', icon: ArrowDownUp, steps: ['Kök noktayı seç', 'Birinci dönüşü seç', 'İkinci dönüşü seç'], color: '#91bcfa' },
  crossLine: { label: 'Artı çizgisi', icon: Crosshair, steps: ['Fiyat ve zaman kesişimini seç'] },
  doubleArrow: { label: 'Çift uçlu ok', icon: MoveHorizontal, steps: ['İlk ucu seç', 'İkinci ucu seç'] },
  triangle: { label: 'Üçgen', icon: Triangle, steps: ['İlk köşeyi seç', 'İkinci köşeyi seç', 'Son köşeyi seç'], color: '#85f0d4' },
  priceRange: { label: 'Fiyat aralığı', icon: MoveVertical, steps: ['İlk fiyatı seç', 'İkinci fiyatı seç'], color: '#91bcfa' },
  dateRange: { label: 'Zaman aralığı', icon: MoveHorizontal, steps: ['Başlangıç mumunu seç', 'Bitiş mumunu seç'], color: '#91bcfa' },
  longPosition: { label: 'Uzun pozisyon (Long)', icon: TrendingUp, steps: ['Giriş noktasını seç (Hedef/Stop otomatik yerleşir, sonra sürükleyebilirsin)'], color: '#69dbc1' },
  shortPosition: { label: 'Kısa pozisyon (Short)', icon: TrendingDown, steps: ['Giriş noktasını seç (Hedef/Stop otomatik yerleşir, sonra sürükleyebilirsin)'], color: '#fa91a4' },
  fibChannel: { label: 'Fibonacci kanalı', icon: Layers2, steps: ['Taban başlangıcını seç', 'Taban bitişini seç', 'Kanal genişliğini belirle'], color: '#cba5ea' },
  fibFan: { label: 'Fibonacci yelpazesi', icon: Layers2, steps: ['Başlangıcı seç', 'Seviye ve zamanı seç'], color: '#cba5ea' },
  gannBox: { label: 'Gann kutusu', icon: Grid2X2, steps: ['İlk köşeyi seç', 'Karşı köşeyi seç'], color: '#cba5ea' },
  abcd: { label: 'ABCD formasyonu', icon: Waypoints, steps: ['A noktasını seç', 'B noktasını seç', 'C noktasını seç', 'D noktasını seç'], color: '#91bcfa' },
  xabcd: { label: 'XABCD formasyonu', icon: Waypoints, steps: ['X noktasını seç', 'A noktasını seç', 'B noktasını seç', 'C noktasını seç', 'D noktasını seç'], color: '#91bcfa' },
  cycleLines: { label: 'Döngü çizgileri', icon: Repeat2, steps: ['Döngü başlangıcını seç', 'Bir sonraki döngünün başlangıcını seç'], color: '#91bcfa' },
  callout: { label: 'Açıklama balonu', icon: MessageSquare, steps: ['İşaretlenecek noktayı seç', 'Metnin konumunu seç'], color: '#c2d8f4' },
};

export const drawingGroups: [string, DrawingTool[]][] = [
  ['Çizgiler ve kanallar', ['trend', 'ray', 'extended', 'price', 'priceRay', 'vertical', 'crossLine', 'channel', 'fork']],
  ['Fibonacci ve Gann', ['fib', 'fibExtension', 'fibTime', 'fibChannel', 'fibFan', 'gannBox']],
  ['Formasyonlar ve döngüler', ['abcd', 'xabcd', 'cycleLines']],
  ['Şekiller', ['arrow', 'doubleArrow', 'rect', 'ellipse', 'triangle']],
  ['Ölçüm ve pozisyon', ['priceRange', 'dateRange', 'measure', 'longPosition', 'shortPosition', 'risk']],
  ['Notlar', ['label', 'callout']],
];

export function SharedDrawingBar({
  mode,
  onChange,
  magnet,
  onToggleMagnet,
}: {
  mode: DrawingMode;
  onChange: (next: DrawingMode) => void;
  magnet: boolean;
  onToggleMagnet: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!menuOpen) return;
    window.requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLButtonElement>('.drawing-menu button')?.focus();
    });
    function outside(event: globalThis.PointerEvent) {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
    }
    window.addEventListener('pointerdown', outside);
    return () => window.removeEventListener('pointerdown', outside);
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen && mode === 'cursor') return;
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if ((event.target as HTMLElement | null)?.closest('dialog[open], [role="dialog"]')) return;
      if (menuOpen) {
        setMenuOpen(false);
        pickerRef.current?.focus();
      } else if (mode !== 'cursor') {
        onChange('cursor');
      }
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [menuOpen, mode, onChange]);

  const pick = (next: DrawingMode) => {
    setMenuOpen(false);
    onChange(mode === next && next !== 'cursor' ? 'cursor' : next);
  };

  const activeTool = mode !== 'cursor' && mode !== 'edit' && mode !== 'ruler' ? drawingTools[mode] : undefined;
  const PickerIcon = activeTool?.icon ?? PencilRuler;

  return (
    <aside className="shared-drawing-bar" aria-label="Ortak çizim araçları" onContextMenu={event => event.stopPropagation()}>
      <button type="button" className={`tool ${mode === 'cursor' ? 'active' : ''}`} aria-pressed={mode === 'cursor'}
        onClick={() => pick('cursor')} title="İmleç (Esc)" aria-label="İmleç"><Crosshair size={17} /></button>
      <button type="button" className={`tool ${mode === 'trend' ? 'active' : ''}`} aria-pressed={mode === 'trend'}
        onClick={() => pick('trend')} title="Trend çizgisi" aria-label="Trend çizgisi"><TrendingUp size={17} /></button>
      <button type="button" className={`tool ${mode === 'price' ? 'active' : ''}`} aria-pressed={mode === 'price'}
        onClick={() => pick('price')} title="Yatay çizgi" aria-label="Yatay çizgi"><Minus size={17} /></button>
      <button type="button" className={`tool ${mode === 'fib' ? 'active' : ''}`} aria-pressed={mode === 'fib'}
        onClick={() => pick('fib')} title="Fibonacci düzeltmesi" aria-label="Fibonacci düzeltmesi"><Layers2 size={17} /></button>

      <div className="drawing-picker" ref={menuRef}>
        <button ref={pickerRef} type="button" className={`tool ${activeTool || menuOpen ? 'active' : ''}`}
          aria-expanded={menuOpen} aria-controls={menuId} onClick={() => setMenuOpen(open => !open)}
          title={activeTool?.label ?? 'Tüm çizim araçları'} aria-label="Tüm çizim araçları">
          <PickerIcon size={17} /><ChevronRight size={8} className="drawing-picker-arrow" />
        </button>
        {menuOpen && (
          <div className="drawing-menu" id={menuId} role="group" aria-label="Çizim türleri">
            {drawingGroups.map(([name, keys]) => (
              <div key={name} role="group" aria-label={name}>
                <strong>{name}</strong>
                {keys.map(key => {
                  const { label, icon: Icon } = drawingTools[key];
                  return (
                    <button type="button" key={key} aria-pressed={key === mode} onClick={() => pick(key)}>
                      <Icon size={15} /><span>{label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="drawing-quick-measures" role="group" aria-label="Pozisyon ve ölçüm araçları">
        <button type="button" className={`tool ${mode === 'ruler' ? 'active' : ''}`} aria-pressed={mode === 'ruler'}
          title="Cetvel · fiyat ve zamanı ölç" aria-label="Cetvel" onClick={() => pick('ruler')}><Ruler size={17} /></button>
        <button type="button" className={`tool position-long-btn ${mode === 'longPosition' ? 'active' : ''}`} aria-pressed={mode === 'longPosition'}
          title="Uzun pozisyon (Long) aracı" aria-label="Uzun pozisyon" onClick={() => pick('longPosition')}><TrendingUp size={17} /></button>
        <button type="button" className={`tool position-short-btn ${mode === 'shortPosition' ? 'active' : ''}`} aria-pressed={mode === 'shortPosition'}
          title="Kısa pozisyon (Short) aracı" aria-label="Kısa pozisyon" onClick={() => pick('shortPosition')}><TrendingDown size={17} /></button>
      </div>

      <button type="button" className={`tool ${magnet ? 'active' : ''}`} aria-pressed={magnet}
        title="Mum fiyatına yakala (Mıknatıs)" aria-label="Mum fiyatına yakala" onClick={onToggleMagnet}><Magnet size={17} /></button>
      <button type="button" className={`tool ${mode === 'edit' ? 'active' : ''}`} aria-pressed={mode === 'edit'}
        title="Çizimleri düzenle" aria-label="Çizimleri düzenle" onClick={() => pick('edit')}><GitCommitHorizontal size={18} /></button>
    </aside>
  );
}
