import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore } from '../public/js/store.js';
import { buildICS, eventFor, googleLink, fold } from '../public/js/ics.js';
import { planText, readableText } from '../public/js/share.js';
import { parse } from '../public/js/quickplan.js';
import { zonedToUTC } from '../public/js/dates.js';

const NOW = new Date(Date.UTC(2026, 11, 5, 8, 0));
function sample() {
  const s = createStore();
  const t = s.create('trip', { name: 'Odisha, with family' });
  s.create('stay', {
    tripId: t,
    place: 'Puri',
    startDate: '2026-12-25',
    endDate: '2026-12-28',
    address: 'Beach Rd; Puri',
    status: 'booked',
  });
  s.create('leg', {
    tripId: t,
    mode: 'flight',
    from: 'BLR',
    to: 'BBI',
    number: '6E 512',
    departDate: '2026-12-25',
    departTime: '06:30',
    arriveTime: '08:45',
    bookingRef: 'ABC123',
    seat: '12A',
    status: 'booked',
  });
  s.create('leg', {
    tripId: t,
    mode: 'train',
    from: 'Bhubaneswar',
    to: 'Puri',
    departDate: '2026-12-25',
    departTime: '11:00',
    number: '12864',
  });
  s.create('leg', { tripId: t, mode: 'car', from: 'Puri', to: 'Konark', departDate: '2026-12-27' });
  return { s, t };
}
test('ics: valid structure, all-day end is exclusive, floating times, escaping, CRLF', () => {
  const { s } = sample();
  const ics = buildICS({ name: 'Odisha, with family', stays: s.list('stay'), legs: s.list('leg'), now: NOW });
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n'));
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 4);
  assert.match(ics, /DTSTART;VALUE=DATE:20261225\r\nDTEND;VALUE=DATE:20261229/); // stay 25..28 inclusive
  assert.match(ics, /DTSTART:20261225T063000\r\nDTEND:20261225T084500/); // floating flight
  assert.match(ics, /DTSTART;VALUE=DATE:20261227\r\nDTEND;VALUE=DATE:20261228/); // car, no time => all-day
  assert.match(ics, /X-WR-CALNAME:Odisha\\, with family/);
  assert.match(ics, /LOCATION:Beach Rd\\; Puri/);
  assert.ok(
    ics
      .split('\n')
      .slice(0, -1)
      .every((l) => l.endsWith('\r')),
    'every line ends in CRLF',
  );
  // stable UIDs: building twice yields identical event ids
  const again = buildICS({ name: 'x', stays: s.list('stay'), legs: s.list('leg'), now: NOW });
  const uids = (x) =>
    x
      .match(/UID:.*/g)
      .sort()
      .join();
  assert.equal(uids(ics), uids(again));
});
test('ics: leg without arrival time ends 1h later, across midnight too; alarms optional', () => {
  const ev = eventFor('leg', {
    id: 'a',
    mode: 'bus',
    from: 'X',
    to: 'Y',
    departDate: '2026-12-25',
    departTime: '23:30',
  });
  assert.deepEqual(ev.end, { date: '2026-12-26', time: '00:30', tz: undefined });
  const ics = buildICS({
    name: 'n',
    legs: [{ id: 'a', mode: 'bus', from: 'X', to: 'Y', departDate: '2026-12-25', departTime: '10:00' }],
    now: NOW,
    alarmMinutes: 120,
  });
  assert.match(ics, /BEGIN:VALARM[\s\S]*TRIGGER:-PT120M[\s\S]*END:VALARM/);
});
test('ics: time zones convert to the right UTC instant (IST has no DST, London does)', () => {
  assert.equal(zonedToUTC('2026-12-25', '06:30', 'Asia/Kolkata').toISOString(), '2026-12-25T01:00:00.000Z');
  assert.equal(zonedToUTC('2026-07-01', '12:00', 'Europe/London').toISOString(), '2026-07-01T11:00:00.000Z');
  assert.equal(zonedToUTC('2026-12-25', '12:00', 'Europe/London').toISOString(), '2026-12-25T12:00:00.000Z');
  const ics = buildICS({
    name: 'n',
    legs: [
      {
        id: 'z',
        mode: 'flight',
        from: 'BLR',
        to: 'LHR',
        departDate: '2026-12-25',
        departTime: '02:00',
        depTz: 'Asia/Kolkata',
        arriveDate: '2026-12-25',
        arriveTime: '08:30',
        arrTz: 'Europe/London',
      },
    ],
    now: NOW,
  });
  assert.match(ics, /DTSTART:20261224T203000Z\r\nDTEND:20261225T083000Z/);
});
test('ics: long non-ASCII lines fold on character boundaries', () => {
  const line = 'SUMMARY:' + 'ओडिशा यात्रा '.repeat(12);
  const folded = fold(line);
  for (const part of folded.split('\r\n ')) assert.ok(new TextEncoder().encode(part).length <= 75);
  assert.equal(folded.replace(/\r\n /g, ''), line);
});
test('google link carries title, dates, location', () => {
  const { s } = sample();
  const link = googleLink(
    eventFor(
      'leg',
      s.list('leg').find((l) => l.mode === 'flight'),
    ),
  );
  const u = new URL(link);
  assert.equal(u.searchParams.get('action'), 'TEMPLATE');
  assert.match(u.searchParams.get('text'), /Flight 6E 512: BLR to BBI/);
  assert.equal(u.searchParams.get('dates'), '20261225T063000/20261225T084500');
});
test('plan text round-trips through Quick plan', () => {
  const { s, t } = sample();
  const txt = planText(s, t);
  const r = parse(txt, '2026-12-05');
  assert.equal(r.name, 'Odisha, with family');
  assert.equal(r.items.filter((i) => i.kind === 'stay').length, 1);
  const legs = r.items.filter((i) => i.kind === 'leg');
  assert.equal(legs.length, 3);
  const fl = legs.find((l) => l.mode === 'flight');
  assert.deepEqual(
    [fl.from, fl.to, fl.number, fl.departDate, fl.departTime, fl.arriveTime],
    ['BLR', 'BBI', '6E 512', '2026-12-25', '06:30', '08:45'],
  );
  assert.ok(
    r.items.every((i) => !i.problems.length),
    JSON.stringify(r.items.filter((i) => i.problems.length)),
  );
  assert.equal(r.items.find((i) => i.kind === 'stay').place, 'Puri');
});
test('readable text lists each day', () => {
  const { s, t } = sample();
  const txt = readableText(s, t);
  assert.match(txt, /Friday, 25 December \(day 1\)/);
  assert.match(txt, /Check in: Puri/);
  assert.match(txt, /✈️ Flight 6E 512: BLR to BBI at 6:30 am/);
  assert.match(txt, /Check out: Puri/);
});
