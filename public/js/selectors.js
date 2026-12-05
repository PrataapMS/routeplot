// Read-side helpers: turn raw entities into what the screens show.
import { addDays, cmp, diffDays, eachDay, isISO, isTime } from './dates.js';

// A trip's dates: the ones typed in, stretched to cover everything planned in it (or null when it has none).
export const tripSpan = (store, t) =>
  tripRange(t, tripStays(store, t.id), tripLegs(store, t.id), tripActs(store, t.id));

export const TRIP_ORDERS = {
  upcoming: 'Upcoming first, past trips at the end',
  date: 'By date, oldest first',
  name: 'By name',
};
const byStart = (a, b) => cmp(a.span?.start || '9999', b.span?.start || '9999') || cmp(a.t.name || '', b.t.name || '');

// The home list as sections. "upcoming": current and future trips, soonest first, then trips with no dates,
// then a separate "Past trips" section with the most recent first. Other orders give a single section.
export function tripLists(store, today, order = 'upcoming') {
  const all = store.list('trip', store.live).map((t) => ({ t, span: tripSpan(store, t) }));
  if (order === 'name')
    return [
      {
        title: '',
        trips: all.sort((a, b) => cmp((a.t.name || '').toLowerCase(), (b.t.name || '').toLowerCase())).map((x) => x.t),
      },
    ];
  if (order === 'date') return [{ title: '', trips: all.sort(byStart).map((x) => x.t) }];
  const past = all
    .filter((x) => x.span && x.span.end < today)
    .sort((a, b) => cmp(b.span.end, a.span.end) || cmp(a.t.name || '', b.t.name || ''));
  const next = all.filter((x) => !past.includes(x)).sort(byStart);
  return [
    { title: 'Upcoming', trips: next.map((x) => x.t) },
    { title: 'Past trips', trips: past.map((x) => x.t) },
  ].filter((s) => s.trips.length);
}
export const trips = (store) =>
  store
    .list('trip', store.live)
    .sort((a, b) => cmp(a.startDate || '9999', b.startDate || '9999') || cmp(a.name || '', b.name || ''));
export const tripStays = (store, tripId) =>
  store
    .list('stay', (o) => o.tripId === tripId && !o.deleted)
    .sort((a, b) => cmp(a.startDate || '9999', b.startDate || '9999'));
export const tripLegs = (store, tripId) =>
  store
    .list('leg', (o) => o.tripId === tripId && !o.deleted)
    .sort((a, b) =>
      cmp((a.departDate || '9999') + (a.departTime || '99:99'), (b.departDate || '9999') + (b.departTime || '99:99')),
    );

export const tripActs = (store, tripId) => store.list('act', (o) => o.tripId === tripId && !o.deleted).sort(actOrder);
// Untimed activities sit at midday, in the order they were listed.
export const actTime = (a) => (isTime(a.time) ? a.time : '12:00');
export const actOrder = (a, b) =>
  cmp((a.date || '9999') + actTime(a), (b.date || '9999') + actTime(b)) ||
  (Number(a.seq) || 0) - (Number(b.seq) || 0) ||
  cmp(a.title || '', b.title || '');

// Trip dates: use the ones typed in, otherwise stretch to cover everything planned.
export function tripRange(trip, stays, legs, acts = []) {
  const dates = [];
  if (isISO(trip.startDate)) dates.push(trip.startDate);
  if (isISO(trip.endDate)) dates.push(trip.endDate);
  for (const s of stays) {
    if (isISO(s.startDate)) dates.push(s.startDate);
    if (isISO(s.endDate)) dates.push(s.endDate);
  }
  for (const l of legs) {
    if (isISO(l.departDate)) dates.push(l.departDate);
    if (isISO(l.arriveDate)) dates.push(l.arriveDate);
  }
  for (const a of acts) if (isISO(a.date)) dates.push(a.date);
  if (!dates.length) return null;
  dates.sort();
  const start = isISO(trip.startDate) ? (dates[0] < trip.startDate ? dates[0] : trip.startDate) : dates[0];
  const end = isISO(trip.endDate)
    ? dates[dates.length - 1] > trip.endDate
      ? dates[dates.length - 1]
      : trip.endDate
    : dates[dates.length - 1];
  return { start, end };
}

// One entry per calendar day with everything that happens on it.
export function tripDays(store, tripId) {
  const trip = store.get(tripId);
  if (!trip) return [];
  const stays = tripStays(store, tripId);
  const legs = tripLegs(store, tripId);
  const acts = tripActs(store, tripId);
  const range = tripRange(trip, stays, legs, acts);
  if (!range) return [];
  return eachDay(range.start, range.end).map((date, i) => {
    const dayStays = stays
      .filter((s) => isISO(s.startDate) && date >= s.startDate && date <= (isISO(s.endDate) ? s.endDate : s.startDate))
      .map((s) => ({
        stay: s,
        first: date === s.startDate,
        last: date === (isISO(s.endDate) ? s.endDate : s.startDate),
      }));
    const dayLegs = [];
    for (const l of legs) {
      if (l.departDate === date) dayLegs.push({ leg: l, role: 'depart' });
      else if (l.arriveDate === date && l.arriveDate !== l.departDate) dayLegs.push({ leg: l, role: 'arrive' });
    }
    const when = (x) => (x.role === 'depart' ? x.leg.departTime || x.leg.arriveTime || '' : x.leg.arriveTime || '');
    dayLegs.sort((a, b) => cmp(when(a), when(b)));
    const dayActs = acts.filter((a) => a.date === date);
    // journeys and activities share one timeline, so the day reads in the order it happens
    const timeline = [
      ...dayLegs.map((x) => ({ kind: 'leg', ...x, at: when(x) })),
      ...dayActs.map((a) => ({ kind: 'act', act: a, at: actTime(a) })),
    ];
    // A day that was arranged by hand (every item has an order number) keeps that order; otherwise follow the clock.
    const sq = (x) => {
      const v = x.kind === 'act' ? x.act.seq : x.leg.seq;
      return v === '' || v == null || Number.isNaN(+v) ? null : +v;
    };
    const arrivals = timeline.filter((x) => x.role === 'arrive'),
      rest = timeline.filter((x) => x.role !== 'arrive');
    if (rest.length > 1 && rest.every((x) => sq(x) != null)) rest.sort((a, b) => sq(a) - sq(b) || cmp(a.at, b.at));
    else rest.sort((a, b) => cmp(a.at, b.at));
    arrivals.sort((a, b) => cmp(a.at, b.at));
    timeline.splice(0, timeline.length, ...arrivals, ...rest);
    return {
      date,
      n: i + 1,
      stays: dayStays,
      legs: dayLegs,
      acts: dayActs,
      timeline,
      empty: !dayStays.length && !dayLegs.length && !dayActs.length,
    };
  });
}

// "Trip at a glance": what is planned, what still needs doing.
export function glance(store, tripId, today) {
  const trip = store.get(tripId);
  const stays = tripStays(store, tripId);
  const legs = tripLegs(store, tripId);
  const days = tripDays(store, tripId);
  const acts = tripActs(store, tripId);
  const items = [...stays, ...legs, ...acts];
  const by = (st) => items.filter((x) => (x.status || 'planned') === st).length;
  const range = days.length ? { start: days[0].date, end: days[days.length - 1].date } : null;
  const gaps = days.filter((d) => !d.stays.length).length; // days with no place to stay
  const needsTimes = legs.filter((l) => !isTime(l.departTime)).length;
  let upcoming = null;
  if (today) {
    const cand = [];
    for (const l of legs)
      if (l.departDate >= today) cand.push({ kind: 'leg', date: l.departDate, time: l.departTime || '', item: l });
    for (const s of stays) if (s.startDate >= today) cand.push({ kind: 'stay', date: s.startDate, time: '', item: s });
    for (const a of acts)
      if (a.date >= today) cand.push({ kind: 'act', date: a.date, time: isTime(a.time) ? a.time : '', item: a });
    cand.sort((a, b) => cmp(a.date + a.time, b.date + b.time));
    upcoming = cand[0] || null;
  }
  return {
    trip,
    range,
    dayCount: days.length,
    stays: stays.length,
    legs: legs.length,
    acts: acts.length,
    booked: by('booked'),
    planned: by('planned'),
    idea: by('idea'),
    gaps,
    needsTimes,
    upcoming,
    daysToGo: range && today && range.start > today ? diffDays(today, range.start) : null,
    onTrip: !!(range && today && today >= range.start && today <= range.end),
  };
}
export { addDays };
