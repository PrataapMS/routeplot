// Calendar export, built on the device. Stable UIDs mean re-importing updates events instead of duplicating them.
import { addDays, isISO, isTime, validTZ, zonedToUTC } from './dates.js';
import { modeOf, legTitle, legRoute } from './transport.js';
import { decodeGeo } from './places.js';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (iso) => iso.replace(/-/g, '');
const hm = (t) => t.replace(':', '') + '00';
const utcStamp = (d) =>
  `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00Z`;
const esc = (s) =>
  String(s ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');

// RFC 5545: lines over 75 bytes are folded. Never split inside a multi-byte character.
export function fold(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out = [];
  let cur = '',
    bytes = 0,
    limit = 75;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > limit) {
      out.push(cur);
      cur = '';
      bytes = 0;
      limit = 74;
    }
    cur += ch;
    bytes += b;
  }
  out.push(cur);
  return out.join('\r\n ');
}

function timedParts(date, time, tz) {
  if (tz && validTZ(tz)) return { value: utcStamp(zonedToUTC(date, time, tz)), utc: true };
  return { value: `${ymd(date)}T${hm(time)}`, utc: false }; // floating: shows at the same clock time wherever the phone is
}
function addHour(date, time) {
  let [h, m] = time.split(':').map(Number);
  h += 1;
  if (h >= 24) return { date: addDays(date, 1), time: `${pad(h - 24)}:${pad(m)}` };
  return { date, time: `${pad(h)}:${pad(m)}` };
}

function details(item, kind) {
  const bits = [];
  if (item.status) bits.push(`Status: ${item.status}`);
  if (kind === 'leg') {
    if (item.carrier) bits.push(`${modeOf(item.mode).carrier}: ${item.carrier}`);
    if (item.bookingRef) bits.push(`Booking ref: ${item.bookingRef}`);
    if (item.seat) bits.push(`Seat: ${item.seat}`);
  }
  if (kind === 'stay' && item.address) bits.push(`Address: ${item.address}`);
  if (kind === 'act' && item.place) bits.push(`Place: ${item.place}`);
  if (item.notes) bits.push(item.notes);
  return bits.join('\n');
}

// Returns a normalised event for a stay or leg (shared by .ics and Google links)
export function eventFor(kind, item) {
  if (kind === 'stay') {
    if (!isISO(item.startDate)) return null;
    const end = isISO(item.endDate) && item.endDate >= item.startDate ? item.endDate : item.startDate;
    return {
      uid: `${item.id}@routeplot`,
      summary: item.place || 'Stay',
      allDay: true,
      start: item.startDate,
      endExclusive: addDays(end, 1),
      location: item.address || decodeGeo(item.geo)?.label || item.place || '',
      geo: decodeGeo(item.geo),
      description: details(item, 'stay'),
    };
  }
  if (kind === 'act') {
    if (!isISO(item.date)) return null;
    const base = {
      uid: `${item.id}@routeplot`,
      summary: `📍 ${item.title || 'Activity'}`,
      location: decodeGeo(item.geo)?.label || item.place || '',
      geo: decodeGeo(item.geo),
      description: details(item, 'act'),
    };
    if (!isTime(item.time)) return { ...base, allDay: true, start: item.date, endExclusive: addDays(item.date, 1) };
    if (isTime(item.endTime) && item.endTime > item.time)
      return {
        ...base,
        allDay: false,
        start: item.date,
        startTime: item.time,
        end: { date: item.date, time: item.endTime },
      };
    const e = addHour(item.date, item.time);
    return { ...base, allDay: false, start: item.date, startTime: item.time, end: { date: e.date, time: e.time } };
  }
  if (!isISO(item.departDate)) return null;
  const summary = `${modeOf(item.mode).icon} ${legTitle(item)}: ${legRoute(item)}`;
  const base = {
    uid: `${item.id}@routeplot`,
    summary,
    location: decodeGeo(item.fromGeo)?.label || item.from || '',
    geo: decodeGeo(item.fromGeo),
    description: details(item, 'leg'),
  };
  if (!isTime(item.departTime)) {
    const last = isISO(item.arriveDate) && item.arriveDate >= item.departDate ? item.arriveDate : item.departDate;
    return { ...base, allDay: true, start: item.departDate, endExclusive: addDays(last, 1) };
  }
  const arrDate = isISO(item.arriveDate) && item.arriveDate >= item.departDate ? item.arriveDate : item.departDate;
  let end;
  if (
    isTime(item.arriveTime) &&
    (arrDate > item.departDate || item.arriveTime > item.departTime || item.arrTz || item.depTz)
  )
    end = { date: arrDate, time: item.arriveTime, tz: item.arrTz || item.depTz };
  else {
    const e = addHour(item.departDate, item.departTime);
    end = { date: e.date, time: e.time, tz: item.depTz };
  }
  return { ...base, allDay: false, start: item.departDate, startTime: item.departTime, startTz: item.depTz, end };
}

export function buildICS({ name, stays = [], legs = [], acts = [], now = new Date(), alarmMinutes = 0 }) {
  const L = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Routeplot//Trip planner//EN',
    'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${esc(name || 'Trip')}`,
  ];
  const stamp = utcStamp(now);
  const events = [
    ...stays.map((s) => eventFor('stay', s)),
    ...legs.map((l) => eventFor('leg', l)),
    ...acts.map((a) => eventFor('act', a)),
  ].filter(Boolean);
  for (const e of events) {
    L.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp}`);
    if (e.allDay) {
      L.push(`DTSTART;VALUE=DATE:${ymd(e.start)}`, `DTEND;VALUE=DATE:${ymd(e.endExclusive)}`);
    } else {
      const a = timedParts(e.start, e.startTime, e.startTz),
        b = timedParts(e.end.date, e.end.time, e.end.tz);
      L.push(`DTSTART:${a.value}`, `DTEND:${b.value}`);
    }
    L.push(`SUMMARY:${esc(e.summary)}`);
    if (e.location) L.push(`LOCATION:${esc(e.location)}`);
    if (e.geo) L.push(`GEO:${e.geo.lat};${e.geo.lon}`);
    if (e.description) L.push(`DESCRIPTION:${esc(e.description)}`);
    if (alarmMinutes > 0 && !e.allDay)
      L.push(
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        `DESCRIPTION:${esc(e.summary)}`,
        `TRIGGER:-PT${alarmMinutes}M`,
        'END:VALARM',
      );
    L.push('END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}

export function googleLink(e) {
  const q = new URLSearchParams({ action: 'TEMPLATE', text: e.summary });
  if (e.allDay) q.set('dates', `${ymd(e.start)}/${ymd(e.endExclusive)}`);
  else {
    const a = timedParts(e.start, e.startTime, e.startTz),
      b = timedParts(e.end.date, e.end.time, e.end.tz);
    q.set('dates', `${a.value}/${b.value}`);
    if (e.startTz && validTZ(e.startTz) && !a.utc) q.set('ctz', e.startTz);
  }
  if (e.location) q.set('location', e.location);
  if (e.description) q.set('details', e.description);
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}
