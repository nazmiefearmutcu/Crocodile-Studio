import type { IChartApi, IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, UTCTimestamp } from 'lightweight-charts';
import type { Bar, SessionPhase, SessionSchedule, SessionWindow, StockSession } from './data';

export const sessionLabels: Record<StockSession, string> = {
  pre: 'Açılış öncesi', regular: 'Normal seans', post: 'Kapanış sonrası', overnight: 'Gece seansı',
};

export const sessionPhaseLabels: Record<SessionPhase, string> = {
  ...sessionLabels,
  break: 'Öğle arası',
};

export type ResolvedSessions = {
  current: SessionWindow | null;
  next: SessionWindow | null;
  nextRegular: SessionWindow | null;
};

export function resolveSessionWindows(
  schedule: SessionSchedule | undefined,
  nowSec: number,
  options: { extended: boolean; includeOvernight: boolean; fallbackBounds?: { start: number; end: number } },
): ResolvedSessions | null {
  if (schedule?.windows.length) {
    const allowedExtended = schedule.hasExtended && options.extended;
    const allowed = schedule.windows
      .filter(window => {
        if (allowedExtended) {
          return window.session === 'overnight'
            ? options.includeOvernight
            : window.session === 'pre' || window.session === 'regular' || window.session === 'post';
        }
        return window.session === 'regular' || window.session === 'break';
      })
      .sort((a, b) => a.start - b.start);
    const current = allowed.find(window => window.start <= nowSec && nowSec < window.end) ?? null;
    const next = allowed.find(window => window.session !== 'break' && window.start > nowSec) ?? null;
    const nextRegular = allowed.find(window => window.session === 'regular' && window.start > nowSec) ?? null;
    if (!current && !next) return null;
    return { current, next, nextRegular };
  }
  const fallback = options.fallbackBounds;
  if (fallback && fallback.start < fallback.end) {
    const window: SessionWindow = { session: 'regular', start: fallback.start, end: fallback.end };
    if (fallback.start <= nowSec && nowSec < fallback.end) {
      return { current: window, next: null, nextRegular: null };
    }
    if (fallback.start > nowSec) {
      return { current: null, next: window, nextRegular: window };
    }
  }
  return null;
}

const clockFormatCache = new Map<string, Intl.DateTimeFormat>();
const ymdFormatCache = new Map<string, Intl.DateTimeFormat>();
const dayTagFormatCache = new Map<string, Intl.DateTimeFormat>();
const tzNameFormatCache = new Map<string, Intl.DateTimeFormat>();

function getCachedFormat(
  cache: Map<string, Intl.DateTimeFormat>,
  timeZone: string | undefined,
  build: () => Intl.DateTimeFormat,
) {
  const key = timeZone ?? '__local__';
  let fmt = cache.get(key);
  if (!fmt) {
    fmt = build();
    cache.set(key, fmt);
  }
  return fmt;
}

function localYmd(epochSec: number, timeZone?: string): [number, number, number] {
  const parts = getCachedFormat(ymdFormatCache, timeZone, () =>
    new Intl.DateTimeFormat('en-CA', {
      year: 'numeric', month: '2-digit', day: '2-digit', ...(timeZone ? { timeZone } : {}),
    }),
  ).formatToParts(epochSec * 1000);
  const year = Number(parts.find(part => part.type === 'year')?.value ?? 0);
  const month = Number(parts.find(part => part.type === 'month')?.value ?? 0);
  const day = Number(parts.find(part => part.type === 'day')?.value ?? 0);
  return [year, month, day];
}

export function formatSessionClock(epochSec: number, timeZone?: string): string {
  return getCachedFormat(clockFormatCache, timeZone, () =>
    new Intl.DateTimeFormat('tr-TR', {
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(timeZone ? { timeZone } : {}),
    }),
  ).format(epochSec * 1000);
}

export function formatSessionDayTag(epochSec: number, nowSec: number, timeZone?: string): string | null {
  const [targetY, targetM, targetD] = localYmd(epochSec, timeZone);
  const [nowY, nowM, nowD] = localYmd(nowSec, timeZone);
  if (targetY === nowY && targetM === nowM && targetD === nowD) return null;
  const tomorrow = new Date(Date.UTC(nowY, nowM - 1, nowD + 1));
  if (
    targetY === tomorrow.getUTCFullYear() &&
    targetM === tomorrow.getUTCMonth() + 1 &&
    targetD === tomorrow.getUTCDate()
  ) {
    return 'Yarın';
  }
  return getCachedFormat(dayTagFormatCache, timeZone, () =>
    new Intl.DateTimeFormat('tr-TR', {
      day: 'numeric', month: 'short', weekday: 'short', ...(timeZone ? { timeZone } : {}),
    }),
  ).format(epochSec * 1000);
}

export function formatSessionCountdown(secondsLeft: number): string {
  const clamped = Math.max(0, Math.floor(secondsLeft));
  if (clamped < 60) return `${clamped} sn`;
  const totalMinutes = Math.floor(clamped / 60);
  if (totalMinutes < 60) return `${totalMinutes} dk`;
  const totalHours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (totalHours < 24) return mins ? `${totalHours} sa ${mins} dk` : `${totalHours} sa`;
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours ? `${days} gün ${hours} sa` : `${days} gün`;
}

export function formatSessionExchangeRange(window: SessionWindow, exchangeTimeZone?: string): string | null {
  if (!exchangeTimeZone) return null;
  try {
    const parts = getCachedFormat(tzNameFormatCache, exchangeTimeZone, () =>
      new Intl.DateTimeFormat('tr-TR', {
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: exchangeTimeZone, timeZoneName: 'short',
      }),
    ).formatToParts(window.start * 1000);
    const tzName = parts.find(part => part.type === 'timeZoneName')?.value;
    const range = `${formatSessionClock(window.start, exchangeTimeZone)} – ${formatSessionClock(window.end, exchangeTimeZone)}`;
    return tzName ? `${range} ${tzName}` : range;
  } catch {
    return null;
  }
}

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
