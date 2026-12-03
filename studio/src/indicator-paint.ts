import type {
  IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesApi, ISeriesPrimitive,
  SeriesAttachedParameter, SeriesType, UTCTimestamp,
} from 'lightweight-charts';
import { lowerBound } from './binary-search';

export type IndicatorFillOptions = {
  band?: { lower: number; upper: number; color: string };
  extremes?: {
    over: string;
    under: string;
    overStart?: string;
    underStart?: string;
    overLine?: string;
    underLine?: string;
    lineWidth?: number;
    overMax?: number;
    underMin?: number;
  };
  between?: string;
  cloud?: { bullish: string; bearish: string };
  dots?: { upColor: string; downColor: string; radius?: number };
};

export type IndicatorFillPoint = {
  time: number;
  upper?: number | null;
  lower?: number | null;
  dir?: 1 | -1 | null;
};
type PanePoint = { x: number; upper: number; lower: number | null; dir?: 1 | -1 | null };

function bandPath(
  context: CanvasRenderingContext2D,
  x1: number, y1: number, lower1: number,
  x2: number, y2: number, lower2: number,
) {
  context.moveTo(x1, y1);
  context.lineTo(x2, y2);
  context.lineTo(x2, lower2);
  context.lineTo(x1, lower1);
  context.closePath();
}

function drawExtreme(
  context: CanvasRenderingContext2D,
  points: readonly (PanePoint | null)[],
  level: number,
  edge: number,
  startColor: string,
  endColor: string,
  above: boolean,
) {
  let hasFill = false;
  let peak = level;
  context.beginPath();
  for (let index = 1; index < points.length; index++) {
    const first = points[index - 1];
    const last = points[index];
    if (!first || !last) continue;
    const firstOutside = above ? first.upper < level : first.upper > level;
    const lastOutside = above ? last.upper < level : last.upper > level;
    if (!firstOutside && !lastOutside) continue;
    if (firstOutside) peak = above ? Math.min(peak, first.upper) : Math.max(peak, first.upper);
    if (lastOutside) peak = above ? Math.min(peak, last.upper) : Math.max(peak, last.upper);
    if (firstOutside && lastOutside) {
      bandPath(context, first.x, first.upper, level, last.x, last.upper, level);
    } else {
      // Use rendered coordinates so transitions also follow nonlinear scales.
      const crossing = first.x + (last.x - first.x) * (level - first.upper) / (last.upper - first.upper);
      if (firstOutside) bandPath(context, first.x, first.upper, level, crossing, level, level);
      else bandPath(context, crossing, level, level, last.x, last.upper, level);
    }
    hasFill = true;
  }
  if (!hasFill) return;
  const targetEdge = above ? Math.max(edge, peak) : Math.min(edge, peak);
  if (Math.abs(targetEdge - level) < 0.5) {
    context.fillStyle = endColor;
    context.fill();
    return;
  }
  const gradient = context.createLinearGradient(0, level, 0, targetEdge);
  gradient.addColorStop(0, startColor);
  gradient.addColorStop(1, endColor);
  context.fillStyle = gradient;
  context.fill();
}

function drawExtremeLine(
  context: CanvasRenderingContext2D,
  points: readonly (PanePoint | null)[],
  level: number,
  color: string,
  lineWidth: number,
  above: boolean,
) {
  let hasStroke = false;
  context.beginPath();
  for (let index = 1; index < points.length; index++) {
    const first = points[index - 1];
    const last = points[index];
    if (!first || !last) continue;
    const firstOutside = above ? first.upper < level : first.upper > level;
    const lastOutside = above ? last.upper < level : last.upper > level;
    if (!firstOutside && !lastOutside) continue;
    if (firstOutside && lastOutside) {
      context.moveTo(first.x, first.upper);
      context.lineTo(last.x, last.upper);
    } else {
      const crossing = first.x + (last.x - first.x) * (level - first.upper) / (last.upper - first.upper);
      if (firstOutside) {
        context.moveTo(first.x, first.upper);
        context.lineTo(crossing, level);
      } else {
        context.moveTo(crossing, level);
        context.lineTo(last.x, last.upper);
      }
    }
    hasStroke = true;
  }
  if (!hasStroke) return;
  context.strokeStyle = color;
  context.lineWidth = lineWidth;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.stroke();
}

function drawBetween(
  context: CanvasRenderingContext2D,
  points: readonly (PanePoint | null)[],
  color: string,
) {
  let hasFill = false;
  context.beginPath();
  for (let index = 1; index < points.length; index++) {
    const first = points[index - 1];
    const last = points[index];
    if (!first || !last || first.lower === null || last.lower === null) continue;
    bandPath(context, first.x, first.upper, first.lower, last.x, last.upper, last.lower);
    hasFill = true;
  }
  if (!hasFill) return;
  context.fillStyle = color;
  context.fill();
}

function drawCloud(
  context: CanvasRenderingContext2D,
  points: readonly (PanePoint | null)[],
  bullishColor: string,
  bearishColor: string,
) {
  for (const bullPass of [true, false]) {
    let hasFill = false;
    context.beginPath();
    for (let index = 1; index < points.length; index++) {
      const first = points[index - 1];
      const last = points[index];
      if (!first || !last || first.lower === null || last.lower === null) continue;
      // Smaller y = higher price. Bullish when spanA (upper) >= spanB (lower), i.e. d >= 0.
      const d1 = first.lower - first.upper;
      const d2 = last.lower - last.upper;
      if (d1 >= 0 && d2 >= 0) {
        if (bullPass) {
          bandPath(context, first.x, first.upper, first.lower, last.x, last.upper, last.lower);
          hasFill = true;
        }
      } else if (d1 <= 0 && d2 <= 0) {
        if (!bullPass) {
          bandPath(context, first.x, first.upper, first.lower, last.x, last.upper, last.lower);
          hasFill = true;
        }
      } else {
        const t = Math.abs(d1) / (Math.abs(d1) + Math.abs(d2));
        const cx = first.x + (last.x - first.x) * t;
        const cy = first.upper + (last.upper - first.upper) * t;
        if ((d1 >= 0) === bullPass) {
          context.moveTo(first.x, first.upper);
          context.lineTo(cx, cy);
          context.lineTo(first.x, first.lower);
          context.closePath();
          hasFill = true;
        }
        if ((d2 >= 0) === bullPass) {
          context.moveTo(cx, cy);
          context.lineTo(last.x, last.upper);
          context.lineTo(last.x, last.lower);
          context.closePath();
          hasFill = true;
        }
      }
    }
    if (hasFill) {
      context.fillStyle = bullPass ? bullishColor : bearishColor;
      context.fill();
    }
  }
}

function drawDots(
  context: CanvasRenderingContext2D,
  points: readonly (PanePoint | null)[],
  upColor: string,
  downColor: string,
  radius: number,
) {
  for (const bullPass of [true, false]) {
    let hasDots = false;
    context.beginPath();
    for (const point of points) {
      if (!point) continue;
      const isUp = point.dir !== -1;
      if (isUp !== bullPass) continue;
      context.moveTo(point.x + radius, point.upper);
      context.arc(point.x, point.upper, radius, 0, Math.PI * 2);
      hasDots = true;
    }
    if (hasDots) {
      context.fillStyle = bullPass ? upColor : downColor;
      context.fill();
    }
  }
}

/** Shade indicator ranges, clouds, dots, and threshold-clipped extreme lines without extra series. */
export class IndicatorFill implements ISeriesPrimitive {
  private data: IndicatorFillPoint[] = [];
  private dataVersion = 0;
  private cachedVersion = -1;
  private cachedRangeKey = '';
  private cachedPoints: (PanePoint | null)[] = [];
  private visible = true;
  private redraw?: () => void;
  private readonly bgRenderer: IPrimitivePaneRenderer = {
    draw() {},
    drawBackground: target => target.useMediaCoordinateSpace(({ context, mediaSize: { width, height } }) => {
      if (this.visible) this.drawBackground(context, width, height);
    }),
  };
  private readonly fgRenderer: IPrimitivePaneRenderer = {
    draw: target => target.useMediaCoordinateSpace(({ context, mediaSize: { width, height } }) => {
      if (this.visible) this.drawForeground(context, width, height);
    }),
  };
  private readonly views: IPrimitivePaneView[] = [
    { zOrder: () => 'bottom', renderer: () => this.bgRenderer },
    { zOrder: () => 'top', renderer: () => this.fgRenderer },
  ];

  constructor(
    private readonly chart: IChartApi,
    private readonly series: ISeriesApi<SeriesType>,
    private options: IndicatorFillOptions,
  ) {}

  attached({ requestUpdate }: SeriesAttachedParameter) { this.redraw = requestUpdate; }
  detached() { this.redraw = undefined; }
  paneViews() { return this.views; }

  setVisible(visible: boolean) {
    if (this.visible === visible) return;
    this.visible = visible;
    this.redraw?.();
  }

  updateOptions(options: IndicatorFillOptions) {
    this.options = options;
    this.redraw?.();
  }

  /** All timestamps must be in ascending order. Use empty values for known gaps. */
  setData(data: readonly IndicatorFillPoint[]) {
    this.data = data.slice();
    this.dataVersion++;
    this.redraw?.();
  }

  update(point: IndicatorFillPoint) {
    const last = this.data.at(-1);
    if (!last || last.time < point.time) {
      this.data.push(point);
    } else {
      const index = last.time === point.time ? this.data.length - 1 : lowerBound(this.data, point.time, item => item.time);
      if (index < this.data.length && this.data[index].time === point.time) this.data[index] = point;
      else this.data.splice(index, 0, point);
    }
    this.dataVersion++;
    this.redraw?.();
  }

  private priceY(value: number | null | undefined) {
    if (value == null || !Number.isFinite(value)) return null;
    const y = this.series.priceToCoordinate(value);
    return y !== null && Number.isFinite(y) ? y : null;
  }

  private visiblePoints(): (PanePoint | null)[] {
    const scale = this.chart.timeScale();
    const range = scale.getVisibleRange();
    if (!range || typeof range.from !== 'number' || typeof range.to !== 'number') return [];
    const probeTop = this.series.coordinateToPrice(0);
    const probeBottom = this.series.coordinateToPrice(100);
    const rangeKey = `${range.from}:${range.to}:${scale.width()}:${probeTop ?? ''}:${probeBottom ?? ''}`;
    if (this.cachedVersion === this.dataVersion && this.cachedRangeKey === rangeKey) {
      return this.cachedPoints;
    }
    // Keep one endpoint beyond the viewport on either side so the edge clips smoothly.
    const start = Math.max(0, lowerBound(this.data, range.from, item => item.time) - 1);
    const end = Math.min(this.data.length, lowerBound(this.data, range.to, item => item.time) + 2);
    const visible: (PanePoint | null)[] = [];
    for (let index = start; index < end; index++) {
      const { time, upper, lower, dir } = this.data[index];
      const x = scale.timeToCoordinate(time as UTCTimestamp);
      const y = this.priceY(upper);
      visible.push(x !== null && Number.isFinite(x) && y !== null
        ? { x, upper: y, lower: this.priceY(lower), dir }
        : null);
    }
    this.cachedVersion = this.dataVersion;
    this.cachedRangeKey = rangeKey;
    this.cachedPoints = visible;
    return visible;
  }

  private drawBackground(context: CanvasRenderingContext2D, width: number, height: number) {
    const { band, extremes, between, cloud } = this.options;
    const upper = this.priceY(band?.upper);
    const lower = this.priceY(band?.lower);
    const top = upper === null ? 0 : Math.max(0, upper);
    const bottom = lower === null ? height : Math.min(height, lower);

    context.save();
    context.beginPath();
    context.rect(0, 0, width, height);
    context.clip();
    if (band && upper !== null && lower !== null && bottom > top) {
      context.fillStyle = band.color;
      context.fillRect(0, top, width, bottom - top);
    }
    if (extremes || between || cloud) {
      const points = this.visiblePoints();
      if (between) drawBetween(context, points, between);
      if (cloud) drawCloud(context, points, cloud.bullish, cloud.bearish);
      if (extremes && upper !== null && upper > 0) {
        const overMaxY = this.priceY(extremes.overMax);
        const edge = overMaxY !== null ? Math.max(0, overMaxY) : 0;
        drawExtreme(context, points, upper, edge, extremes.overStart ?? 'rgba(38, 166, 154, 0.14)', extremes.over, true);
      }
      if (extremes && lower !== null && lower < height) {
        const underMinY = this.priceY(extremes.underMin);
        const edge = underMinY !== null ? Math.min(height, underMinY) : height;
        drawExtreme(context, points, lower, edge, extremes.underStart ?? 'rgba(239, 83, 80, 0.14)', extremes.under, false);
      }
    }
    context.restore();
  }

  private drawForeground(context: CanvasRenderingContext2D, width: number, height: number) {
    const { band, extremes, dots } = this.options;
    const points = this.visiblePoints();
    if (!points.length) return;

    context.save();
    context.beginPath();
    context.rect(0, 0, width, height);
    context.clip();

    if (dots) {
      drawDots(context, points, dots.upColor, dots.downColor, dots.radius ?? 2.4);
    }

    if (band && extremes && (extremes.overLine || extremes.underLine) && points.length >= 2) {
      const upper = this.priceY(band.upper);
      const lower = this.priceY(band.lower);
      const lineWidth = extremes.lineWidth ?? 2;
      if (upper !== null && extremes.overLine) {
        drawExtremeLine(context, points, upper, extremes.overLine, lineWidth, true);
      }
      if (lower !== null && extremes.underLine) {
        drawExtremeLine(context, points, lower, extremes.underLine, lineWidth, false);
      }
    }
    context.restore();
  }
}
