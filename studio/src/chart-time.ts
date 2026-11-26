import { TickMarkType, type Time } from 'lightweight-charts';

const year = new Intl.DateTimeFormat('tr-TR', { year: 'numeric' });
const month = new Intl.DateTimeFormat('tr-TR', { month: 'short' });
const day = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short' });
const clock = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });
const seconds = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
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
