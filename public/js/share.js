// Text versions of a trip. planText can be pasted straight back into Quick plan.
import { shortDate, longDate, time12, isISO } from './dates.js';
import { modeOf, legTitle, legRoute } from './transport.js';
import { tripDays, tripLegs, tripStays, tripActs } from './selectors.js';
import { MONTHS } from './dates.js';
import { regionOf } from './places.js';

const full = (iso) =>
  !isISO(iso) ? '' : `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1].slice(0, 3)} ${iso.slice(0, 4)}`;

export function planText(store, tripId) {
  const trip = store.get(tripId);
  const lines = [`Trip: ${trip.name || 'My trip'}`];
  const items = [];
  for (const s of tripStays(store, tripId))
    items.push({
      d: s.startDate || '9999',
      t: '',
      line: `- ${s.place || 'Stay'}, ${s.startDate ? full(s.startDate) : ''}${s.endDate && s.endDate !== s.startDate ? ' - ' + full(s.endDate) : ''}`.replace(
        /, $/,
        '',
      ),
    });
  for (const l of tripLegs(store, tripId)) {
    const num = l.number ? ` ${l.number}` : '';
    const m = modeOf(l.mode);
    const word = m.label === 'Other' ? 'Ferry' : m.label;
    const when = l.departDate
      ? `${full(l.departDate)}${l.departTime ? ' ' + l.departTime : ''}${l.arriveTime ? ' - ' + (l.arriveDate && l.arriveDate !== l.departDate ? full(l.arriveDate) + ' ' : '') + l.arriveTime : ''}`
      : '';
    items.push({
      d: l.departDate || '9999',
      t: l.departTime || '',
      line: `- ${word}${num}: ${l.from || '?'} to ${l.to || '?'}${when ? ', ' + when : ''}`,
    });
  }
  for (const a of tripActs(store, tripId))
    items.push({
      d: a.date || '9999',
      t: a.time || '12:00',
      line: `- Activity: ${a.title || 'Activity'}${a.place ? ' at ' + a.place : ''}${a.date ? ', ' + full(a.date) : ''}${a.time ? ' ' + a.time : ''}`,
    });
  items.sort((a, b) => (a.d + a.t < b.d + b.t ? -1 : a.d + a.t > b.d + b.t ? 1 : 0));
  return [...lines, ...items.map((i) => i.line)].join('\n');
}

// Friendly day-by-day text for WhatsApp or a printout.
export function readableText(store, tripId) {
  const trip = store.get(tripId);
  const days = tripDays(store, tripId);
  const out = [`${trip.name || 'My trip'}`];
  if (!days.length) return out.join('\n') + '\nNo plans yet.';
  out.push(`${shortDate(days[0].date)} to ${shortDate(days[days.length - 1].date)}`, '');
  for (const d of days) {
    out.push(`${longDate(d.date)} (day ${d.n})`);
    if (d.empty) out.push('  Nothing planned yet');
    for (const { stay, first, last } of d.stays)
      out.push(
        `  🏨 ${first ? 'Check in: ' : last ? 'Check out: ' : 'Staying: '}${stay.place || 'Stay'}${stay.address ? ' (' + stay.address + ')' : regionOf(stay.geo, stay.place || '') ? ' (' + regionOf(stay.geo, stay.place || '') + ')' : ''}`,
      );
    for (const x of d.timeline) {
      if (x.kind === 'act') {
        const a = x.act;
        out.push(
          `  📍 ${a.title || 'Activity'}${a.time ? ' at ' + time12(a.time) : ''}${a.place && !(a.title || '').includes(a.place) ? ' (' + a.place + (regionOf(a.geo, a.place) ? ', ' + regionOf(a.geo, a.place) : '') + ')' : ''}`,
        );
        if (a.notes) out.push(...a.notes.split('\n').map((n) => `     ${n}`));
        continue;
      }
      const { leg, role } = x;
      const t = role === 'depart' ? leg.departTime : leg.arriveTime;
      const arrOnly = role === 'depart' && !leg.departTime && leg.arriveTime;
      out.push(
        `  ${modeOf(leg.mode).icon} ${legTitle(leg)}: ${legRoute(leg)}${t ? (role === 'arrive' || arrOnly ? ' arrives ' : ' at ') + time12(t) : ''}${role === 'arrive' ? ' (arrives)' : ''}${leg.bookingRef ? ' · ref ' + leg.bookingRef : ''}`,
      );
      if (leg.notes) out.push(...leg.notes.split('\n').map((n) => `     ${n}`));
    }
    out.push('');
  }
  return out.join('\n').trim();
}
