import {
  createStudyInstance, normalizeHex, SOURCE_OPTIONS,
  type IndicatorCategory, type IndicatorSpec, type InputDef, type LineStyleName, type SourceType, type StudyInstance,
} from './types';

const VALID_SOURCES = new Set<string>(SOURCE_OPTIONS.map(o => o.value));
const VALID_LINE_STYLES = new Set<string>(['solid', 'dashed', 'dotted']);
const VALID_WIDTHS = new Set<number>([1, 2, 3, 4]);

const maTypeOptions = [
  { value: 'SMA', label: 'SMA' },
  { value: 'EMA', label: 'EMA' },
  { value: 'WMA', label: 'WMA' },
  { value: 'RMA', label: 'RMA' },
  { value: 'HMA', label: 'HMA' },
] as const;

const maOptionalOptions = [
  { value: 'NONE', label: 'Yok' },
  ...maTypeOptions,
] as const;

const srcInput = (def: 'close' | 'hlc3' | 'hl2' = 'close'): InputDef =>
  ({ key: 'source', label: 'Kaynak', type: 'source', default: def });

const lenInput = (def: number, label = 'Uzunluk', min = 1, max = 500): InputDef =>
  ({ key: 'length', label, type: 'number', default: def, min, max, step: 1 });

function maSpec(
  id: string, name: string, shortName: string, englishName: string,
  defaultLen: number, color: string, extraInputs: InputDef[] = [], keywords: string[] = [],
): IndicatorSpec {
  return {
    id, name, shortName, englishName, category: 'ma', pane: 'main', format: 'price',
    inputs: [lenInput(defaultLen), srcInput(), ...extraInputs],
    plots: [{ key: 'value', label: shortName, kind: 'line', defaultColor: color, defaultWidth: 2 }],
    keywords,
  };
}

function oscSpec(
  id: string, name: string, shortName: string, englishName: string,
  category: IndicatorCategory, inputs: InputDef[],
  plotColor: string, plotLabel: string,
  lower: number, mid: number, upper: number,
  bounds: [number, number], overMax: number, underMin: number,
  extraPlots: IndicatorSpec['plots'] = [],
  keywords: string[] = [],
  thresholdBounds: { min: number; max: number; step: number } = { min: -500, max: 500, step: 1 },
): IndicatorSpec {
  return {
    id, name, shortName, englishName, category, pane: 'sub', format: 'oscillator', bounds,
    inputs: [
      ...inputs,
      { key: 'upper', label: 'Üst eşik', type: 'number', default: upper, ...thresholdBounds },
      { key: 'lower', label: 'Alt eşik', type: 'number', default: lower, ...thresholdBounds },
    ],
    plots: [{ key: 'value', label: plotLabel, kind: 'line', defaultColor: plotColor, defaultWidth: 2 }, ...extraPlots],
    levels: [
      { key: 'upper', label: 'Üst bant', inputKey: 'upper', defaultValue: upper, defaultColor: '#74859db8', defaultLineStyle: 'dashed', defaultVisible: true },
      { key: 'mid', label: 'Orta çizgi', defaultValue: mid, defaultColor: '#74859d6e', defaultLineStyle: 'dotted', defaultVisible: true },
      { key: 'lower', label: 'Alt bant', inputKey: 'lower', defaultValue: lower, defaultColor: '#74859db8', defaultLineStyle: 'dashed', defaultVisible: true },
    ],
    fill: {
      kind: 'band', label: 'Arka plan dolgusu', upperPlot: 'value',
      upperInputKey: 'upper', lowerInputKey: 'lower', upperDefault: upper, lowerDefault: lower,
      defaultColor: '#7e57c2', defaultOpacity: 0.14,
      extremes: {
        plot: 'value', overColor: '#26a69a', underColor: '#ef5350',
        overLineColor: '#26a69a', underLineColor: '#ef5350',
        overMax, underMin, defaultOpacity: 0.56,
      },
    },
    keywords,
  };
}

export const INDICATORS: IndicatorSpec[] = [
  // ── 1. Hareketli Ortalamalar (10) ──
  maSpec('sma', 'Basit Hareketli Ortalama (SMA)', 'SMA', 'Moving Average Simple', 20, '#2962ff', [], ['moving average', 'basit']),
  maSpec('ema', 'Üssel Hareketli Ortalama (EMA)', 'EMA', 'Moving Average Exponential', 20, '#ff9800', [], ['exponential', 'üssel']),
  maSpec('wma', 'Ağırlıklı Hareketli Ortalama (WMA)', 'WMA', 'Moving Average Weighted', 20, '#26a69a', [], ['weighted']),
  maSpec('rma', 'Düzleştirilmiş Hareketli Ortalama (RMA / SMMA)', 'RMA', 'Smoothed Moving Average', 14, '#ab47bc', [], ['smma', 'wilder']),
  maSpec('hma', 'Hull Hareketli Ortalama (HMA)', 'HMA', 'Hull Moving Average', 9, '#00bcd4', [], ['hull']),
  maSpec('dema', 'Çift Üssel Ortalama (DEMA)', 'DEMA', 'Double EMA', 9, '#66bb6a', [], ['double']),
  maSpec('tema', 'Üçlü Üssel Ortalama (TEMA)', 'TEMA', 'Triple EMA', 9, '#ec407a', [], ['triple']),
  maSpec('vwma', 'Hacim Ağırlıklı Ortalama (VWMA)', 'VWMA', 'Volume Weighted Moving Average', 20, '#42a5f5', [], ['hacim']),
  maSpec('alma', 'Arnaud Legoux Ortalaması (ALMA)', 'ALMA', 'Arnaud Legoux Moving Average', 9, '#ffeb3b', [
    { key: 'offset', label: 'Ofset', type: 'number', default: 0.85, min: 0, max: 1, step: 0.05 },
    { key: 'sigma', label: 'Sigma', type: 'number', default: 6, min: 0.1, max: 50, step: 0.5 },
  ], ['arnaud', 'legoux']),
  {
    id: 'lsma', name: 'En Küçük Kareler Ortalaması (LSMA)', shortName: 'LSMA', englishName: 'Least Squares Moving Average',
    category: 'ma', pane: 'main', format: 'price',
    inputs: [lenInput(25, 'Uzunluk', 2), srcInput()],
    plots: [{ key: 'value', label: 'LSMA', kind: 'line', defaultColor: '#f06292', defaultWidth: 2 }],
    keywords: ['linear regression', 'linreg'],
  },

  // ── 2. Trend ve Kanallar (6) ──
  {
    id: 'supertrend', name: 'SuperTrend', shortName: 'SuperTrend', englishName: 'SuperTrend',
    category: 'trend', pane: 'main', format: 'price',
    inputs: [
      { key: 'atrLength', label: 'ATR uzunluğu', type: 'number', default: 10, min: 1, max: 200, step: 1 },
      { key: 'factor', label: 'Çarpan', type: 'number', default: 3, min: 0.1, max: 20, step: 0.1 },
    ],
    plots: [{
      key: 'value', label: 'SuperTrend', kind: 'line', defaultColor: '#26a69a', defaultColor2: '#ef5350',
      defaultWidth: 2, twoToneLabels: ['Yükseliş', 'Düşüş'], trendFlip: true,
    }],
    keywords: ['trend', 'atr', 'durum'],
  },
  {
    id: 'ichimoku', name: 'Ichimoku Bulutu', shortName: 'Ichimoku', englishName: 'Ichimoku Cloud',
    category: 'trend', pane: 'main', format: 'price',
    inputs: [
      { key: 'conversionPeriods', label: 'Dönüşüm çizgisi', type: 'number', default: 9, min: 1, max: 200, step: 1 },
      { key: 'basePeriods', label: 'Taban çizgisi', type: 'number', default: 26, min: 1, max: 200, step: 1 },
      { key: 'laggingSpan2Periods', label: 'Öncü aralık B', type: 'number', default: 52, min: 1, max: 500, step: 1 },
      { key: 'displacement', label: 'Kaydırma', type: 'number', default: 26, min: 1, max: 200, step: 1 },
    ],
    plots: [
      { key: 'conversion', label: 'Tenkan', kind: 'line', defaultColor: '#2962ff', defaultWidth: 1, defaultAxisLabel: false },
      { key: 'base', label: 'Kijun', kind: 'line', defaultColor: '#ef5350', defaultWidth: 1, defaultAxisLabel: false },
      { key: 'chikou', label: 'Chikou', kind: 'line', defaultColor: '#43a047', defaultWidth: 1, defaultAxisLabel: false },
      { key: 'spanA', label: 'Senkou A', kind: 'line', defaultColor: '#26a69a', defaultWidth: 1, defaultAxisLabel: false },
      { key: 'spanB', label: 'Senkou B', kind: 'line', defaultColor: '#ef5350', defaultWidth: 1, defaultAxisLabel: false },
    ],
    fill: {
      kind: 'cloud', label: 'Kumo bulutu', upperPlot: 'spanA', lowerPlot: 'spanB',
      defaultColor: '#26a69a', bearishColor: '#ef5350', defaultOpacity: 0.16,
    },
    keywords: ['cloud', 'kumo', 'tenkan', 'kijun'],
  },
  {
    id: 'psar', name: 'Parabolik SAR', shortName: 'SAR', englishName: 'Parabolic SAR',
    category: 'trend', pane: 'main', format: 'price',
    inputs: [
      { key: 'start', label: 'Başlangıç', type: 'number', default: 0.02, min: 0.001, max: 0.5, step: 0.01 },
      { key: 'increment', label: 'Artış', type: 'number', default: 0.02, min: 0.001, max: 0.5, step: 0.01 },
      { key: 'maximum', label: 'Azami', type: 'number', default: 0.2, min: 0.01, max: 1, step: 0.01 },
    ],
    plots: [{
      key: 'value', label: 'SAR', kind: 'dots', defaultColor: '#26a69a', defaultColor2: '#ef5350',
      defaultWidth: 2, twoToneLabels: ['Yükseliş noktası', 'Düşüş noktası'],
    }],
    keywords: ['parabolic', 'stop', 'reverse', 'nokta'],
  },
  {
    id: 'alligator', name: 'Williams Alligator', shortName: 'Alligator', englishName: 'Williams Alligator',
    category: 'trend', pane: 'main', format: 'price',
    inputs: [
      { key: 'jawLength', label: 'Çene (Jaw)', type: 'number', default: 13, min: 1, max: 200, step: 1 },
      { key: 'teethLength', label: 'Dişler (Teeth)', type: 'number', default: 8, min: 1, max: 200, step: 1 },
      { key: 'lipsLength', label: 'Dudaklar (Lips)', type: 'number', default: 5, min: 1, max: 200, step: 1 },
    ],
    plots: [
      { key: 'jaw', label: 'Çene', kind: 'line', defaultColor: '#2962ff', defaultWidth: 1, defaultAxisLabel: false },
      { key: 'teeth', label: 'Dişler', kind: 'line', defaultColor: '#ef5350', defaultWidth: 1, defaultAxisLabel: false },
      { key: 'lips', label: 'Dudaklar', kind: 'line', defaultColor: '#26a69a', defaultWidth: 1, defaultAxisLabel: false },
    ],
    keywords: ['bill williams', 'timsah'],
  },
  {
    id: 'pivotPoints', name: 'Pivot Noktaları (Standart)', shortName: 'Pivot', englishName: 'Pivot Points Standard',
    category: 'trend', pane: 'main', format: 'price',
    inputs: [
      { key: 'showSR2', label: 'R2 / S2 göster', type: 'boolean', default: true },
    ],
    plots: [
      { key: 'p', label: 'P', kind: 'line', defaultColor: '#ffeb3b', defaultWidth: 1, defaultLineStyle: 'dashed', defaultAxisLabel: true },
      { key: 'r1', label: 'R1', kind: 'line', defaultColor: '#ef5350', defaultWidth: 1, defaultLineStyle: 'dotted', defaultAxisLabel: false },
      { key: 's1', label: 'S1', kind: 'line', defaultColor: '#26a69a', defaultWidth: 1, defaultLineStyle: 'dotted', defaultAxisLabel: false },
      { key: 'r2', label: 'R2', kind: 'line', defaultColor: '#ef5350', defaultWidth: 1, defaultLineStyle: 'dotted', defaultAxisLabel: false },
      { key: 's2', label: 'S2', kind: 'line', defaultColor: '#26a69a', defaultWidth: 1, defaultLineStyle: 'dotted', defaultAxisLabel: false },
    ],
    keywords: ['destek', 'direnç', 'support', 'resistance'],
  },
  {
    id: 'vwap', name: 'VWAP (±1σ Bantlı)', shortName: 'VWAP', englishName: 'Volume Weighted Average Price',
    category: 'trend', pane: 'main', format: 'price',
    inputs: [
      { key: 'anchor', label: 'Çapa dönemi', type: 'select', default: 'day', options: [
        { value: 'day', label: 'Günlük seans' },
        { value: 'week', label: 'Haftalık' },
        { value: 'month', label: 'Aylık' },
      ] },
      { key: 'showBands', label: 'Standart sapma bantları', type: 'boolean', default: true },
      { key: 'mult', label: 'Bant çarpanı', type: 'number', default: 1, min: 0.25, max: 5, step: 0.25 },
    ],
    plots: [
      { key: 'vwap', label: 'VWAP', kind: 'line', defaultColor: '#c58af9', defaultWidth: 2 },
      { key: 'upper', label: '+σ', kind: 'line', defaultColor: '#26a69a', defaultWidth: 1, defaultAxisLabel: false },
      { key: 'lower', label: '−σ', kind: 'line', defaultColor: '#26a69a', defaultWidth: 1, defaultAxisLabel: false },
    ],
    fill: { kind: 'between', label: 'Bant dolgusu', upperPlot: 'upper', lowerPlot: 'lower', defaultColor: '#c58af9', defaultOpacity: 0.08 },
    keywords: ['hacim ağırlıklı ortalama fiyat'],
  },

  // ── 3. Oynaklık ve Bantlar (10) ──
  {
    id: 'bb', name: 'Bollinger Bantları (BB)', shortName: 'BB', englishName: 'Bollinger Bands',
    category: 'volatility', pane: 'main', format: 'price',
    inputs: [
      lenInput(20),
      srcInput(),
      { key: 'mult', label: 'StdSapma', type: 'number', default: 2, min: 0.1, max: 10, step: 0.1 },
    ],
    plots: [
      { key: 'basis', label: 'Temel', kind: 'line', defaultColor: '#ff9800', defaultWidth: 1 },
      { key: 'upper', label: 'Üst', kind: 'line', defaultColor: '#2962ff', defaultWidth: 1, defaultAxisLabel: false },
      { key: 'lower', label: 'Alt', kind: 'line', defaultColor: '#2962ff', defaultWidth: 1, defaultAxisLabel: false },
    ],
    fill: { kind: 'between', label: 'Arka plan', upperPlot: 'upper', lowerPlot: 'lower', defaultColor: '#2962ff', defaultOpacity: 0.10 },
    keywords: ['bollinger bands'],
  },
  {
    id: 'kc', name: 'Keltner Kanalları (KC)', shortName: 'KC', englishName: 'Keltner Channels',
    category: 'volatility', pane: 'main', format: 'price',
    inputs: [
      lenInput(20),
      { key: 'mult', label: 'Çarpan', type: 'number', default: 2, min: 0.1, max: 10, step: 0.1 },
      srcInput(),
      { key: 'useEma', label: 'Üssel MA kullan', type: 'boolean', default: true },
      { key: 'atrLength', label: 'ATR uzunluğu', type: 'number', default: 10, min: 1, max: 200, step: 1 },
    ],
    plots: [
      { key: 'basis', label: 'Temel', kind: 'line', defaultColor: '#2962ff', defaultWidth: 1 },
      { key: 'upper', label: 'Üst', kind: 'line', defaultColor: '#2962ff', defaultWidth: 1, defaultAxisLabel: false },
      { key: 'lower', label: 'Alt', kind: 'line', defaultColor: '#2962ff', defaultWidth: 1, defaultAxisLabel: false },
    ],
    fill: { kind: 'between', label: 'Kanal dolgusu', upperPlot: 'upper', lowerPlot: 'lower', defaultColor: '#2962ff', defaultOpacity: 0.09 },
    keywords: ['keltner channels', 'squeeze'],
  },
  {
    id: 'dc', name: 'Donchian Kanalları (DC)', shortName: 'DC', englishName: 'Donchian Channels',
    category: 'volatility', pane: 'main', format: 'price',
    inputs: [lenInput(20)],
    plots: [
      { key: 'basis', label: 'Temel', kind: 'line', defaultColor: '#ff9800', defaultWidth: 1 },
      { key: 'upper', label: 'Üst', kind: 'line', defaultColor: '#2962ff', defaultWidth: 1, defaultAxisLabel: false },
      { key: 'lower', label: 'Alt', kind: 'line', defaultColor: '#2962ff', defaultWidth: 1, defaultAxisLabel: false },
    ],
    fill: { kind: 'between', label: 'Kanal dolgusu', upperPlot: 'upper', lowerPlot: 'lower', defaultColor: '#2962ff', defaultOpacity: 0.08 },
    keywords: ['donchian', 'kaplumbağa', 'turtle'],
  },
  {
    id: 'envelopes', name: 'Hareketli Ortalama Zarfları (Env)', shortName: 'Env', englishName: 'Moving Average Envelopes',
    category: 'volatility', pane: 'main', format: 'price',
    inputs: [
      lenInput(20),
      { key: 'percent', label: 'Yüzde %', type: 'number', default: 5, min: 0.1, max: 100, step: 0.5 },
      srcInput(),
      { key: 'useEma', label: 'Üssel', type: 'boolean', default: false },
    ],
    plots: [
      { key: 'basis', label: 'Temel', kind: 'line', defaultColor: '#ff9800', defaultWidth: 1 },
      { key: 'upper', label: 'Üst', kind: 'line', defaultColor: '#2962ff', defaultWidth: 1, defaultAxisLabel: false },
      { key: 'lower', label: 'Alt', kind: 'line', defaultColor: '#2962ff', defaultWidth: 1, defaultAxisLabel: false },
    ],
    fill: { kind: 'between', label: 'Zarf dolgusu', upperPlot: 'upper', lowerPlot: 'lower', defaultColor: '#2962ff', defaultOpacity: 0.07 },
    keywords: ['envelopes'],
  },
  {
    id: 'bbw', name: 'Bollinger Bant Genişliği (BBW)', shortName: 'BBW', englishName: 'Bollinger Bands Width',
    category: 'volatility', pane: 'sub', format: 'oscillator',
    inputs: [lenInput(20), srcInput(), { key: 'mult', label: 'StdSapma', type: 'number', default: 2, min: 0.1, max: 10, step: 0.1 }],
    plots: [{ key: 'value', label: 'BBW', kind: 'line', defaultColor: '#26a69a', defaultWidth: 2 }],
    keywords: ['bollinger width', 'sıkışma', 'squeeze'],
  },
  oscSpec('bbp', 'Bollinger Bantları %B (BB %B)', 'BB %B', 'Bollinger Bands %B', 'volatility',
    [lenInput(20), srcInput(), { key: 'mult', label: 'StdSapma', type: 'number', default: 2, min: 0.1, max: 10, step: 0.1 }],
    '#2962ff', '%B', 0, 0.5, 1, [-0.15, 1.15], 1.35, -0.35, [], ['bollinger percent'],
    { min: -2, max: 3, step: 0.1 }),
  {
    id: 'atr', name: 'Ortalama Gerçek Aralık (ATR)', shortName: 'ATR', englishName: 'Average True Range',
    category: 'volatility', pane: 'sub', format: 'price',
    inputs: [
      lenInput(14),
      { key: 'smoothing', label: 'Düzleştirme', type: 'select', default: 'RMA', options: maTypeOptions },
    ],
    plots: [{ key: 'value', label: 'ATR', kind: 'line', defaultColor: '#b71c1c', defaultWidth: 2 }],
    keywords: ['average true range'],
  },
  {
    id: 'natr', name: 'Normalize ATR (NATR %)', shortName: 'NATR', englishName: 'Normalized Average True Range',
    category: 'volatility', pane: 'sub', format: 'oscillator',
    inputs: [lenInput(14)],
    plots: [{ key: 'value', label: 'NATR %', kind: 'line', defaultColor: '#ff9800', defaultWidth: 2 }],
    keywords: ['atr percent'],
  },
  {
    id: 'hv', name: 'Tarihsel Oynaklık (HV)', shortName: 'HV', englishName: 'Historical Volatility',
    category: 'volatility', pane: 'sub', format: 'oscillator',
    inputs: [lenInput(10, 'Uzunluk', 2)],
    plots: [{ key: 'value', label: 'HV %', kind: 'line', defaultColor: '#42a5f5', defaultWidth: 2 }],
    keywords: ['historical volatility'],
  },
  oscSpec('chop', 'Dalgalanma İndeksi (CHOP)', 'CHOP', 'Choppiness Index', 'volatility',
    [lenInput(14, 'Uzunluk', 2)], '#2962ff', 'CHOP', 38.2, 50, 61.8, [20, 80], 85, 15, [], ['choppiness', 'yatay']),

  // ── 4. Momentum ve Osilatörler (26) ──
  {
    id: 'rsi', name: 'Göreceli Güç İndeksi (RSI)', shortName: 'RSI', englishName: 'Relative Strength Index',
    category: 'momentum', pane: 'sub', format: 'oscillator', bounds: [22, 78],
    inputs: [
      lenInput(14, 'RSI uzunluğu'),
      srcInput(),
      { key: 'maType', label: 'MA türü', type: 'select', default: 'SMA', options: maOptionalOptions },
      { key: 'maLength', label: 'MA uzunluğu', type: 'number', default: 14, min: 1, max: 200, step: 1 },
      { key: 'upper', label: 'Üst bant', type: 'number', default: 70, min: 50, max: 100, step: 1 },
      { key: 'lower', label: 'Alt bant', type: 'number', default: 30, min: 0, max: 50, step: 1 },
    ],
    plots: [
      { key: 'value', label: 'RSI', kind: 'line', defaultColor: '#7e57c2', defaultWidth: 2 },
      { key: 'ma', label: 'RSI MA', kind: 'line', defaultColor: '#f2c94c', defaultWidth: 1, defaultAxisLabel: true },
    ],
    levels: [
      { key: 'upper', label: 'Üst bant', inputKey: 'upper', defaultValue: 70, defaultColor: '#74859db8', defaultLineStyle: 'dashed', defaultVisible: true },
      { key: 'mid', label: 'Orta bant', defaultValue: 50, defaultColor: '#74859d6e', defaultLineStyle: 'dotted', defaultVisible: true },
      { key: 'lower', label: 'Alt bant', inputKey: 'lower', defaultValue: 30, defaultColor: '#74859db8', defaultLineStyle: 'dashed', defaultVisible: true },
    ],
    fill: {
      kind: 'band', label: 'RSI arka plan dolgusu', upperPlot: 'value',
      upperInputKey: 'upper', lowerInputKey: 'lower', upperDefault: 70, lowerDefault: 30,
      defaultColor: '#7e57c2', defaultOpacity: 0.14,
      extremes: {
        plot: 'value', overColor: '#26a69a', underColor: '#ef5350',
        overLineColor: '#26a69a', underLineColor: '#ef5350',
        overMax: 92, underMin: 8, defaultOpacity: 0.58,
      },
    },
    keywords: ['relative strength index'],
  },
  {
    id: 'macd', name: 'MACD (12, 26, 9)', shortName: 'MACD', englishName: 'Moving Average Convergence Divergence',
    category: 'momentum', pane: 'sub', format: 'price',
    inputs: [
      { key: 'fastLength', label: 'Hızlı uzunluk', type: 'number', default: 12, min: 1, max: 200, step: 1 },
      { key: 'slowLength', label: 'Yavaş uzunluk', type: 'number', default: 26, min: 1, max: 500, step: 1 },
      srcInput(),
      { key: 'signalLength', label: 'Sinyal düzeltmesi', type: 'number', default: 9, min: 1, max: 200, step: 1 },
    ],
    plots: [
      {
        key: 'hist', label: 'Histogram', kind: 'histogram', defaultColor: '#26a69a',
        histogramPalette: ['#26a69a', '#b2dfdb', '#ff5252', '#ffcdd2'],
      },
      { key: 'macd', label: 'MACD', kind: 'line', defaultColor: '#2962ff', defaultWidth: 2 },
      { key: 'signal', label: 'Sinyal', kind: 'line', defaultColor: '#ff6d00', defaultWidth: 1 },
    ],
    levels: [
      { key: 'zero', label: 'Sıfır çizgisi', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true },
    ],
    keywords: ['moving average convergence divergence'],
  },
  oscSpec('stoch', 'Stokastik (Stoch)', 'Stoch', 'Stochastic', 'momentum', [
    { key: 'kLength', label: '%K uzunluğu', type: 'number', default: 14, min: 1, max: 200, step: 1 },
    { key: 'kSmooth', label: '%K düzeltmesi', type: 'number', default: 3, min: 1, max: 50, step: 1 },
    { key: 'dSmooth', label: '%D düzeltmesi', type: 'number', default: 3, min: 1, max: 50, step: 1 },
  ], '#2962ff', '%K', 20, 50, 80, [15, 85], 96, 4,
    [{ key: 'd', label: '%D', kind: 'line', defaultColor: '#ff6d00', defaultWidth: 1 }],
    ['stochastic']),
  oscSpec('stochRsi', 'Stokastik RSI (Stoch RSI)', 'Stoch RSI', 'Stochastic RSI', 'momentum', [
    { key: 'kSmooth', label: 'K', type: 'number', default: 3, min: 1, max: 50, step: 1 },
    { key: 'dSmooth', label: 'D', type: 'number', default: 3, min: 1, max: 50, step: 1 },
    { key: 'rsiLength', label: 'RSI uzunluğu', type: 'number', default: 14, min: 1, max: 200, step: 1 },
    { key: 'stochLength', label: 'Stokastik uzunluğu', type: 'number', default: 14, min: 1, max: 200, step: 1 },
    srcInput(),
  ], '#2962ff', '%K', 20, 50, 80, [15, 85], 96, 4,
    [{ key: 'd', label: '%D', kind: 'line', defaultColor: '#ff6d00', defaultWidth: 1 }],
    ['stochastic rsi']),
  oscSpec('cci', 'Emtia Kanal Endeksi (CCI)', 'CCI', 'Commodity Channel Index', 'momentum',
    [lenInput(20), srcInput('hlc3')], '#7e57c2', 'CCI', -100, 0, 100, [-125, 125], 200, -200, [], ['commodity channel index']),
  oscSpec('mfi', 'Para Akışı Endeksi (MFI)', 'MFI', 'Money Flow Index', 'momentum',
    [lenInput(14)], '#7e57c2', 'MFI', 20, 50, 80, [15, 85], 96, 4, [], ['money flow index']),
  oscSpec('willr', 'Williams Yüzde Aralığı (%R)', 'Williams %R', 'Williams Percent Range', 'momentum',
    [lenInput(14)], '#2962ff', '%R', -80, -50, -20, [-85, -15], -4, -96, [], ['williams %r', 'wpr']),
  {
    id: 'adx', name: 'Yönlü Hareket / ADX (DMI)', shortName: 'ADX', englishName: 'Directional Movement Index',
    category: 'momentum', pane: 'sub', format: 'oscillator', bounds: [5, 45],
    inputs: [
      { key: 'diLength', label: 'DI uzunluğu', type: 'number', default: 14, min: 1, max: 200, step: 1 },
      { key: 'adxLength', label: 'ADX düzeltmesi', type: 'number', default: 14, min: 1, max: 200, step: 1 },
      { key: 'threshold', label: 'Trend eşiği', type: 'number', default: 25, min: 5, max: 80, step: 1 },
    ],
    plots: [
      { key: 'adx', label: 'ADX', kind: 'line', defaultColor: '#f2c94c', defaultWidth: 2 },
      { key: 'plusDI', label: '+DI', kind: 'line', defaultColor: '#26a69a', defaultWidth: 1 },
      { key: 'minusDI', label: '−DI', kind: 'line', defaultColor: '#ef5350', defaultWidth: 1 },
    ],
    levels: [
      { key: 'threshold', label: 'Trend eşiği', inputKey: 'threshold', defaultValue: 25, defaultColor: '#74859db8', defaultLineStyle: 'dashed', defaultVisible: true },
    ],
    keywords: ['dmi', 'directional movement'],
  },
  {
    id: 'ao', name: 'Awesome Oscillator (AO)', shortName: 'AO', englishName: 'Awesome Oscillator',
    category: 'momentum', pane: 'sub', format: 'price',
    inputs: [
      { key: 'fastLength', label: 'Hızlı dönem', type: 'number', default: 5, min: 1, max: 100, step: 1 },
      { key: 'slowLength', label: 'Yavaş dönem', type: 'number', default: 34, min: 2, max: 200, step: 1 },
    ],
    plots: [{
      key: 'value', label: 'AO', kind: 'histogram', defaultColor: '#26a69a', defaultColor2: '#ef5350',
      twoToneLabels: ['Yükselen', 'Düşen'],
    }],
    levels: [{ key: 'zero', label: 'Sıfır çizgisi', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['bill williams'],
  },
  {
    id: 'ac', name: 'Hızlandırıcı Osilatör (AC)', shortName: 'AC', englishName: 'Accelerator Oscillator',
    category: 'momentum', pane: 'sub', format: 'price',
    inputs: [
      { key: 'fastLength', label: 'Hızlı', type: 'number', default: 5, min: 1, max: 100, step: 1 },
      { key: 'slowLength', label: 'Yavaş', type: 'number', default: 34, min: 2, max: 200, step: 1 },
      { key: 'signalLength', label: 'Sinyal', type: 'number', default: 5, min: 1, max: 100, step: 1 },
    ],
    plots: [{
      key: 'value', label: 'AC', kind: 'histogram', defaultColor: '#26a69a', defaultColor2: '#ef5350',
      twoToneLabels: ['Yükselen', 'Düşen'],
    }],
    levels: [{ key: 'zero', label: 'Sıfır çizgisi', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['accelerator oscillator'],
  },
  {
    id: 'mom', name: 'Momentum (MOM)', shortName: 'MOM', englishName: 'Momentum',
    category: 'momentum', pane: 'sub', format: 'price',
    inputs: [lenInput(10), srcInput()],
    plots: [{ key: 'value', label: 'MOM', kind: 'line', defaultColor: '#2962ff', defaultWidth: 2 }],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['momentum'],
  },
  {
    id: 'roc', name: 'Değişim Oranı (ROC %)', shortName: 'ROC', englishName: 'Rate of Change',
    category: 'momentum', pane: 'sub', format: 'oscillator',
    inputs: [lenInput(9), srcInput()],
    plots: [{ key: 'value', label: 'ROC %', kind: 'line', defaultColor: '#2962ff', defaultWidth: 2 }],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['rate of change'],
  },
  oscSpec('uo', 'Nihai Osilatör (UO)', 'UO', 'Ultimate Oscillator', 'momentum', [
    { key: 'fastLength', label: 'Hızlı', type: 'number', default: 7, min: 1, max: 100, step: 1 },
    { key: 'midLength', label: 'Orta', type: 'number', default: 14, min: 1, max: 200, step: 1 },
    { key: 'slowLength', label: 'Yavaş', type: 'number', default: 28, min: 1, max: 400, step: 1 },
  ], '#ef5350', 'UO', 30, 50, 70, [20, 80], 90, 10, [], ['ultimate oscillator']),
  oscSpec('cmo', 'Chande Momentum Osilatörü (CMO)', 'CMO', 'Chande Momentum Oscillator', 'momentum',
    [lenInput(9), srcInput()], '#2962ff', 'CMO', -50, 0, 50, [-70, 70], 95, -95, [], ['chande']),
  {
    id: 'tsi', name: 'Gerçek Güç İndeksi (TSI)', shortName: 'TSI', englishName: 'True Strength Index',
    category: 'momentum', pane: 'sub', format: 'oscillator',
    inputs: [
      { key: 'longLength', label: 'Uzun uzunluk', type: 'number', default: 25, min: 1, max: 200, step: 1 },
      { key: 'shortLength', label: 'Kısa uzunluk', type: 'number', default: 13, min: 1, max: 200, step: 1 },
      { key: 'signalLength', label: 'Sinyal uzunluğu', type: 'number', default: 13, min: 1, max: 200, step: 1 },
    ],
    plots: [
      { key: 'value', label: 'TSI', kind: 'line', defaultColor: '#2962ff', defaultWidth: 2 },
      { key: 'signal', label: 'Sinyal', kind: 'line', defaultColor: '#e91e63', defaultWidth: 1 },
    ],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['true strength index'],
  },
  {
    id: 'trix', name: 'TRIX', shortName: 'TRIX', englishName: 'TRIX',
    category: 'momentum', pane: 'sub', format: 'oscillator',
    inputs: [
      lenInput(18),
      { key: 'signalLength', label: 'Sinyal', type: 'number', default: 9, min: 1, max: 100, step: 1 },
    ],
    plots: [
      { key: 'value', label: 'TRIX', kind: 'line', defaultColor: '#9c27b0', defaultWidth: 2 },
      { key: 'signal', label: 'Sinyal', kind: 'line', defaultColor: '#ff9800', defaultWidth: 1 },
    ],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['triple exponential'],
  },
  {
    id: 'aroon', name: 'Aroon', shortName: 'Aroon', englishName: 'Aroon',
    category: 'momentum', pane: 'sub', format: 'oscillator', bounds: [0, 100],
    inputs: [lenInput(14)],
    plots: [
      { key: 'up', label: 'Aroon Yukarı', kind: 'line', defaultColor: '#ff6d00', defaultWidth: 2 },
      { key: 'down', label: 'Aroon Aşağı', kind: 'line', defaultColor: '#2962ff', defaultWidth: 2 },
    ],
    levels: [
      { key: 'upper', label: '70', defaultValue: 70, defaultColor: '#74859d80', defaultLineStyle: 'dashed', defaultVisible: true },
      { key: 'lower', label: '30', defaultValue: 30, defaultColor: '#74859d80', defaultLineStyle: 'dashed', defaultVisible: true },
    ],
    keywords: ['aroon'],
  },
  {
    id: 'vortex', name: 'Girdap Göstergesi (Vortex)', shortName: 'VI', englishName: 'Vortex Indicator',
    category: 'momentum', pane: 'sub', format: 'oscillator',
    inputs: [lenInput(14)],
    plots: [
      { key: 'plus', label: 'VI +', kind: 'line', defaultColor: '#2962ff', defaultWidth: 2 },
      { key: 'minus', label: 'VI −', kind: 'line', defaultColor: '#e91e63', defaultWidth: 2 },
    ],
    levels: [{ key: 'one', label: '1.0', defaultValue: 1, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['vortex'],
  },
  {
    id: 'fisher', name: 'Fisher Dönüşümü (Fisher)', shortName: 'Fisher', englishName: 'Fisher Transform',
    category: 'momentum', pane: 'sub', format: 'oscillator',
    inputs: [lenInput(9, 'Uzunluk', 2)],
    plots: [
      { key: 'value', label: 'Fisher', kind: 'line', defaultColor: '#2962ff', defaultWidth: 2 },
      { key: 'trigger', label: 'Tetik', kind: 'line', defaultColor: '#ff6d00', defaultWidth: 1 },
    ],
    levels: [
      { key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true },
    ],
    keywords: ['ehlers', 'fisher transform'],
  },
  {
    id: 'kst', name: 'Know Sure Thing (KST)', shortName: 'KST', englishName: 'Know Sure Thing',
    category: 'momentum', pane: 'sub', format: 'oscillator',
    inputs: [{ key: 'signalLength', label: 'Sinyal', type: 'number', default: 9, min: 1, max: 100, step: 1 }],
    plots: [
      { key: 'value', label: 'KST', kind: 'line', defaultColor: '#26a69a', defaultWidth: 2 },
      { key: 'signal', label: 'Sinyal', kind: 'line', defaultColor: '#ef5350', defaultWidth: 1 },
    ],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['pring', 'know sure thing'],
  },
  {
    id: 'dpo', name: 'Trendden Arındırılmış Fiyat (DPO)', shortName: 'DPO', englishName: 'Detrended Price Oscillator',
    category: 'momentum', pane: 'sub', format: 'price',
    inputs: [lenInput(21, 'Uzunluk', 2)],
    plots: [{ key: 'value', label: 'DPO', kind: 'line', defaultColor: '#26a69a', defaultWidth: 2 }],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['detrended price oscillator'],
  },
  {
    id: 'bop', name: 'Güç Dengesi (BOP)', shortName: 'BOP', englishName: 'Balance of Power',
    category: 'momentum', pane: 'sub', format: 'oscillator', bounds: [-1, 1],
    inputs: [{ key: 'smooth', label: 'Düzeltme', type: 'number', default: 1, min: 1, max: 50, step: 1 }],
    plots: [{
      key: 'value', label: 'BOP', kind: 'histogram', defaultColor: '#26a69a', defaultColor2: '#ef5350',
      twoToneLabels: ['Alıcı baskın', 'Satıcı baskın'],
    }],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['balance of power'],
  },
  {
    id: 'coppock', name: 'Coppock Eğrisi', shortName: 'Coppock', englishName: 'Coppock Curve',
    category: 'momentum', pane: 'sub', format: 'oscillator',
    inputs: [
      { key: 'wmaLength', label: 'WMA uzunluğu', type: 'number', default: 10, min: 1, max: 100, step: 1 },
      { key: 'longRoc', label: 'Uzun ROC', type: 'number', default: 14, min: 1, max: 100, step: 1 },
      { key: 'shortRoc', label: 'Kısa ROC', type: 'number', default: 11, min: 1, max: 100, step: 1 },
    ],
    plots: [{ key: 'value', label: 'Coppock', kind: 'line', defaultColor: '#2962ff', defaultWidth: 2 }],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['coppock curve'],
  },
  {
    id: 'elderRay', name: 'Boğa / Ayı Gücü (Elder-Ray)', shortName: 'BBP', englishName: 'Bull Bear Power',
    category: 'momentum', pane: 'sub', format: 'price',
    inputs: [lenInput(13)],
    plots: [
      { key: 'bull', label: 'Boğa', kind: 'line', defaultColor: '#26a69a', defaultWidth: 2 },
      { key: 'bear', label: 'Ayı', kind: 'line', defaultColor: '#ef5350', defaultWidth: 2 },
    ],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['bull bear power', 'elder ray'],
  },
  {
    id: 'smi', name: 'SMI Ergodik Osilatör', shortName: 'SMIO', englishName: 'SMI Ergodic Oscillator',
    category: 'momentum', pane: 'sub', format: 'oscillator',
    inputs: [
      { key: 'shortLength', label: 'Kısa uzunluk', type: 'number', default: 5, min: 1, max: 100, step: 1 },
      { key: 'longLength', label: 'Uzun uzunluk', type: 'number', default: 20, min: 1, max: 200, step: 1 },
      { key: 'signalLength', label: 'Sinyal uzunluğu', type: 'number', default: 5, min: 1, max: 100, step: 1 },
    ],
    plots: [
      {
        key: 'value', label: 'SMIO', kind: 'histogram', defaultColor: '#26a69a', defaultColor2: '#ef5350',
        twoToneLabels: ['Yükselen', 'Düşen'],
      },
      { key: 'smi', label: 'SMI', kind: 'line', defaultColor: '#2962ff', defaultWidth: 2, defaultVisible: false },
      { key: 'signal', label: 'Sinyal', kind: 'line', defaultColor: '#ff6d00', defaultWidth: 1, defaultVisible: false },
    ],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['smi ergodic'],
  },
  {
    id: 'rvi', name: 'Göreceli Canlılık İndeksi (RVI)', shortName: 'RVGI', englishName: 'Relative Vigor Index',
    category: 'momentum', pane: 'sub', format: 'oscillator',
    inputs: [lenInput(10)],
    plots: [
      { key: 'value', label: 'RVGI', kind: 'line', defaultColor: '#26a69a', defaultWidth: 2 },
      { key: 'signal', label: 'Sinyal', kind: 'line', defaultColor: '#ef5350', defaultWidth: 1 },
    ],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['relative vigor index'],
  },

  // ── 5. Hacim (11) ──
  {
    id: 'volume', name: 'İşlem Hacmi (Volume)', shortName: 'Hacim', englishName: 'Volume',
    category: 'volume', pane: 'main', singleton: true, format: 'volume',
    inputs: [
      { key: 'showMa', label: 'Hacim MA göster', type: 'boolean', default: false },
      { key: 'maLength', label: 'Hacim MA uzunluğu', type: 'number', default: 20, min: 1, max: 200, step: 1 },
    ],
    plots: [
      { key: 'volume', label: 'Hacim', kind: 'histogram', defaultColor: '#26a69a', defaultColor2: '#ef5350', twoToneLabels: ['Yükseliş mumu', 'Düşüş mumu'] },
      { key: 'ma', label: 'Hacim MA', kind: 'line', defaultColor: '#ff9800', defaultWidth: 1, defaultAxisLabel: false },
    ],
    fill: { kind: 'band', label: 'Bar şeffaflığı', defaultColor: '#26a69a', defaultOpacity: 0.32 },
    keywords: ['hacim', 'volume'],
  },
  {
    id: 'delta', name: 'Hacim Deltası (Alış − Satış)', shortName: 'Delta', englishName: 'Volume Delta',
    category: 'volume', pane: 'sub', singleton: true, format: 'volume',
    inputs: [],
    plots: [
      { key: 'delta', label: 'Δ', kind: 'histogram', defaultColor: '#4ec7ae', defaultColor2: '#ef7987', twoToneLabels: ['Pozitif delta', 'Negatif delta'] },
    ],
    levels: [{ key: 'zero', label: 'Sıfır çizgisi', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dashed', defaultVisible: true }],
    keywords: ['delta', 'orderflow', 'cvd'],
  },
  {
    id: 'obv', name: 'Denge İşlem Hacmi (OBV)', shortName: 'OBV', englishName: 'On Balance Volume',
    category: 'volume', pane: 'sub', format: 'volume',
    inputs: [
      { key: 'maType', label: 'MA türü', type: 'select', default: 'SMA', options: maOptionalOptions },
      { key: 'maLength', label: 'MA uzunluğu', type: 'number', default: 20, min: 1, max: 200, step: 1 },
    ],
    plots: [
      { key: 'value', label: 'OBV', kind: 'line', defaultColor: '#2962ff', defaultWidth: 2 },
      { key: 'ma', label: 'OBV MA', kind: 'line', defaultColor: '#f2c94c', defaultWidth: 1 },
    ],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d6e', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['on balance volume'],
  },
  {
    id: 'cmf', name: 'Chaikin Para Akışı (CMF)', shortName: 'CMF', englishName: 'Chaikin Money Flow',
    category: 'volume', pane: 'sub', format: 'oscillator', bounds: [-0.35, 0.35],
    inputs: [lenInput(20)],
    plots: [{ key: 'value', label: 'CMF', kind: 'line', defaultColor: '#43a047', defaultWidth: 2 }],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859db8', defaultLineStyle: 'dashed', defaultVisible: true }],
    fill: {
      kind: 'band', label: 'Pozitif / Negatif dolgu', upperPlot: 'value',
      upperDefault: 0, lowerDefault: 0, defaultColor: '#74859d', defaultOpacity: 0,
      extremes: {
        plot: 'value', overColor: '#26a69a', underColor: '#ef5350',
        overLineColor: '#26a69a', underLineColor: '#ef5350',
        overMax: 0.4, underMin: -0.4, defaultOpacity: 0.45,
      },
    },
    keywords: ['chaikin money flow'],
  },
  {
    id: 'adl', name: 'Birikim / Dağıtım (ADL)', shortName: 'A/D', englishName: 'Accumulation / Distribution',
    category: 'volume', pane: 'sub', format: 'volume',
    inputs: [
      { key: 'showMa', label: 'MA göster', type: 'boolean', default: false },
      { key: 'maLength', label: 'MA uzunluğu', type: 'number', default: 20, min: 1, max: 200, step: 1 },
    ],
    plots: [
      { key: 'value', label: 'ADL', kind: 'line', defaultColor: '#9c27b0', defaultWidth: 2 },
      { key: 'ma', label: 'ADL MA', kind: 'line', defaultColor: '#ff9800', defaultWidth: 1 },
    ],
    keywords: ['accumulation distribution'],
  },
  {
    id: 'chaikinOsc', name: 'Chaikin Osilatörü', shortName: 'Chaikin Osc', englishName: 'Chaikin Oscillator',
    category: 'volume', pane: 'sub', format: 'volume',
    inputs: [
      { key: 'fastLength', label: 'Hızlı uzunluk', type: 'number', default: 3, min: 1, max: 100, step: 1 },
      { key: 'slowLength', label: 'Yavaş uzunluk', type: 'number', default: 10, min: 2, max: 200, step: 1 },
    ],
    plots: [{ key: 'value', label: 'CO', kind: 'line', defaultColor: '#b71c1c', defaultWidth: 2 }],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['chaikin oscillator'],
  },
  {
    id: 'efi', name: 'Elder Güç İndeksi (EFI)', shortName: 'EFI', englishName: "Elder's Force Index",
    category: 'volume', pane: 'sub', format: 'volume',
    inputs: [lenInput(13)],
    plots: [{ key: 'value', label: 'EFI', kind: 'line', defaultColor: '#ab47bc', defaultWidth: 2 }],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['force index'],
  },
  {
    id: 'eom', name: 'Hareket Kolaylığı (EOM)', shortName: 'EOM', englishName: 'Ease of Movement',
    category: 'volume', pane: 'sub', format: 'oscillator',
    inputs: [
      lenInput(14),
      { key: 'divisor', label: 'Bölen', type: 'number', default: 10000, min: 1, max: 100000000, step: 1000 },
    ],
    plots: [{ key: 'value', label: 'EOM', kind: 'line', defaultColor: '#43a047', defaultWidth: 2 }],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['ease of movement'],
  },
  {
    id: 'kvo', name: 'Klinger Hacim Osilatörü (KVO)', shortName: 'KVO', englishName: 'Klinger Oscillator',
    category: 'volume', pane: 'sub', format: 'volume',
    inputs: [
      { key: 'fastLength', label: 'Hızlı', type: 'number', default: 34, min: 1, max: 200, step: 1 },
      { key: 'slowLength', label: 'Yavaş', type: 'number', default: 55, min: 2, max: 400, step: 1 },
      { key: 'signalLength', label: 'Sinyal', type: 'number', default: 13, min: 1, max: 100, step: 1 },
    ],
    plots: [
      { key: 'value', label: 'KVO', kind: 'line', defaultColor: '#2962ff', defaultWidth: 2 },
      { key: 'signal', label: 'Sinyal', kind: 'line', defaultColor: '#26a69a', defaultWidth: 1 },
    ],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['klinger'],
  },
  {
    id: 'pvt', name: 'Fiyat Hacim Trendi (PVT)', shortName: 'PVT', englishName: 'Price Volume Trend',
    category: 'volume', pane: 'sub', format: 'volume',
    inputs: [
      { key: 'showMa', label: 'MA göster', type: 'boolean', default: false },
      { key: 'maLength', label: 'MA uzunluğu', type: 'number', default: 20, min: 1, max: 200, step: 1 },
    ],
    plots: [
      { key: 'value', label: 'PVT', kind: 'line', defaultColor: '#2962ff', defaultWidth: 2 },
      { key: 'ma', label: 'PVT MA', kind: 'line', defaultColor: '#ff9800', defaultWidth: 1 },
    ],
    keywords: ['price volume trend'],
  },
  {
    id: 'vosc', name: 'Hacim Osilatörü', shortName: 'Vol Osc', englishName: 'Volume Oscillator',
    category: 'volume', pane: 'sub', format: 'oscillator',
    inputs: [
      { key: 'shortLength', label: 'Kısa uzunluk', type: 'number', default: 5, min: 1, max: 100, step: 1 },
      { key: 'longLength', label: 'Uzun uzunluk', type: 'number', default: 10, min: 2, max: 200, step: 1 },
    ],
    plots: [{ key: 'value', label: 'Vol Osc %', kind: 'line', defaultColor: '#2962ff', defaultWidth: 2 }],
    levels: [{ key: 'zero', label: 'Sıfır', defaultValue: 0, defaultColor: '#74859d80', defaultLineStyle: 'dotted', defaultVisible: true }],
    keywords: ['volume oscillator'],
  },
];

export const INDICATOR_MAP: Record<string, IndicatorSpec> = Object.fromEntries(
  INDICATORS.map(spec => [spec.id, spec]),
);

export const DEFAULT_STUDIES: StudyInstance[] = [
  createStudyInstance(INDICATOR_MAP.volume, { id: 'volume' }),
  createStudyInstance(INDICATOR_MAP.ema, { id: 'ema-20', inputs: { length: 20 } }),
];

const LEGACY_PRESETS: Record<string, { type: string; inputs?: Record<string, number | string | boolean>; plotColors?: Record<string, string> }> = {
  ema50: { type: 'ema', inputs: { length: 50 }, plotColors: { value: '#5bc0eb' } },
  ema200: { type: 'ema', inputs: { length: 200 }, plotColors: { value: '#e980fc' } },
  sma: { type: 'sma', inputs: { length: 50 }, plotColors: { value: '#a4b9ff' } },
  sma200: { type: 'sma', inputs: { length: 200 }, plotColors: { value: '#f4a261' } },
};

function sanitizeColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? normalizeHex(value, fallback) : fallback;
}

function sanitizeLineStyle(value: unknown, fallback: LineStyleName): LineStyleName {
  return typeof value === 'string' && VALID_LINE_STYLES.has(value) ? (value as LineStyleName) : fallback;
}

function sanitizeWidth(value: unknown, fallback: 1 | 2 | 3 | 4): 1 | 2 | 3 | 4 {
  return typeof value === 'number' && VALID_WIDTHS.has(value) ? (value as 1 | 2 | 3 | 4) : fallback;
}

function sanitizeInputValue(def: InputDef, raw: unknown): number | string | boolean {
  switch (def.type) {
    case 'number':
      return typeof raw === 'number' && Number.isFinite(raw)
        ? Math.min(def.max, Math.max(def.min, raw))
        : def.default;
    case 'boolean':
      return typeof raw === 'boolean' ? raw : def.default;
    case 'source':
      return typeof raw === 'string' && VALID_SOURCES.has(raw) ? (raw as SourceType) : def.default;
    case 'select':
      return typeof raw === 'string' && def.options.some(o => o.value === raw) ? raw : def.default;
  }
}

export function normalizeStudies(raw: unknown): StudyInstance[] {
  if (!Array.isArray(raw)) return DEFAULT_STUDIES.map(item => structuredClone(item));
  const out: StudyInstance[] = [];
  const seenIds = new Set<string>();

  for (const entry of raw) {
    if (typeof entry === 'string') {
      const legacy = LEGACY_PRESETS[entry];
      const type = legacy?.type ?? entry;
      const spec = INDICATOR_MAP[type];
      if (!spec) continue;
      const id = spec.singleton ? spec.id : entry;
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      out.push(createStudyInstance(spec, {
        id,
        inputs: legacy?.inputs,
        plotColors: legacy?.plotColors,
      }));
      continue;
    }

    if (entry && typeof entry === 'object' && typeof (entry as StudyInstance).type === 'string') {
      const inst = entry as StudyInstance;
      const spec = INDICATOR_MAP[inst.type];
      if (!spec) continue;
      const rawId = typeof inst.id === 'string' && inst.id.trim() ? inst.id.trim().slice(0, 80) : undefined;
      const base = createStudyInstance(spec, { id: spec.singleton ? spec.id : rawId });
      if (seenIds.has(base.id)) continue;
      seenIds.add(base.id);

      const mergedInputs = { ...base.inputs };
      if (inst.inputs && typeof inst.inputs === 'object') {
        for (const def of spec.inputs) {
          if (def.key in inst.inputs) {
            mergedInputs[def.key] = sanitizeInputValue(def, inst.inputs[def.key]);
          }
        }
        if (typeof mergedInputs.upper === 'number' && typeof mergedInputs.lower === 'number' && mergedInputs.lower > mergedInputs.upper) {
          const upperDef = spec.inputs.find(d => d.key === 'upper');
          const lowerDef = spec.inputs.find(d => d.key === 'lower');
          mergedInputs.upper = upperDef?.type === 'number' ? upperDef.default : mergedInputs.upper;
          mergedInputs.lower = lowerDef?.type === 'number' ? lowerDef.default : mergedInputs.lower;
        }
      }

      const mergedPlots = { ...base.plots };
      if (inst.plots && typeof inst.plots === 'object') {
        for (const p of spec.plots) {
          const candidate = inst.plots[p.key];
          if (candidate && typeof candidate === 'object') {
            const defPlot = base.plots[p.key];
            mergedPlots[p.key] = {
              visible: typeof candidate.visible === 'boolean' ? candidate.visible : defPlot.visible,
              color: sanitizeColor(candidate.color, defPlot.color),
              ...(defPlot.color2 ? { color2: sanitizeColor(candidate.color2, defPlot.color2) } : {}),
              ...(defPlot.color3 ? { color3: sanitizeColor(candidate.color3, defPlot.color3) } : {}),
              ...(defPlot.color4 ? { color4: sanitizeColor(candidate.color4, defPlot.color4) } : {}),
              width: sanitizeWidth(candidate.width, defPlot.width),
              lineStyle: sanitizeLineStyle(candidate.lineStyle, defPlot.lineStyle),
              axisLabel: typeof candidate.axisLabel === 'boolean' ? candidate.axisLabel : defPlot.axisLabel,
            };
          }
        }
      }

      let mergedLevels = base.levels;
      if (base.levels && inst.levels && typeof inst.levels === 'object') {
        mergedLevels = { ...base.levels };
        for (const lvl of spec.levels ?? []) {
          const candidate = inst.levels[lvl.key];
          if (candidate && typeof candidate === 'object') {
            const defLvl = base.levels[lvl.key];
            mergedLevels[lvl.key] = {
              visible: typeof candidate.visible === 'boolean' ? candidate.visible : defLvl.visible,
              color: sanitizeColor(candidate.color, defLvl.color),
              lineStyle: sanitizeLineStyle(candidate.lineStyle, defLvl.lineStyle),
            };
          }
        }
      }

      let mergedFill = base.fill;
      if (base.fill && inst.fill && typeof inst.fill === 'object') {
        const candidate = inst.fill;
        const opacity = typeof candidate.opacity === 'number' && Number.isFinite(candidate.opacity)
          ? Math.max(0, Math.min(1, candidate.opacity)) : base.fill.opacity;
        const extremeOpacity = typeof candidate.extremeOpacity === 'number' && Number.isFinite(candidate.extremeOpacity)
          ? Math.max(0, Math.min(1, candidate.extremeOpacity)) : base.fill.extremeOpacity;
        mergedFill = {
          visible: typeof candidate.visible === 'boolean' ? candidate.visible : base.fill.visible,
          color: sanitizeColor(candidate.color, base.fill.color),
          opacity,
          ...(base.fill.bearishColor ? { bearishColor: sanitizeColor(candidate.bearishColor, base.fill.bearishColor) } : {}),
          ...(base.fill.overColor ? { overColor: sanitizeColor(candidate.overColor, base.fill.overColor) } : {}),
          ...(base.fill.underColor ? { underColor: sanitizeColor(candidate.underColor, base.fill.underColor) } : {}),
          ...(base.fill.overLineColor ? { overLineColor: sanitizeColor(candidate.overLineColor, base.fill.overLineColor) } : {}),
          ...(base.fill.underLineColor ? { underLineColor: sanitizeColor(candidate.underLineColor, base.fill.underLineColor) } : {}),
          ...(extremeOpacity !== undefined ? { extremeOpacity } : {}),
        };
      }

      out.push({
        id: base.id,
        type: spec.id,
        visible: typeof inst.visible === 'boolean' ? inst.visible : true,
        inputs: mergedInputs,
        plots: mergedPlots,
        ...(mergedLevels ? { levels: mergedLevels } : {}),
        ...(mergedFill ? { fill: mergedFill } : {}),
      });
    }
  }
  return out;
}

export { SOURCE_OPTIONS };
