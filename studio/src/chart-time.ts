import { TickMarkType, type Time } from 'lightweight-charts';
import { seconds as intervalSeconds, timestamp, type Interval } from './data';

const year = new Intl.DateTimeFormat('tr-TR', { year: 'numeric' });
const month = new Intl.DateTimeFormat('tr-TR', { month: 'short' });
const day = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short' });
const clock = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });
const seconds = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const sessionDate = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeZone: 'UTC' });
const fullSeconds = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'medium' });
const formats = {
  [TickMarkType.Year]: year,
  [TickMarkType.Month]: month,
  [TickMarkType.DayOfMonth]: day,
  [TickMarkType.Time]: clock,
  [TickMarkType.TimeWithSeconds]: seconds,
};

export function localChartTick(time: Time, type: TickMarkType) {
  if (typeof time !== 'number') return null;
  return formats[type].format(time * 1000);
}

export function projectedChartTime(anchor: number, steps: number, interval: Interval, stock: boolean, sessions?: number[]) {
  if (interval !== '1d' || !stock) return anchor + steps * intervalSeconds[interval];
  const position = sessions?.indexOf(anchor) ?? -1;
  if (steps >= 0 && sessions && position >= 0) {
    const exact = sessions[position + steps];
    if (exact !== undefined) return exact;
    steps -= sessions.length - 1 - position;
    anchor = sessions[sessions.length - 1];
  }
  // Skip weekends if the exchange calendar is unavailable or the cursor is past its horizon.
  const weekday = (new Date(anchor * 1000).getUTCDay() + 6) % 7;
  const tradingDay = Math.min(weekday, 4);
  const weekends = Math.floor((tradingDay + steps) / 5);
  return anchor + (tradingDay - weekday + steps + weekends * 2) * intervalSeconds['1d'];
}

function utcTradingDayNumber(time: number) {
  const day = intervalSeconds['1d'];
  const days = Math.floor(time / day);
  const frac = (time - days * day) / day;
  const weekday = ((days + 3) % 7 + 7) % 7; // Mon=0..Fri=4, Sat=5, Sun=6
  const week = Math.floor((days + 3) / 7);
  return weekday < 5 ? week * 5 + weekday + frac : week * 5 + 4;
}

/** Inverse of projectedChartTime supporting positive, negative, and fractional bar offsets. */
export function projectedChartSteps(anchor: number, targetTime: number, interval: Interval, stock: boolean, sessions?: number[]) {
  if (interval !== '1d' || !stock) return (targetTime - anchor) / intervalSeconds[interval];
  if (targetTime === anchor) return 0;
  let baseSteps = 0;
  if (targetTime > anchor && sessions?.length) {
    const pos = sessions.indexOf(anchor);
    if (pos >= 0) {
      const last = sessions[sessions.length - 1];
      if (targetTime <= last) {
        for (let i = pos + 1; i < sessions.length; i++) {
          if (sessions[i] === targetTime) return i - pos;
          if (sessions[i] > targetTime) {
            const span = sessions[i] - sessions[i - 1];
            return (i - 1 - pos) + (span > 0 ? (targetTime - sessions[i - 1]) / span : 0);
          }
        }
      }
      baseSteps = sessions.length - 1 - pos;
      anchor = last;
    }
  }
  return baseSteps + (utcTradingDayNumber(targetTime) - utcTradingDayNumber(anchor));
}

export function projectedTimeLabel(time: number, interval: Interval, stock: boolean) {
  if ((interval === '1d' || interval === '1w') && stock) return sessionDate.format(time * 1000);
  return interval === '1s' ? fullSeconds.format(time * 1000) : timestamp(time);
}

export function formatUtcOffset(date = new Date()) {
  const offsetMinutes = -date.getTimezoneOffset();
  if (!offsetMinutes) return 'UTC';
  const sign = offsetMinutes > 0 ? '+' : '-';
  const total = Math.abs(offsetMinutes);
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  return mins ? `UTC${sign}${hours}:${String(mins).padStart(2, '0')}` : `UTC${sign}${hours}`;
}

export function formatLiveClock(date = new Date()) {
  return `${seconds.format(date)} (${formatUtcOffset(date)})`;
}
