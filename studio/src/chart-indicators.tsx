import { useLayoutEffect, useRef } from 'react';
import {
  HistogramSeries, LineSeries, LineStyle,
  type IChartApi, type IPaneApi, type IPriceLine, type ISeriesApi, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import { Eye, EyeOff, Settings, X } from 'lucide-react';
import { amount, price, type Bar } from './data';
import { findByTime } from './binary-search';
import { IndicatorFill, type IndicatorFillOptions, type IndicatorFillPoint } from './indicator-paint';
import { INDICATOR_MAP } from './indicators/catalog';
import type { ComputedStudy } from './indicators/compute';
import {
  formatInstanceCaption, hexToRgba,
  type IndicatorSpec, type LevelDef, type LineStyleName, type PlotDef, type StudyInstance,
} from './indicators/types';

function lwLineStyle(style: LineStyleName): LineStyle {
  if (style === 'dashed') return LineStyle.Dashed;
  if (style === 'dotted') return LineStyle.Dotted;
  return LineStyle.Solid;
}

const priceFormat = { type: 'custom' as const, formatter: price, minMove: .00000001 };
const oscillatorNumber = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const valueFormat = { type: 'custom' as const, formatter: (value: number) => oscillatorNumber.format(value), minMove: .01 };
const volumeFormat = { type: 'volume' as const };

type Trace = {
  plot: PlotDef;
  series: ISeriesApi<'Line' | 'Histogram'>;
};

type LevelRef = {
  def: LevelDef;
  line: IPriceLine;
};

type RenderedStudy = {
  instanceId: string;
  spec: IndicatorSpec;
  traces: Trace[];
  levels: LevelRef[];
  fill?: IndicatorFill;
  pane?: IPaneApi<Time>;
};

export type LegendEntry = {
  instanceId: string;
  spec: IndicatorSpec;
  pane: IPaneApi<Time>;
};

function buildFillOptions(spec: IndicatorSpec, instance: StudyInstance): IndicatorFillOptions | undefined {
  const dotsPlot = spec.plots.find(p => p.kind === 'dots');
  const fillDef = spec.fill;
  if (!dotsPlot && !fillDef) return undefined;

  const opts: IndicatorFillOptions = {};
  if (dotsPlot) {
    const pStyle = instance.plots[dotsPlot.key];
    if (pStyle?.visible) {
      opts.dots = {
        upColor: pStyle.color,
        downColor: pStyle.color2 ?? '#ef5350',
        radius: 2.5,
      };
    }
  }

  if (fillDef && instance.fill?.visible) {
    const f = instance.fill;
    if (fillDef.kind === 'between') {
      opts.between = hexToRgba(f.color, f.opacity);
    } else if (fillDef.kind === 'cloud') {
      opts.cloud = {
        bullish: hexToRgba(f.color, f.opacity),
        bearish: hexToRgba(f.bearishColor ?? '#ef5350', f.opacity),
      };
    } else if (fillDef.kind === 'band') {
      const upper = fillDef.upperInputKey ? Number(instance.inputs[fillDef.upperInputKey] ?? fillDef.upperDefault ?? 70) : (fillDef.upperDefault ?? 70);
      const lower = fillDef.lowerInputKey ? Number(instance.inputs[fillDef.lowerInputKey] ?? fillDef.lowerDefault ?? 30) : (fillDef.lowerDefault ?? 30);
      if (f.opacity > 0) {
        opts.band = { lower, upper, color: hexToRgba(f.color, f.opacity) };
      } else {
        opts.band = { lower, upper, color: 'transparent' };
      }
      if (fillDef.extremes) {
        const ext = fillDef.extremes;
        const extOpacity = f.extremeOpacity ?? ext.defaultOpacity;
        const mainPlotStyle = instance.plots[ext.plot];
        const lineVisible = mainPlotStyle?.visible ?? true;
        opts.extremes = {
          over: hexToRgba(f.overColor ?? ext.overColor, extOpacity),
          under: hexToRgba(f.underColor ?? ext.underColor, extOpacity),
          overStart: hexToRgba(f.overColor ?? ext.overColor, Math.min(0.18, extOpacity * 0.3)),
          underStart: hexToRgba(f.underColor ?? ext.underColor, Math.min(0.18, extOpacity * 0.3)),
          ...(lineVisible ? {
            overLine: f.overLineColor ?? ext.overLineColor,
            underLine: f.underLineColor ?? ext.underLineColor,
            lineWidth: mainPlotStyle?.width ?? 2,
          } : {}),
          overMax: ext.overMax,
          underMin: ext.underMin,
        };
      }
    }
  }
  return opts;
}

function pointForBar(
  plot: PlotDef,
  instance: StudyInstance,
  values: readonly (number | null)[],
  dirs: readonly (1 | -1 | null)[] | undefined,
  i: number,
  time: UTCTimestamp,
) {
  const value = values[i];
  const style = instance.plots[plot.key];
  if (value === null || value === undefined || !Number.isFinite(value) || !style) return { time };
  if (plot.kind === 'histogram') {
    if (plot.histogramPalette) {
      const prev = i > 0 ? values[i - 1] : null;
      const color = value >= 0
        ? (prev === null || value >= prev ? style.color : (style.color2 ?? style.color))
        : (prev === null || value < prev ? (style.color3 ?? '#ff5252') : (style.color4 ?? '#ffcdd2'));
      return { time, value, color };
    }
    if (plot.twoToneLabels) {
      const prev = i > 0 ? values[i - 1] : null;
      const rising = instance.type === 'bop' ? value >= 0 : (prev === null || value >= prev);
      return { time, value, color: rising ? style.color : (style.color2 ?? '#ef5350') };
    }
    return { time, value, color: style.color };
  }
  if (plot.trendFlip && dirs) {
    const dir = dirs[i];
    const prevDir = i > 0 ? dirs[i - 1] : null;
    if (prevDir !== null && dir !== null && dir !== prevDir) {
      return { time, value, color: 'transparent' };
    }
    return { time, value, color: dir === -1 ? (style.color2 ?? '#ef5350') : style.color };
  }
  return { time, value };
}

function fillPointAt(
  spec: IndicatorSpec,
  bar: Bar,
  index: number,
  computed: ComputedStudy,
): IndicatorFillPoint | undefined {
  const dotsPlot = spec.plots.find(p => p.kind === 'dots');
  if (dotsPlot) {
    const vals = computed.plots[dotsPlot.key] ?? [];
    const dirs = computed.dirs?.[dotsPlot.key];
    return { time: bar.time, upper: vals[index] ?? null, dir: dirs?.[index] ?? null };
  }
  const fillDef = spec.fill;
  if (!fillDef) return undefined;
  const upperKey = fillDef.upperPlot ?? fillDef.extremes?.plot;
  const upperArr = upperKey ? computed.plots[upperKey] : undefined;
  const lowerArr = fillDef.lowerPlot ? computed.plots[fillDef.lowerPlot] : undefined;
  return {
    time: bar.time,
    upper: upperArr?.[index] ?? null,
    lower: lowerArr?.[index] ?? null,
  };
}

function fillPointsForStudy(
  spec: IndicatorSpec,
  bars: readonly Bar[],
  computed: ComputedStudy,
): IndicatorFillPoint[] {
  const dotsPlot = spec.plots.find(p => p.kind === 'dots');
  if (!dotsPlot && !spec.fill) return [];
  const points: IndicatorFillPoint[] = [];
  for (let i = 0; i < bars.length; i++) {
    const pt = fillPointAt(spec, bars[i], i, computed);
    if (pt) points.push(pt);
  }
  const fillDef = spec.fill;
  const upperKey = fillDef ? (fillDef.upperPlot ?? fillDef.extremes?.plot) : undefined;
  if (!dotsPlot && fillDef && computed.future && upperKey) {
    const fUpper = computed.future[upperKey];
    const fLower = fillDef.lowerPlot ? computed.future[fillDef.lowerPlot] : undefined;
    if (fUpper?.length) {
      const lowerByTime = new Map<number, number>();
      if (fLower) for (const pt of fLower) lowerByTime.set(pt.time, pt.value);
      for (const pt of fUpper) {
        points.push({
          time: pt.time,
          upper: pt.value,
          lower: fLower ? (lowerByTime.get(pt.time) ?? null) : null,
        });
      }
    }
  }
  return points;
}

function studyStyleFingerprint(spec: IndicatorSpec, instance: StudyInstance) {
  const levelInputs = spec.levels?.map(lvl => (lvl.inputKey ? instance.inputs[lvl.inputKey] : undefined));
  return JSON.stringify([instance.visible, instance.plots, instance.levels, instance.fill, levelInputs]);
}

function extremePlotColor(spec: IndicatorSpec, instance: StudyInstance, plotKey: string, value: number, fallback: string) {
  const ext = spec.fill?.extremes;
  if (ext && ext.plot === plotKey) {
    const upper = spec.fill?.upperInputKey ? Number(instance.inputs[spec.fill.upperInputKey] ?? spec.fill.upperDefault ?? 70) : (spec.fill?.upperDefault ?? 70);
    const lower = spec.fill?.lowerInputKey ? Number(instance.inputs[spec.fill.lowerInputKey] ?? spec.fill.lowerDefault ?? 30) : (spec.fill?.lowerDefault ?? 30);
    if (value >= upper) return instance.fill?.overLineColor ?? ext.overLineColor;
    if (value <= lower) return instance.fill?.underLineColor ?? ext.underLineColor;
  }
  return fallback;
}

export class ChartIndicators {
  readonly legends: LegendEntry[] = [];
  readonly overlays: StudyInstance[] = [];
  paneCount = 0;
  private readonly rendered: RenderedStudy[] = [];
  private readonly byId = new Map<string, RenderedStudy>();
  private readonly markerColors = new Map<string, string>();
  private readonly styleFingerprints = new Map<string, string>();
  private lastInstances: readonly StudyInstance[] = [];
  private lastBars: readonly Bar[] = [];
  private syncedTailLen = 0;
  private syncedTailTime = 0;
  private syncedPrevBar: Bar | undefined;
  private lastComputed: ReadonlyMap<string, ComputedStudy> = new Map();
  private lastHoverTime: number | undefined;

  constructor(chart: IChartApi, active: readonly StudyInstance[]) {
    for (const instance of active) {
      const spec = INDICATOR_MAP[instance.type];
      if (!spec || spec.id === 'volume' || spec.id === 'delta') {
        if (spec?.id === 'volume') this.overlays.push(instance);
        continue;
      }
      const paneIndex = spec.pane === 'sub' ? ++this.paneCount : 0;
      const bounds = spec.bounds;
      const scaleFormat = spec.format === 'volume' ? volumeFormat
        : spec.format === 'price' || spec.pane === 'main' ? priceFormat : valueFormat;

      const traces: Trace[] = spec.plots.map((plot, plotIndex) => {
        const style = instance.plots[plot.key];
        const isPrimary = plotIndex === 0;
        const autoscaleInfoProvider = bounds
          ? (original: () => { priceRange: { minValue: number; maxValue: number } } | null) => {
            const range = original()?.priceRange;
            return {
              priceRange: {
                minValue: Math.min(bounds[0], range?.minValue ?? bounds[0]),
                maxValue: Math.max(bounds[1], range?.maxValue ?? bounds[1]),
              },
            };
          }
          : undefined;

        if (plot.kind === 'dots') {
          const series = chart.addSeries(LineSeries, {
            color: 'transparent',
            lineVisible: false,
            crosshairMarkerVisible: false,
            priceLineVisible: false,
            lastValueVisible: false,
            visible: instance.visible && (style?.visible ?? true),
            priceFormat: scaleFormat,
            autoscaleInfoProvider,
          }, paneIndex);
          return { plot, series };
        }

        if (plot.kind === 'histogram') {
          const series = chart.addSeries(HistogramSeries, {
            color: style?.color ?? plot.defaultColor,
            priceLineVisible: false,
            lastValueVisible: style?.axisLabel ?? true,
            visible: instance.visible && (style?.visible ?? true),
            priceFormat: scaleFormat,
            autoscaleInfoProvider,
          }, paneIndex);
          return { plot, series };
        }

        const series = chart.addSeries(LineSeries, {
          color: style?.color ?? plot.defaultColor,
          lineWidth: style?.width ?? plot.defaultWidth ?? 2,
          lineStyle: lwLineStyle(style?.lineStyle ?? plot.defaultLineStyle ?? 'solid'),
          priceLineVisible: false,
          lastValueVisible: style?.axisLabel ?? true,
          visible: instance.visible && (style?.visible ?? true),
          crosshairMarkerVisible: true,
          crosshairMarkerRadius: isPrimary ? 4 : 3,
          crosshairMarkerBorderWidth: isPrimary ? 1.5 : 1,
          crosshairMarkerBorderColor: isPrimary ? '#edf4ff' : '#0d1829',
          priceFormat: scaleFormat,
          autoscaleInfoProvider,
        }, paneIndex);
        return { plot, series };
      });

      const primary = traces[0]?.series;
      if (spec.pane === 'sub' && primary && traces.length > 1 && traces[0].plot.kind === 'line') {
        primary.setSeriesOrder(traces.length - 1);
      }
      let pane: IPaneApi<Time> | undefined;
      if (spec.pane === 'sub' && primary) {
        primary.priceScale().applyOptions({ scaleMargins: { top: .14, bottom: .10 } });
        pane = primary.getPane();
        this.legends.push({ instanceId: instance.id, spec, pane });
      } else {
        this.overlays.push(instance);
      }

      const levels: LevelRef[] = [];
      if (primary && spec.levels) {
        for (const lvl of spec.levels) {
          const st = instance.levels?.[lvl.key];
          const val = lvl.inputKey ? Number(instance.inputs[lvl.inputKey] ?? lvl.defaultValue) : lvl.defaultValue;
          const line = primary.createPriceLine({
            price: val,
            color: st?.color ?? lvl.defaultColor,
            lineWidth: 1,
            lineStyle: lwLineStyle(st?.lineStyle ?? lvl.defaultLineStyle),
            lineVisible: instance.visible && (st?.visible ?? lvl.defaultVisible),
            axisLabelVisible: false,
            title: '',
          });
          levels.push({ def: lvl, line });
        }
      }

      const fillOpts = buildFillOptions(spec, instance);
      let fill: IndicatorFill | undefined;
      if (primary && fillOpts) {
        fill = new IndicatorFill(chart, primary, fillOpts);
        fill.setVisible(instance.visible);
        primary.attachPrimitive(fill);
      }

      const entry: RenderedStudy = { instanceId: instance.id, spec, traces, levels, fill, pane };
      this.rendered.push(entry);
      this.byId.set(instance.id, entry);
    }
  }

  syncData(instances: readonly StudyInstance[], bars: readonly Bar[], computedMap: ReadonlyMap<string, ComputedStudy>) {
    const tailIndex = bars.length - 1;
    const canUpdateTail = this.syncedTailLen > 0 && bars.length === this.syncedTailLen && tailIndex >= 0
      && bars[tailIndex].time >= this.syncedTailTime
      && (bars.length < 2 || bars[bars.length - 2] === this.syncedPrevBar);

    for (const instance of instances) {
      const entry = this.byId.get(instance.id);
      if (!entry) continue;
      const computed = computedMap.get(instance.id);
      if (!computed) continue;
      const incremental = canUpdateTail && this.styleFingerprints.has(instance.id) && !computed.future;
      if (incremental) {
        const tailTime = bars[tailIndex].time as UTCTimestamp;
        for (const { plot, series } of entry.traces) {
          const vals = computed.plots[plot.key] ?? [];
          const dirs = computed.dirs?.[plot.key];
          series.update(pointForBar(plot, instance, vals, dirs, tailIndex, tailTime));
        }
        if (entry.fill) {
          const point = fillPointAt(entry.spec, bars[tailIndex], tailIndex, computed);
          if (point) entry.fill.update(point);
        }
        continue;
      }
      for (const { plot, series } of entry.traces) {
        const vals = computed.plots[plot.key] ?? [];
        const dirs = computed.dirs?.[plot.key];
        const points = bars.map((bar, i) => pointForBar(plot, instance, vals, dirs, i, bar.time as UTCTimestamp));
        const future = computed.future?.[plot.key];
        if (future?.length) {
          for (const pt of future) points.push({ time: pt.time as UTCTimestamp, value: pt.value });
        }
        series.setData(points);
      }
      if (entry.fill) {
        entry.fill.setData(fillPointsForStudy(entry.spec, bars, computed));
      }
    }
    this.syncedTailLen = bars.length;
    this.syncedTailTime = tailIndex >= 0 ? bars[tailIndex].time : 0;
    this.syncedPrevBar = bars.length >= 2 ? bars[bars.length - 2] : undefined;
    this.applyStyles(instances, bars, computedMap, true);
  }

  applyStyles(
    instances: readonly StudyInstance[],
    bars: readonly Bar[],
    computedMap: ReadonlyMap<string, ComputedStudy>,
    skipDataResync = false,
  ) {
    this.lastInstances = instances;
    this.lastBars = bars;
    this.lastComputed = computedMap;
    for (const instance of instances) {
      const entry = this.byId.get(instance.id);
      if (!entry) continue;
      const fingerprint = studyStyleFingerprint(entry.spec, instance);
      if (this.styleFingerprints.get(instance.id) === fingerprint) continue;
      this.styleFingerprints.set(instance.id, fingerprint);
      const computed = computedMap.get(instance.id);
      for (const { plot, series } of entry.traces) {
        const style = instance.plots[plot.key];
        if (!style) continue;
        if (plot.kind === 'dots') {
          series.applyOptions({ visible: instance.visible && style.visible });
          continue;
        }
        series.applyOptions({
          color: style.color,
          visible: instance.visible && style.visible,
          lastValueVisible: style.axisLabel,
          ...(plot.kind === 'line' ? { lineWidth: style.width, lineStyle: lwLineStyle(style.lineStyle) } : {}),
        });
        if (!skipDataResync && computed && (plot.kind === 'histogram' || plot.trendFlip)) {
          const vals = computed.plots[plot.key] ?? [];
          const dirs = computed.dirs?.[plot.key];
          series.setData(bars.map((bar, i) => pointForBar(plot, instance, vals, dirs, i, bar.time as UTCTimestamp)));
        }
      }
      for (const { def, line } of entry.levels) {
        const st = instance.levels?.[def.key];
        const val = def.inputKey ? Number(instance.inputs[def.inputKey] ?? def.defaultValue) : def.defaultValue;
        line.applyOptions({
          price: val,
          color: st?.color ?? def.defaultColor,
          lineStyle: lwLineStyle(st?.lineStyle ?? def.defaultLineStyle),
          lineVisible: instance.visible && (st?.visible ?? def.defaultVisible),
        });
      }
      if (entry.fill) {
        const opts = buildFillOptions(entry.spec, instance);
        if (opts) entry.fill.updateOptions(opts);
        entry.fill.setVisible(instance.visible);
      }
    }
    this.updateMarkerColors(this.lastHoverTime);
  }

  setHoverTime(time: number | undefined) {
    if (this.lastHoverTime === time) return;
    this.lastHoverTime = time;
    this.updateMarkerColors(time);
  }

  private updateMarkerColors(time: number | undefined) {
    const idx = time !== undefined && this.lastBars.length ? findByTime(this.lastBars, time) : this.lastBars.length - 1;
    for (const instance of this.lastInstances) {
      const entry = this.byId.get(instance.id);
      const ext = entry?.spec.fill?.extremes;
      if (!entry || !ext) continue;
      const trace = entry.traces.find(t => t.plot.key === ext.plot && t.plot.kind === 'line');
      const style = instance.plots[ext.plot];
      if (!trace || !style) continue;
      const val = idx >= 0 ? this.lastComputed.get(instance.id)?.plots[ext.plot]?.[idx] : null;
      const color = val != null && Number.isFinite(val)
        ? extremePlotColor(entry.spec, instance, ext.plot, val, style.color)
        : style.color;
      const cacheKey = `${instance.id}:${ext.plot}`;
      if (this.markerColors.get(cacheKey) !== color) {
        this.markerColors.set(cacheKey, color);
        trace.series.applyOptions({ crosshairMarkerBackgroundColor: color });
      }
    }
  }
}

function legendValueColor(spec: IndicatorSpec, plot: PlotDef, instance: StudyInstance, value: number, prevValue: number | null | undefined, dir: 1 | -1 | null | undefined) {
  const st = instance.plots[plot.key];
  if (!st) return plot.defaultColor;
  if (plot.histogramPalette) {
    return value >= 0
      ? (prevValue == null || value >= prevValue ? st.color : (st.color2 ?? st.color))
      : (prevValue == null || value < prevValue ? (st.color3 ?? '#ff5252') : (st.color4 ?? '#ffcdd2'));
  }
  if (plot.twoToneLabels) {
    if (plot.trendFlip || plot.kind === 'dots') {
      return dir === -1 ? (st.color2 ?? '#ef5350') : st.color;
    }
    const rising = instance.type === 'bop' ? value >= 0 : (prevValue == null || value >= prevValue);
    return rising ? st.color : (st.color2 ?? '#ef5350');
  }
  return extremePlotColor(spec, instance, plot.key, value, st.color);
}

function StudyActions({
  instance, spec, onToggleVisible, onConfigure, onRemove,
}: {
  instance: StudyInstance;
  spec: IndicatorSpec;
  onToggleVisible?: (id: string) => void;
  onConfigure?: (id: string) => void;
  onRemove?: (id: string) => void;
}) {
  return <span className="indicator-actions">
    {onToggleVisible && <button type="button" className="indicator-action-btn"
      title={instance.visible ? `${spec.shortName} gizle` : `${spec.shortName} göster`}
      aria-label={instance.visible ? `${spec.shortName} gizle` : `${spec.shortName} göster`}
      onClick={() => onToggleVisible(instance.id)}>
      {instance.visible ? <Eye size={12} /> : <EyeOff size={12} />}
    </button>}
    {onConfigure && <button type="button" className="indicator-action-btn"
      title={`${spec.shortName} ayarları`} aria-label={`${spec.shortName} ayarları`}
      onClick={() => onConfigure(instance.id)}>
      <Settings size={12} />
    </button>}
    {onRemove && <button type="button" className="indicator-action-btn indicator-action-close"
      title={`${spec.shortName} kaldır`} aria-label={`${spec.shortName} kaldır`}
      onClick={() => onRemove(instance.id)}>
      <X size={12} />
    </button>}
  </span>;
}

function Values({
  spec, instance, computed, barIndex,
}: {
  spec: IndicatorSpec;
  instance: StudyInstance;
  computed?: ComputedStudy;
  barIndex: number;
}) {
  return spec.plots.map(plot => {
    const st = instance.plots[plot.key];
    if (!st?.visible) return null;
    const vals = computed?.plots[plot.key];
    const value = barIndex >= 0 ? vals?.[barIndex] : undefined;
    const prevValue = barIndex > 0 ? vals?.[barIndex - 1] : undefined;
    const dir = barIndex >= 0 ? computed?.dirs?.[plot.key]?.[barIndex] : undefined;
    const valid = value != null && Number.isFinite(value);
    const label = !valid ? '—'
      : spec.format === 'volume' ? amount(value)
      : spec.pane === 'sub' && spec.format !== 'price' ? oscillatorNumber.format(value)
      : price(value);
    const color = !valid ? st.color : legendValueColor(spec, plot, instance, value, prevValue, dir);
    return <span className="indicator-value" key={plot.key} style={{ color }}>
      <small>{plot.label}</small><b data-field={plot.key}>{label}</b>
    </span>;
  });
}

export function OverlayIndicatorValues({
  instance, bar, computed, barIndex, onToggleVisible, onConfigure, onRemove,
}: {
  instance: StudyInstance;
  bar: Bar;
  computed?: ComputedStudy;
  barIndex: number;
  onToggleVisible?: (id: string) => void;
  onConfigure?: (id: string) => void;
  onRemove?: (id: string) => void;
}) {
  const spec = INDICATOR_MAP[instance.type];
  if (!spec) return null;
  if (spec.id === 'volume') {
    const vol = bar.volume;
    const st = instance.plots.volume;
    const color = vol != null && bar.close >= bar.open ? (st?.color ?? '#4ec7ae') : (st?.color2 ?? '#ef7987');
    const maVal = barIndex >= 0 ? computed?.plots.ma?.[barIndex] : undefined;
    return <span className={`indicator-overlay${instance.visible ? '' : ' indicator-hidden'}`} data-study={instance.id}>
      <span className="indicator-value" style={{ color }}>
        <small>Hacim</small><b data-field="volume">{amount(vol)}</b>
      </span>
      {instance.inputs.showMa && instance.plots.ma?.visible && <span className="indicator-value" style={{ color: instance.plots.ma.color }}>
        <small>MA</small><b>{maVal != null ? amount(maVal) : '—'}</b>
      </span>}
      <StudyActions instance={instance} spec={spec} onToggleVisible={onToggleVisible} onConfigure={onConfigure} onRemove={onRemove} />
    </span>;
  }

  return <span className={`indicator-overlay${instance.visible ? '' : ' indicator-hidden'}`} data-study={instance.id}>
    <strong>{formatInstanceCaption(spec, instance)}</strong>
    <Values spec={spec} instance={instance} computed={computed} barIndex={barIndex} />
    <StudyActions instance={instance} spec={spec} onToggleVisible={onToggleVisible} onConfigure={onConfigure} onRemove={onRemove} />
  </span>;
}

export type DeltaPane = {
  instance: StudyInstance;
  pane: IPaneApi<Time>;
  caption: string;
  value?: number;
};

export function IndicatorLegends({
  chart, indicators, studies, host, computedMap, barIndex, deltaPane,
  onToggleVisible, onConfigure, onRemove,
}: {
  chart: IChartApi;
  indicators: ChartIndicators;
  studies: readonly StudyInstance[];
  host: HTMLDivElement;
  computedMap: ReadonlyMap<string, ComputedStudy>;
  barIndex: number;
  deltaPane?: DeltaPane;
  onToggleVisible?: (id: string) => void;
  onConfigure?: (id: string) => void;
  onRemove?: (id: string) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const studyById = new Map(studies.map(s => [s.id, s]));

  const deltaPaneObj = deltaPane?.pane;
  const deltaPaneId = deltaPane?.instance.id;
  useLayoutEffect(() => {
    const element = container.current;
    const panes = [...indicators.legends.map(({ instanceId, pane }) => ({ key: instanceId, pane })),
      ...(deltaPaneObj && deltaPaneId ? [{ key: deltaPaneId, pane: deltaPaneObj }] : [])];
    if (!element || !panes.length) return;
    let frame = 0;
    let retries = 0;
    const chartElement = chart.chartElement();
    const observed = new WeakSet<Element>();
    const observer = new ResizeObserver(schedule);
    observer.observe(host);

    function schedule() {
      if (!frame) frame = requestAnimationFrame(align);
    }

    function align() {
      frame = 0;
      if (!element || !host.contains(chartElement)) return;
      const rect = host.getBoundingClientRect();
      let missed = false;
      for (const { key, pane } of panes) {
        const row = pane.getHTMLElement();
        const safeKey = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(key) : key.replace(/["\\]/g, '\\$&');
        const legend = element.querySelector<HTMLElement>(`[data-study="${safeKey}"]`);
        if (!row || !legend) {
          missed = true;
          continue;
        }
        if (!observed.has(row)) {
          observed.add(row);
          observer.observe(row);
        }
        const box = row.getBoundingClientRect();
        legend.style.top = Math.max(0, box.top - rect.top + 4) + 'px';
        legend.style.left = chart.priceScale('left').width() + 7 + 'px';
        legend.style.maxWidth = Math.max(0, chart.timeScale().width() - 16) + 'px';
        legend.style.visibility = 'visible';
      }
      if (missed && retries < 10) {
        retries++;
        schedule();
      }
    }

    schedule();
    return () => { observer.disconnect(); if (frame) cancelAnimationFrame(frame); };
  }, [chart, indicators, host, deltaPaneObj, deltaPaneId]);

  const deltaStyle = deltaPane?.instance.plots.delta;
  const deltaColor = deltaPane?.value === undefined
    ? '#afc3dc'
    : deltaPane.value >= 0 ? (deltaStyle?.color ?? '#4ec7ae') : (deltaStyle?.color2 ?? '#ef7987');

  return <div className="indicator-legends" ref={container}>
    {indicators.legends.map(({ instanceId, spec }) => {
      const instance = studyById.get(instanceId);
      if (!instance) return null;
      return <div className={`indicator-legend${instance.visible ? '' : ' indicator-hidden'}`}
        key={instanceId} data-study={instanceId} role="group" aria-label={spec.name}>
        <strong>{formatInstanceCaption(spec, instance)}</strong>
        <Values spec={spec} instance={instance} computed={computedMap.get(instanceId)} barIndex={barIndex} />
        <StudyActions instance={instance} spec={spec} onToggleVisible={onToggleVisible} onConfigure={onConfigure} onRemove={onRemove} />
      </div>;
    })}
    {deltaPane && <div className={`indicator-legend${deltaPane.instance.visible ? '' : ' indicator-hidden'}`}
      key={deltaPane.instance.id} data-study={deltaPane.instance.id} role="group" aria-label={deltaPane.caption}>
      <strong>{deltaPane.caption}</strong>
      <span className="indicator-value" style={{ color: deltaColor }}>
        <small>Δ</small><b>{deltaPane.value !== undefined && Number.isFinite(deltaPane.value) ? amount(deltaPane.value) : '—'}</b>
      </span>
      <StudyActions instance={deltaPane.instance} spec={INDICATOR_MAP.delta}
        onToggleVisible={onToggleVisible} onConfigure={onConfigure} onRemove={onRemove} />
    </div>}
  </div>;
}
