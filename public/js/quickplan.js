// Quick plan: turn a bulleted list into stays and transport legs. Plain rules, no AI, no dependencies.
//   "- Puri 25-28 Dec"            -> a stay
//   "- Goa, 3 nights from 3 Jan"  -> a stay
//   "- Flight BLR to BBI 25 Dec 6:30am - 8:45am", "- Konark to Puri by bus 28 Dec" -> a leg
import { addDays, cmp, diffDays, isISO, mkISO, toUTC, fromUTC } from './dates.js';
import { predictArriveDate } from './transport.js';
import { looksLikeItinerary, parseItinerary } from './itinerary.js';

const MONTH =
  'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const MI = (s) =>
  ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(
    s.slice(0, 3).toLowerCase(),
  ) + 1;
const ORD = '(?:st|nd|rd|th)?';
const JOIN = '(?:-|–|—|to|till|until|through|thru)';
const RE = {
  rangeSameMonthDM: new RegExp(
    `\\b(\\d{1,2})${ORD}\\s*${JOIN}\\s*(\\d{1,2})${ORD}\\s*(?:of\\s+)?(${MONTH})\\b\\.?(?:,?\\s*(\\d{4}))?`,
    'i',
  ),
  rangeSameMonthMD: new RegExp(
    `\\b(${MONTH})\\.?\\s+(\\d{1,2})${ORD}\\s*${JOIN}\\s*(\\d{1,2})${ORD}\\b(?:,?\\s*(\\d{4}))?`,
    'i',
  ),
  iso: /\b(\d{4})-(\d{2})-(\d{2})\b/,
  // 27 Dec, 27th of December 2026, 27-Dec-2026, 27-Dec-26
  dmName: new RegExp(
    `\\b(\\d{1,2})${ORD}[\\s\\-./]*(?:of\\s+)?(${MONTH})\\b\\.?(?:[,\\s\\-./]*(\\d{4})\\b|[-/](\\d{2})\\b(?![:.]\\d))?`,
    'i',
  ),
  mdName: new RegExp(`\\b(${MONTH})\\.?\\s+(\\d{1,2})${ORD}\\b(?:,?\\s*(\\d{4}))?`, 'i'),
  num: /\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\b(?!\s*(?:am|pm|hrs?|hours?)\b)/i,
  nights: /\b(?:for\s+)?(\d{1,2})\s*nights?\b/i,
  time12: /\b(\d{1,2})(?:[:.]([0-5]\d))?\s*(am|pm)\b/gi,
  time24: /\b([01]?\d|2[0-3]):([0-5]\d)\b/g,
};
const MODE_WORDS = [
  ['flight', /\b(flight|fly|flying|plane|air)\b/i],
  ['train', /\b(train|rail|railway)\b/i],
  ['bus', /\b(bus|coach)\b/i],
  ['car', /\b(drive|driving|car|cab|taxi|road\s*trip|by\s+road)\b/i],
  ['trek', /\b(trek|trekking|hike|hiking|walk|walking|on\s+foot)\b/i],
  ['other', /\b(ferry|boat|ship|cruise)\b/i],
];

function resolveYear(d, m, y, ctx) {
  if (y) {
    y = +y;
    if (y < 100) y += 2000;
    return mkISO(y, m, d);
  }
  let cand = mkISO(ctx.ref.y, m, d);
  if (cand < ctx.refISO) cand = mkISO(ctx.ref.y + 1, m, d);
  if (ctx.anchor && cand < ctx.anchor) {
    // later than the date before it, e.g. "30 Dec ... 3 Jan": roll into next year, but not if that makes a year-long jump (likely a typo)
    const bumped = mkISO(+cand.slice(0, 4) + 1, m, d);
    if (diffDays(ctx.anchor, bumped) <= 120) cand = bumped;
  }
  return cand;
}
const okDate = (iso) => isISO(iso);

// Find dates in text. Returns { dates: [iso...], rest: text with the dates removed }
function pullDates(text, ctx) {
  const dates = [];
  let rest = text;
  const take = (re, build) => {
    const m = rest.match(re);
    if (!m) return false;
    const out = build(m);
    if (!out || !out.every(okDate)) return false;
    dates.push(...out);
    rest = rest.slice(0, m.index) + ' ' + rest.slice(m.index + m[0].length);
    return true;
  };
  take(RE.rangeSameMonthDM, (m) => {
    const mo = MI(m[3]);
    const a = resolveYear(+m[1], mo, m[4], ctx);
    const b = resolveYear(+m[2], mo, m[4] || a.slice(0, 4), ctx);
    return [a, b];
  });
  if (!dates.length)
    take(RE.rangeSameMonthMD, (m) => {
      const mo = MI(m[1]);
      const a = resolveYear(+m[2], mo, m[4], ctx);
      const b = resolveYear(+m[3], mo, m[4] || a.slice(0, 4), ctx);
      return [a, b];
    });
  for (let i = 0; i < 4; i++) {
    const before = dates.length;
    take(RE.iso, (m) => [mkISO(+m[1], +m[2], +m[3])]) ||
      take(RE.dmName, (m) => [
        resolveYear(+m[1], MI(m[2]), m[3] || m[4], { ...ctx, anchor: dates[dates.length - 1] || ctx.anchor }),
      ]) ||
      take(RE.mdName, (m) => [
        resolveYear(+m[2], MI(m[1]), m[3], { ...ctx, anchor: dates[dates.length - 1] || ctx.anchor }),
      ]) ||
      take(RE.num, (m) =>
        +m[2] >= 1 && +m[2] <= 12
          ? [resolveYear(+m[1], +m[2], m[3], { ...ctx, anchor: dates[dates.length - 1] || ctx.anchor })]
          : null,
      );
    if (dates.length === before) break;
  }
  // a range given as two dates: make sure it runs forward (25 Dec - 3 Jan across New Year)
  if (dates.length >= 2 && dates[1] < dates[0] && !/\d{4}/.test(text)) {
    const y = +dates[1].slice(0, 4) + 1;
    const bumped = mkISO(y, +dates[1].slice(5, 7), +dates[1].slice(8, 10));
    // 25 Dec - 3 Jan crosses New Year. 30 Dec - 25 Dec would be a year-long stay, which is far more likely a typo: leave it to be swapped.
    if (diffDays(dates[0], bumped) <= 120) dates[1] = bumped;
  }
  return { dates, rest };
}

function pullTimes(text) {
  const found = [];
  let rest = text;
  const grab = (re, conv) => {
    rest = rest.replace(re, (...a) => {
      const t = conv(a);
      if (t) {
        found.push({ at: a[a.length - 2], t });
        return ' ';
      }
      return a[0];
    });
  };
  const f12 = new RegExp(RE.time12.source, 'gi');
  const f24 = new RegExp(RE.time24.source, 'g');
  grab(f12, (a) => {
    let h = +a[1];
    if (h < 1 || h > 12) return null;
    const pm = /pm/i.test(a[3]);
    if (h === 12) h = pm ? 12 : 0;
    else if (pm) h += 12;
    return `${String(h).padStart(2, '0')}:${a[2] || '00'}`;
  });
  grab(f24, (a) => `${String(+a[1]).padStart(2, '0')}:${a[2]}`);
  found.sort((x, y) => x.at - y.at);
  return { times: found.map((x) => x.t), rest };
}

const clean = (s) =>
  s
    .replace(/\b(?:from|on|at|for|stay(?:ing)?\s+(?:in|at)|visit|in)\b\s*$/i, '')
    .replace(/^\s*(?:stay(?:ing)?\s+(?:in|at)|visit(?:ing)?|at|in|from)\b\s*/i, '')
    .replace(/[()[\]]/g, ' ')
    .replace(/\s*[,;:|]+\s*$/g, '')
    .replace(/^\s*[,;:|\-–—]+\s*/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*[-–—]\s*$/, '')
    .trim();

function parseLeg(line, ctx) {
  let mode;
  const by = line.match(/\bby\s+(train|bus|car|flight|air|road|cab|ferry|boat)\b|\bon\s+foot\b/i);
  let work = line;
  if (by) {
    mode = MODE_WORDS.find(([, re]) => re.test(by[1] || by[0]))?.[0] || 'other';
    work = work.replace(by[0], ' ');
  } else {
    const head = work.match(
      /^\s*(flight|fly|train|bus|coach|drive|driving|car|cab|taxi|trek|hike|walk|ferry|boat)\b[\s:.\-–—]*/i,
    );
    if (!head) return null;
    mode = MODE_WORDS.find(([, re]) => re.test(head[1]))[0];
    work = work.slice(head[0].length);
  }
  const { dates, rest: r1 } = pullDates(work, ctx);
  const { times, rest: r2 } = pullTimes(r1);
  let rest = r2.replace(/\s+[-–—]\s+(?=\s*$)/, ' ');
  let number = '';
  const nm =
    mode === 'flight'
      ? rest.match(/\b([A-Z][A-Z0-9]|[A-Z0-9][A-Z])\s?(\d{1,4})\b/)
      : mode === 'train'
        ? rest.match(/\b(\d{4,5})\b/)
        : null;
  if (nm) {
    number = nm[0].replace(/\s+/g, ' ').trim();
    rest = rest.replace(nm[0], ' ');
  }
  rest = clean(rest);
  let parts = rest
    .split(/\s*(?:\bto\b|->|→|=>|\s[-–—]\s)\s*/i)
    .map((x) => clean(x))
    .filter(Boolean);
  if (parts.length < 2 && /^[^-–—]+[-–—][^-–—]+$/.test(rest))
    parts = rest
      .split(/[-–—]/)
      .map((x) => clean(x))
      .filter(Boolean);
  if (parts.length < 2) return null;
  const leg = {
    kind: 'leg',
    mode,
    from: parts[0],
    to: parts.slice(1).join(' to '),
    number,
    departDate: dates[0] || '',
    arriveDate: dates[1] || '',
    departTime: times[0] || '',
    arriveTime: times[1] || '',
    line,
  };
  if (!leg.arriveDate && leg.departDate && (leg.arriveTime || leg.departTime)) leg.arriveDate = predictArriveDate(leg);
  return leg;
}

// "Activity: Temple tour at Puri, 28 Dec 10am"
function parseActivity(line, ctx) {
  const m = line.match(/^(?:activity|visit|see|do)\s*:\s*(.+)$/i);
  if (!m) return null;
  const { dates, rest: r1 } = pullDates(m[1], ctx);
  const { times, rest } = pullTimes(r1);
  const at = clean(rest).split(/\s+at\s+(?=[A-Z])/);
  return {
    kind: 'act',
    title: at[0].trim(),
    place: clean(at[1] || ''),
    date: dates[0] || '',
    time: times[0] || '',
    endTime: times[1] || '',
    memo: '',
    line,
  };
}

function parseStay(line, ctx) {
  const { dates, rest: r1 } = pullDates(line, ctx);
  const nm = r1.match(RE.nights);
  const rest = r1.replace(RE.nights, ' ');
  const place = clean(
    rest.replace(/\b(?:from|till|until|to|through|thru)\b/gi, ' ').replace(/(^|\s)[-–—](?=\s|$)/g, ' '),
  );
  if (!dates.length && !place) return null;
  let start = dates[0] || '',
    end = dates[1] || '';
  const notes = [];
  if (start && nm && !end) end = addDays(start, +nm[1]);
  else if (start && !end) {
    end = start;
    notes.push('Only one date found, so this is a one-day visit.');
  }
  if (start && end && end < start) {
    [start, end] = [end, start];
    notes.push('The end date was before the start, so the dates were swapped.');
  }
  return { kind: 'stay', place, startDate: start, endDate: end, line, notes };
}

// opts.day1: the date of Day 1, for day-by-day itineraries that give no dates
export function parse(text, referenceDate, opts = {}) {
  const refISO = isISO(referenceDate) ? referenceDate : fromUTC(Date.now());
  const ctx = { refISO, ref: { y: +refISO.slice(0, 4) }, anchor: null };
  if (looksLikeItinerary(text)) return parseItinerary(text, { ctx, pullDates, pullTimes, clean, day1: opts.day1 });
  const out = { name: '', items: [], warnings: [] };
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•·▪◦]|\d+[.)])\s+/, '').trim())
    .filter(Boolean);
  lines.forEach((line, idx) => {
    const named = line.match(/^(?:trip|title|name)\s*:\s*(.+)$/i);
    if (named) {
      out.name = named[1].trim();
      return;
    }
    const leg = parseLeg(line, ctx);
    const item = leg || parseActivity(line, ctx) || parseStay(line, ctx);
    if (!item) {
      out.warnings.push({ line, level: 'warn', text: 'Could not understand this line.' });
      return;
    }
    if (item.kind === 'stay' && !item.startDate && idx === 0 && lines.length > 1 && item.place.length <= 60) {
      out.name = item.place;
      return;
    }
    item.id = out.items.length;
    item.problems = [];
    if (item.kind === 'stay') {
      if (!item.place) item.problems.push('Add a place name.');
      if (!item.startDate) item.problems.push('No date found. Pick one.');
      (item.notes || []).forEach((n) => out.warnings.push({ line, level: 'info', text: n }));
    } else if (item.kind === 'act') {
      if (!item.title) item.problems.push('Add a name.');
      if (!item.date) item.problems.push('No date found. Pick one.');
    } else {
      if (!item.departDate) item.problems.push('No date found. Pick one.');
    }
    const d = item.kind === 'stay' ? item.startDate : item.kind === 'act' ? item.date : item.departDate;
    if (d) ctx.anchor = d;
    out.items.push(item);
  });
  // overlaps and gaps between stays
  const stays = out.items.filter((i) => i.kind === 'stay' && i.startDate).sort((a, b) => cmp(a.startDate, b.startDate));
  for (let i = 1; i < stays.length; i++) {
    const prev = stays[i - 1],
      cur = stays[i];
    if (cur.startDate < prev.endDate)
      out.warnings.push({
        line: cur.line,
        level: 'warn',
        text: `Overlaps with ${prev.place || 'the stay before'} (${prev.startDate} to ${prev.endDate}).`,
      });
    else if (diffDays(prev.endDate, cur.startDate) > 1)
      out.warnings.push({
        line: cur.line,
        level: 'info',
        text: `${diffDays(prev.endDate, cur.startDate) - 1} day(s) between ${prev.place || 'the stay before'} and ${cur.place || 'this stay'} have no place yet.`,
      });
  }
  return out;
}

// Optional: add a travel leg wherever one stay hands over to the next (same or next day).
export function connectStays(items, mode = 'car') {
  const stays = items
    .filter((i) => i.kind === 'stay' && i.startDate && i.place)
    .sort((a, b) => cmp(a.startDate, b.startDate));
  const legs = [];
  for (let i = 1; i < stays.length; i++) {
    const a = stays[i - 1],
      b = stays[i];
    const gap = diffDays(a.endDate, b.startDate);
    if (gap < 0 || gap > 1 || a.place === b.place) continue;
    const exists = items.some(
      (x) => x.kind === 'leg' && x.departDate === a.endDate && x.from === a.place && x.to === b.place,
    );
    if (!exists)
      legs.push({
        kind: 'leg',
        mode,
        from: a.place,
        to: b.place,
        departDate: a.endDate,
        departTime: '',
        arriveDate: '',
        arriveTime: '',
        number: '',
        auto: true,
        problems: [],
        line: `${a.place} to ${b.place}`,
      });
  }
  return legs;
}

// Turns a whole trip back into the same text format, so it can be shared and pasted back in.
export { toUTC };
