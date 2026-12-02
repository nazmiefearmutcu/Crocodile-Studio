import type { IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, UTCTimestamp } from 'lightweight-charts';
import type { Bar, StockSession } from './data';

export const sessionLabels: Record<StockSession, string> = {
  pre: 'Açılış öncesi', regular: 'Normal seans', post: 'Kapanış sonrası', overnight: 'Gece seansı',
};

type ExtendedSession = Exclude<StockSession, 'regular'>;
const tint: Record<ExtendedSession, string> = {
  pre: '#947af826', post: '#e0a95b26', overnight: '#61b8e026',
};
type SessionBand = { start: UTCTimestamp; end: UTCTimestamp; session: ExtendedSession };

export class StockSessionShading implements ISeriesPrimitive {
  private bands: SessionBand[] = [];
  private chart?: IChartApi;
  private redraw?: () => void;
  private readonly renderer: IPrimitivePaneRenderer = {
    draw() {},
    drawBackground: target => {
      const scale = this.chart?.timeScale();
      const range = scale?.getVisibleRange();
      if (!scale || !range || !this.bands.length) return;
      const halfBar = scale.options().barSpacing / 2;
      target.useMediaCoordinateSpace(({ context, mediaSize }) => {
        for (const band of this.bands) {
          if (band.end < Number(range.from)) continue;
          if (band.start > Number(range.to)) break;
          const first = scale.timeToCoordinate(band.start);
          const last = scale.timeToCoordinate(band.end);
          if (first === null || last === null) continue;
          const left = Math.max(0, first - halfBar);
          const right = Math.min(mediaSize.width, last + halfBar);
          if (right <= left) continue;
          context.fillStyle = tint[band.session];
          context.fillRect(left, 0, right - left, mediaSize.height);
        }
      });
    },
  };
  private readonly views: IPrimitivePaneView[] = [{ zOrder: () => 'bottom', renderer: () => this.renderer }];

  attached({ chart, requestUpdate }: SeriesAttachedParameter) {
    this.chart = chart;
    this.redraw = requestUpdate;
  }

  detached() {
    this.chart = undefined;
    this.redraw = undefined;
  }

  paneViews() { return this.views; }

  setBars(bars: Bar[]) {
    const bands: SessionBand[] = [];
    let previous: SessionBand | undefined;
    for (const bar of bars) {
      if (!bar.session || bar.session === 'regular') {
        previous = undefined;
        continue;
      }
      const stamp = bar.time as UTCTimestamp;
      if (previous?.session === bar.session) {
        previous.end = stamp;
      } else {
        previous = { start: stamp, end: stamp, session: bar.session };
        bands.push(previous);
      }
    }
    if (!bands.length && !this.bands.length) return;
    this.bands = bands;
    this.redraw?.();
  }
}
