// Day-by-day itineraries, the kind tour operators and trek organisers send:
//   Day 1 – 27-Dec-2026                                   Day 1
//   Pickup from X airport at 9.30am, Travel to Puri, ...  Drive from Rishikesh to Lohajung
//                                                         Drive distance: 270 km | Pick up Time: 5.30 am
// Each day becomes journeys (legs). Stays are worked out from where each day ends.
// Everything else (sights, distances, prose) is kept as notes. Plain rules, no AI.
import { addDays, isISO, shortDate } from './dates.js';
import { predictArriveDate } from './transport.js';

const DAY = /^\s*day\s*0?(\d{1,2})\b\s*(?:[:.)\-–—|]+\s*|\s+|$)(.*)$/i;
const WEEKDAY = /\b(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:day|sday|nesday|rsday|urday)?\b\.?/gi;
const KV = /^([A-Za-z][^:]{1,40}?)(?<!\d)\s*:\s*(.+)$/;
const GENERIC = /^(?:the\s+)?(airport|(?:railway\s+)?station|bus\s+(?:stand|station)|hotel|port|jetty)$/i;

const MODE_HINTS = [
  ['flight', /\b(flight|fly|flying|plane|air)\b/i],
  ['train', /\b(train|rail|railway)\b/i],
  ['bus', /\b(bus|coach)\b/i],
  ['trek', /\b(trek|trekking|hike|hiking|walk|walking|on\s+foot)\b/i],
  ['other', /\b(ferry|boat|ship|cruise)\b/i],
  ['car', /\b(drive|driving|car|cab|taxi|pick\s*-?\s*up|pickup|drop|transfer|by\s+road)\b/i],
];
const modeIn = (s) => MODE_HINTS.find(([, re]) => re.test(s))?.[0] || null;

// A sight that is really a place on the way: "Konark", "Sakshi Gopal", "Bhubaneshwar Local Temples".
// Only used for items named between two movements of the same day, never for a day spent in one place.
const ACTIVITY =
  /\b(tour|temples?|shopping|sightseeing|visit|darshan|snan|bath|lunch|dinner|breakfast|market|museum|beach|leisure|rest|free|check|hotel|local|city|walk|excursion|cruise|show|park|trek|drive)\b/i;
function stopOf(text) {
  const t = text.trim();
  if (/\d/.test(t) || t.split(/\s+/).length > 5) return null;
  const m = t.match(/^((?:[A-Z][\w'’-]*\s*){1,3}?)\s+(?:[Ll]ocal|[Cc]ity)\b/);
  if (m) return { place: m[1].trim(), sight: t };
  return /^[A-Z]/.test(t) && !ACTIVITY.test(t) ? { place: t, sight: '' } : null;
}

export function looksLikeItinerary(text) {
  return (
    String(text || '')
      .split(/\r?\n/)
      .filter((l) => DAY.test(l.replace(/^\s*[-*•·▪◦]\s+/, ''))).length >= 2
  );
}

const isProse = (line) =>
  /[a-z0-9)\]]\.\s+[A-Z]/.test(line) ||
  line.length > 160 ||
  (/\.$/.test(line) && line.split(/\s+/).length >= 5) ||
  (/^(?:you|it|we|please|note|the|this|transport|our)\b/i.test(line) && line.split(/\s+/).length >= 5);

export function parseItinerary(text, { ctx, pullDates, pullTimes, clean, day1 }) {
  const firstTime = (s) => pullTimes(s).times[0] || '';
  const place = (s) => {
    const p = clean(
      String(s || '')
        .replace(/\b(?:in the|early|late)\s+(?:morning|afternoon|evening|night)\b/gi, ' ')
        .replace(/\s+by\s*$/i, ''),
    );
    return /[A-Za-z]/.test(p) && p.length <= 60 ? p : '';
  };

  // 1. Split into a heading part and one block per day
  const pre = [],
    days = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/^\s*[-*•·▪◦]\s+/, '').trim();
    if (!line) continue;
    const m = line.match(DAY);
    if (m) days.push({ n: +m[1], head: m[2] || '', body: [], line });
    else if (days.length) days[days.length - 1].body.push(line);
    else pre.push(line);
  }
  const out = { name: '', items: [], warnings: [], itinerary: true, needsDay1: false };
  for (const l of pre) {
    const named = l.match(/^(?:trip|title|name)\s*:\s*(.+)$/i);
    if (named) {
      out.name = named[1].trim();
      break;
    }
  }
  if (!out.name && pre[0] && pre[0].length <= 60 && !isProse(pre[0])) out.name = pre[0].replace(/[:\-–—]+$/, '').trim();

  // 2. Dates: from the day headings, else counted from Day 1
  const dctx = { ...ctx };
  for (const d of days) {
    const { dates, rest } = pullDates(d.head, dctx);
    d.date = dates[0] || '';
    if (d.date) dctx.anchor = d.date;
    const title = rest
      .replace(WEEKDAY, ' ')
      .replace(/^[\s,;:|()\-–—]+|[\s,;:|()\-–—]+$/g, '')
      .trim();
    if (/[A-Za-z]{2}/.test(title)) d.body.unshift(title);
  }
  const dated = days.filter((d) => d.date);
  for (const d of days) {
    if (d.date) continue;
    const near = dated.reduce((best, x) => (!best || Math.abs(x.n - d.n) < Math.abs(best.n - d.n) ? x : best), null);
    if (near) d.date = addDays(near.date, d.n - near.n);
    else if (isISO(day1)) d.date = addDays(day1, d.n - (days[0]?.n ?? 1));
  }
  out.needsDay1 = !dated.length && !isISO(day1);

  // 3. Read each day: movements, timed fields, notes and sights
  const known = [];
  const resolve = (p) => {
    const g = p && p.match(GENERIC);
    if (!g) return p;
    const word = g[1].toLowerCase().split(/\s+/).pop();
    return (
      [...known].reverse().find((k) => !GENERIC.test(k) && k.toLowerCase().includes(word)) ||
      p.replace(/^the\s+/i, '').replace(/^./, (c) => c.toUpperCase())
    );
  };
  const remember = (...ps) =>
    ps.forEach((p) => {
      if (p && !GENERIC.test(p)) known.push(p);
    });

  function parseMove(seg) {
    const { times, rest } = pullTimes(seg);
    const s = rest.replace(/\s+/g, ' ').trim();
    const mode = modeIn(s);
    let m;
    const viaSplit = (y) => {
      const [to, via] = y.split(/\s+via\s+/i);
      return { to: place(to), via: via ? place(via) : '' };
    };
    if ((m = s.match(/\bpick(?:\s*-?\s*up|ed\s+up)\s+(?:from|at)\s+(.+)$/i))) {
      const from = place(m[1]);
      return from && { from, departTime: times[0] || '', mode: mode || 'car' };
    }
    if ((m = s.match(/\bdrop(?:\s*-?\s*off|ped)?\s+(?:to|at)\s+(.+)$/i))) {
      const to = place(m[1]);
      return to && { to, arriveTime: times[0] || '', mode: mode || 'car', drop: true };
    }
    if ((m = s.match(/\bfrom\s+(.+?)\s+(?:to|till|until|->|→)\s+(.+)$/i))) {
      const from = place(m[1]),
        { to, via } = viaSplit(m[2]);
      return (
        from && to && { from, to, via, departTime: times[0] || '', arriveTime: times[1] || '', mode: mode || 'car' }
      );
    }
    if (
      (m = s.match(
        /^(?:then\s+)?(?:travel|transfer|proceed|drive|depart|head|return|trek|hike|walk|go|move|journey|leave|fly|sail|cruise)\w*\s+(?:back\s+)?(?:on\s+)?to(?:wards)?\s+(.+)$/i,
      ))
    ) {
      const { to, via } = viaSplit(m[1]);
      return to && { to, via, departTime: times[0] || '', mode: mode || 'car' };
    }
    if ((m = s.match(/^(?:arrive|arrival|reach)\w*\s+(?:at|in)?\s*(.+)$/i))) {
      const to = place(m[1]);
      return to && { to, arriveTime: times[0] || '', mode, arrival: true };
    }
    if (
      mode &&
      (m = s.match(
        /^(?:(?:drive|trek|hike|walk|fly|flight|train|bus|cab|taxi|ferry|boat)\s+)?(.+?)\s+(?:to|->|→)\s+(.+?)(?:\s+by\s+\w+)?$/i,
      ))
    ) {
      const from = place(m[1]),
        { to, via } = viaSplit(m[2]);
      return from && to && { from, to, via, departTime: times[0] || '', arriveTime: times[1] || '', mode };
    }
    return null;
  }

  for (const d of days) {
    Object.assign(d, { segs: [], notes: [], acts: [], prose: [], stayHint: '', departTime: '', arriveTime: '' });
    const keyed = (seg) => {
      const m = seg.match(KV);
      if (!m) return segment(seg);
      const k = m[1].trim(),
        v = m[2].trim();
      const t = firstTime(v);
      if (t && /\b(?:pick\s*-?\s*up|depart\w*|start\w*|report\w*|leav\w*)\b(?!\s*(?:point|location|place))/i.test(k)) {
        d.departTime ||= t;
        return;
      }
      if (t && /\b(?:drop(?:\s*-?\s*off)?|arriv\w*|reach\w*|eta)\b(?!\s*(?:point|location|place))/i.test(k)) {
        d.arriveTime ||= t;
        return;
      }
      if (/hotel|stay|accommodation|lodg|camp|overnight|night\s*halt|check\s*-?\s*in/i.test(k) && v.length <= 60)
        d.stayHint = place(v);
      d.notes.push(`${k}: ${v}`);
    };
    const segment = (seg) => {
      const s = seg.trim();
      if (!s) return;
      const mv = parseMove(s);
      if (mv) {
        d.segs.push({ mv });
        return;
      }
      const { times, rest } = pullTimes(s);
      const title = clean(rest.replace(/\b(?:at|from|by|around)\s*$/i, '')) || s;
      d.segs.push({
        act: {
          title: title.replace(/[.;]+$/, ''),
          time: times[0] || '',
          endTime: times[1] || '',
          place: stopOf(title)?.place || '',
        },
      });
    };
    for (const line of d.body) {
      if (line.includes('|')) line.split('|').forEach((x) => keyed(x.trim()));
      else if (KV.test(line)) keyed(line);
      else if (isProse(line)) d.prose.push(line);
      else line.split(/\s*,\s*(?![^()]*\))/).forEach(segment);
    }
  }

  // 4. Build legs, following where the traveller is from day to day
  let loc = '';
  const legs = [];
  for (const d of days) {
    const seenBefore = new Set(known.map((k) => k.toLowerCase()));
    const dayLegs = [];
    let open = null;
    const close = (leg) => dayLegs.push(leg);
    d.segs.forEach((seg, idx) => {
      if (seg.act) {
        d.acts.push({ ...seg.act, idx });
        return;
      } // places and sights are things to do, not journeys
      const mv = { ...seg.mv, idx };
      if (mv.arrival && !mv.from && !open && !loc && !dayLegs.length) {
        loc = resolve(mv.to);
        remember(loc);
        return;
      }
      if (mv.from && mv.to) {
        if (open) close(open);
        open = null;
        close({ ...mv });
      } else if (mv.from) {
        if (open) close(open);
        open = { ...mv };
      } else if (open) {
        close({
          ...open,
          to: mv.to,
          via: mv.via || open.via || '',
          arriveTime: mv.arriveTime || open.arriveTime || '',
          mode: open.mode || mv.mode,
        });
        open = null;
      } else close({ ...mv, from: '' });
    });
    if (open) close({ ...open, to: d.stayHint || '' });
    for (const leg of dayLegs) {
      leg.from = resolve(leg.from || loc);
      leg.to = resolve(leg.to);
      // a journey that goes back to a hub or to somewhere already visited closes the day
      leg.ret =
        !!leg.drop ||
        /\b(airport|station|junction|terminal|bus\s+stand)\b/i.test(leg.to) ||
        (!!leg.to &&
          leg.to.toLowerCase() !== (leg.from || '').toLowerCase() &&
          seenBefore.has(leg.to.toLowerCase()) &&
          d.n > days[0].n);
      remember(leg.from, leg.to);
      if (leg.to) loc = leg.to;
    }
    if (dayLegs.length) {
      const first = dayLegs[0],
        last = dayLegs[dayLegs.length - 1];
      if (d.departTime && !first.departTime) first.departTime = d.departTime;
      if (d.arriveTime && !last.arriveTime) last.arriveTime = d.arriveTime;
      for (const p of d.prose) {
        const arr = p.match(/\b(?:reach|arrive|arrival)\w*\b[^.]*?\b(?:by|at|around|approx\.?)\s+([^.]+)/i);
        if (arr && !last.arriveTime) last.arriveTime = firstTime(arr[1]);
        const dep = p.match(/\b(?:depart|leave|start|pick(?:ed)?\s*up|arranged\s+from)\w*\b[^.]*?\bat\s+([^.]+)/i);
        if (dep && !first.departTime) first.departTime = firstTime(dep[1]);
      }
    } else if (!loc && d.stayHint) loc = d.stayHint;
    d.legs = dayLegs;
    d.endLoc = loc || d.stayHint;
    legs.push(...dayLegs.map((l) => ({ ...l, day: d })));
  }

  // 5. Stays: every night except the last day's is spent where that day ended
  const stays = [];
  days.forEach((d, i) => {
    if (i === days.length - 1 || !d.endLoc) return;
    const prev = stays[stays.length - 1];
    if (prev && prev.place.toLowerCase() === d.endLoc.toLowerCase() && prev.lastN === d.n - 1) {
      prev.lastN = d.n;
      prev.lastDay = d;
      prev.nights.push(d);
      return;
    }
    stays.push({ place: d.endLoc, firstDay: d, lastDay: d, lastN: d.n, nights: [d], memo: [] });
  });

  // 6. Notes: details of a day go with its main journey, else its first activity, else the stay
  const label = (d) => `Day ${d.n}${d.date ? ` (${shortDate(d.date)})` : ''}`;
  const legMemo = new Map(),
    actMemo = new Map();
  for (const d of days) {
    const main = d.legs.find((l) => l.from && l.to) || d.legs[0];
    const extra = [...d.notes, ...d.prose];
    if (main) legMemo.set(main, [main.via && `Via ${main.via}`, ...extra].filter(Boolean));
    else if (d.acts.length && extra.length) actMemo.set(d.acts[0], extra);
    else if (extra.length) {
      const st = stays.find((x) => x.nights.includes(d)) || stays.find((x) => x.lastN === d.n - 1);
      if (st) st.memo.push(`${label(d)}: ${extra.join('\n')}`);
      else
        out.warnings.push({
          line: d.line,
          level: 'info',
          text: 'Nothing to attach these notes to, so they were left out.',
        });
    }
    const st = stays.find((x) => x.nights.includes(d));
    if (st && d.stayHint && d.stayHint.toLowerCase() !== (d.endLoc || '').toLowerCase())
      st.memo.push(`${label(d)} stay: ${d.stayHint}`);
  }

  // 7. Items in day order
  const need = out.needsDay1 ? ['Pick the date of Day 1 above.'] : [];
  const items = [];
  for (const d of days) {
    // each day's journeys, activities, then any check in
    const legItems = new Map();
    for (const l of d.legs) {
      const leg = {
        kind: 'leg',
        mode: l.mode || 'car',
        from: l.from || '',
        to: l.to || '',
        number: '',
        departDate: d.date,
        departTime: l.departTime || '',
        arriveTime: l.arriveTime || '',
        arriveDate: '',
        memo: (legMemo.get(l) || []).join('\n'),
        line: d.line,
      };
      leg.arriveDate = predictArriveDate(leg);
      legItems.set(l, leg);
    }
    // order the day: text order, except a returning journey goes last and sights at a journey's destination follow it
    const pos = new Map();
    for (const l of d.legs) pos.set(l, l.ret ? 1e6 : l.idx);
    for (const a of d.acts) {
      let p = a.idx;
      for (const l of d.legs) {
        const to = (l.to || '').toLowerCase();
        if (
          !l.ret &&
          to &&
          l.idx > a.idx &&
          ((a.place || '').toLowerCase() === to || a.title.toLowerCase().includes(to))
        )
          p = l.idx + 0.5;
      }
      pos.set(a, p);
    }
    const order = [...d.legs, ...d.acts].sort((x, y) => pos.get(x) - pos.get(y));
    for (const x of order) {
      if (d.acts.includes(x))
        items.push({
          kind: 'act',
          title: x.title,
          date: d.date,
          time: x.time,
          endTime: x.endTime,
          place: x.place,
          memo: (actMemo.get(x) || []).join('\n'),
          line: d.line,
        });
      else items.push(legItems.get(x));
    }
    for (const s of stays.filter((x) => x.firstDay === d)) {
      items.push({
        kind: 'stay',
        place: s.place,
        startDate: s.firstDay.date,
        endDate: s.lastDay.date ? addDays(s.lastDay.date, 1) : '',
        memo: s.memo.join('\n'),
        inferred: true,
        line: s.firstDay.line,
      });
    }
  }
  let seq = 0;
  items.forEach((it, i) => {
    it.id = i;
    if (it.kind !== 'stay') it.seq = ++seq;
    it.problems = [...need];
    if (it.kind === 'act' && !it.title) it.problems.push('Add a name.');
    if (it.kind === 'leg' && !it.from && !it.to) it.problems.push('Add where this journey goes.');
  });
  out.items = items;
  if (stays.length)
    out.warnings.push({
      line: 'Stays',
      level: 'info',
      text: 'Worked out from where each day ends. Check them before adding.',
    });
  if (!days.some((d) => d.legs.length || d.acts.length || d.endLoc))
    out.warnings.push({
      line: days[0]?.line || '',
      level: 'warn',
      text: 'Could not find any places or journeys in this itinerary.',
    });
  return out;
}
