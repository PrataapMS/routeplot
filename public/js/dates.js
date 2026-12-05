// Dates are 'YYYY-MM-DD' strings and times are 'HH:MM'. We never use new Date(text),
// so the device time zone can never shift a day.
const MS_DAY = 86400000;
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export const isISO = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(toUTC(s));
export const isTime = (s) => typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);

export function toUTC(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const t = Date.UTC(y, m - 1, d);
  const back = new Date(t);
  // reject things like 2026-02-31
  return back.getUTCFullYear() === y && back.getUTCMonth() === m - 1 && back.getUTCDate() === d ? t : NaN;
}
export const fromUTC = (t) => {
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
};
export const mkISO = (y, m, d) => fromUTC(Date.UTC(y, m - 1, d));
export const addDays = (iso, n) => fromUTC(toUTC(iso) + n * MS_DAY);
export const diffDays = (a, b) => Math.round((toUTC(b) - toUTC(a)) / MS_DAY);
export const weekday = (iso) => new Date(toUTC(iso)).getUTCDay();
export const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export function eachDay(from, to) {
  const out = [];
  if (!isISO(from) || !isISO(to) || to < from) return out;
  for (let d = from; d <= to && out.length < 800; d = addDays(d, 1)) out.push(d);
  return out;
}
export function longDate(iso) {
  const d = new Date(toUTC(iso));
  return `${WEEKDAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
export function shortDate(iso) {
  const d = new Date(toUTC(iso));
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()].slice(0, 3)}`;
}
export function rangeLabel(a, b) {
  if (!a) return 'No dates yet';
  if (!b || b === a) return shortDate(a) + ' ' + a.slice(0, 4);
  const sameYear = a.slice(0, 4) === b.slice(0, 4);
  return `${shortDate(a)}${sameYear ? '' : ' ' + a.slice(0, 4)} to ${shortDate(b)} ${b.slice(0, 4)}`;
}
export function time12(t) {
  if (!isTime(t)) return '';
  let [h, m] = t.split(':').map(Number);
  const ap = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return `${h}:${String(m).padStart(2, '0')} ${ap}`;
}
export function todayISO(now = new Date()) {
  // the person's local calendar day (this is the one place local time is right)
  return mkISO(now.getFullYear(), now.getMonth() + 1, now.getDate());
}
export function nightsLabel(a, b) {
  const n = diffDays(a, b);
  return n === 1 ? '1 night' : `${n} nights`;
}
// UTC instant for a wall-clock time in an IANA zone (used for .ics when a zone is set)
export function zonedToUTC(date, time, tz) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  const offsetAt = (t) => {
    const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - t;
  };
  let t = guess - offsetAt(guess);
  t = guess - offsetAt(t); // second pass handles DST edges
  return new Date(t);
}
export const validTZ = (tz) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};
