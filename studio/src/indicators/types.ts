export type IndicatorCategory = 'ma' | 'trend' | 'momentum' | 'volatility' | 'volume';
export type SourceType = 'close' | 'open' | 'high' | 'low' | 'hl2' | 'hlc3' | 'ohlc4';
export type LineStyleName = 'solid' | 'dashed' | 'dotted';

export type InputDef =
  | { key: string; label: string; type: 'number'; default: number; min: number; max: number; step?: number }
  | { key: string; label: string; type: 'source'; default: SourceType }
  | { key: string; label: string; type: 'select'; default: string; options: readonly { value: string; label: string }[] }
  | { key: string; label: string; type: 'boolean'; default: boolean };

export type PlotDef = {
  key: string;
  label: string;
  kind: 'line' | 'histogram' | 'dots';
  defaultColor: string;
  defaultColor2?: string;
  defaultWidth?: 1 | 2 | 3 | 4;
  defaultLineStyle?: LineStyleName;
  defaultVisible?: boolean;
  defaultAxisLabel?: boolean;
  histogramPalette?: [string, string, string, string];
  twoToneLabels?: [string, string];
  trendFlip?: boolean;
};

export type LevelDef = {
  key: string;
  label: string;
  inputKey?: string;
  defaultValue: number;
  defaultColor: string;
  defaultLineStyle: LineStyleName;
  defaultVisible: boolean;
};

export type FillDef = {
  kind: 'band' | 'between' | 'cloud';
  label: string;
  upperPlot?: string;
  lowerPlot?: string;
  upperInputKey?: string;
  lowerInputKey?: string;
  upperDefault?: number;
  lowerDefault?: number;
  defaultColor: string;
  defaultOpacity: number;
  bearishColor?: string;
  extremes?: {
    plot: string;
    overColor: string;
    underColor: string;
    overLineColor: string;
    underLineColor: string;
    overMax: number;
    underMin: number;
    defaultOpacity: number;
  };
};

export type IndicatorSpec = {
  id: string;
  name: string;
  shortName: string;
  englishName: string;
  category: IndicatorCategory;
  pane: 'main' | 'sub';
  singleton?: boolean;
  format?: 'price' | 'oscillator' | 'volume' | 'percent';
  bounds?: [number, number];
  inputs: InputDef[];
  plots: PlotDef[];
  levels?: LevelDef[];
  fill?: FillDef;
  keywords?: string[];
};

export type PlotStyle = {
  visible: boolean;
  color: string;
  color2?: string;
  color3?: string;
  color4?: string;
  width: 1 | 2 | 3 | 4;
  lineStyle: LineStyleName;
  axisLabel: boolean;
};

export type LevelStyle = {
  visible: boolean;
  color: string;
  lineStyle: LineStyleName;
};

export type FillStyle = {
  visible: boolean;
  color: string;
  opacity: number;
  bearishColor?: string;
  overColor?: string;
  underColor?: string;
  overLineColor?: string;
  underLineColor?: string;
  extremeOpacity?: number;
};

export type StudyInstance = {
  id: string;
  type: string;
  visible: boolean;
  inputs: Record<string, number | string | boolean>;
  plots: Record<string, PlotStyle>;
  levels?: Record<string, LevelStyle>;
  fill?: FillStyle;
};

export const CATEGORY_LABELS: Record<IndicatorCategory, string> = {
  ma: 'Hareketli Ortalamalar',
  trend: 'Trend ve Kanallar',
  momentum: 'Momentum ve Osilatörler',
  volatility: 'Oynaklık ve Bantlar',
  volume: 'Hacim',
};

export const SOURCE_OPTIONS: readonly { value: SourceType; label: string }[] = [
  { value: 'close', label: 'Kapanış' },
  { value: 'open', label: 'Açılış' },
  { value: 'high', label: 'Yüksek' },
  { value: 'low', label: 'Düşük' },
  { value: 'hl2', label: '(Y+D)/2' },
  { value: 'hlc3', label: '(Y+D+K)/3' },
  { value: 'ohlc4', label: '(A+Y+D+K)/4' },
];

export const TRADINGVIEW_SWATCHES = [
  '#2962ff', '#26a69a', '#ef5350', '#ff9800',
  '#ab47bc', '#7e57c2', '#00bcd4', '#ffeb3b',
  '#66bb6a', '#f06292', '#42a5f5', '#ec407a',
  '#78909c', '#b2b5be', '#ffffff', '#00e5ff',
] as const;

export function hexToRgba(input: string, alpha: number): string {
  const safeAlpha = Number.isFinite(alpha) ? alpha : 1;
  const a = Math.max(0, Math.min(1, safeAlpha));
  const raw = input.trim();
  if (raw.startsWith('#')) {
    const hex = raw.slice(1);
    let r = 255, g = 255, b = 255;
    if (hex.length === 3 || hex.length === 4) {
      r = parseInt(hex[0] + hex[0], 16);
      g = parseInt(hex[1] + hex[1], 16);
      b = parseInt(hex[2] + hex[2], 16);
    } else if (hex.length >= 6) {
      r = parseInt(hex.slice(0, 2), 16);
      g = parseInt(hex.slice(2, 4), 16);
      b = parseInt(hex.slice(4, 6), 16);
    }
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
    }
  }
  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(raw);
  if (rgbMatch) {
    return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${Number(a.toFixed(3))})`;
  }
  return raw;
}

export function normalizeHex(color: string, fallback = '#2962ff'): string {
  const raw = color.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw.toLowerCase();
  if (/^#[0-9a-fA-F]{8}$/.test(raw)) return raw.slice(0, 7).toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`.toLowerCase();
  }
  return fallback;
}

export function createStudyInstance(
  spec: IndicatorSpec,
  overrides?: {
    id?: string;
    visible?: boolean;
    inputs?: Record<string, number | string | boolean>;
    plotColors?: Record<string, string>;
  },
): StudyInstance {
  const inputs: Record<string, number | string | boolean> = {};
  for (const def of spec.inputs) {
    inputs[def.key] = overrides?.inputs?.[def.key] ?? def.default;
  }

  const plots: Record<string, PlotStyle> = {};
  for (const plot of spec.plots) {
    const pal = plot.histogramPalette;
    plots[plot.key] = {
      visible: plot.defaultVisible ?? true,
      ...(plot.defaultColor2 ? { color2: plot.defaultColor2 } : {}),
      ...(pal ? { color2: pal[1], color3: pal[2], color4: pal[3] } : {}),
      color: overrides?.plotColors?.[plot.key] ?? (pal ? pal[0] : plot.defaultColor),
      width: plot.defaultWidth ?? (plot.kind === 'line' ? 2 : 1),
      lineStyle: plot.defaultLineStyle ?? 'solid',
      axisLabel: plot.defaultAxisLabel ?? true,
    };
  }

  let levels: Record<string, LevelStyle> | undefined;
  if (spec.levels?.length) {
    levels = {};
    for (const lvl of spec.levels) {
      levels[lvl.key] = {
        visible: lvl.defaultVisible,
        color: lvl.defaultColor,
        lineStyle: lvl.defaultLineStyle,
      };
    }
  }

  let fill: FillStyle | undefined;
  if (spec.fill) {
    fill = {
      visible: true,
      color: spec.fill.defaultColor,
      opacity: spec.fill.defaultOpacity,
      ...(spec.fill.bearishColor ? { bearishColor: spec.fill.bearishColor } : {}),
      ...(spec.fill.extremes ? {
        overColor: spec.fill.extremes.overColor,
        underColor: spec.fill.extremes.underColor,
        overLineColor: spec.fill.extremes.overLineColor,
        underLineColor: spec.fill.extremes.underLineColor,
        extremeOpacity: spec.fill.extremes.defaultOpacity,
      } : {}),
    };
  }

  return {
    id: overrides?.id ?? (spec.singleton ? spec.id : `${spec.id}-${Math.random().toString(36).slice(2, 7)}`),
    type: spec.id,
    visible: overrides?.visible ?? true,
    inputs,
    plots,
    ...(levels ? { levels } : {}),
    ...(fill ? { fill } : {}),
  };
}

export function formatInstanceCaption(spec: IndicatorSpec, instance: StudyInstance): string {
  const parts: string[] = [];
  for (const def of spec.inputs) {
    if (def.type === 'number') {
      const v = instance.inputs[def.key] ?? def.default;
      parts.push(String(v));
    } else if (def.type === 'source') {
      const s = String(instance.inputs[def.key] ?? def.default);
      if (s !== String(def.default)) parts.push(s);
    }
    if (parts.length >= 4) break;
  }
  return parts.length ? `${spec.shortName} ${parts.join(' ')}` : spec.shortName;
}
