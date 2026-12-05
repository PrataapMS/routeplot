import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, memoryStorage } from '../public/js/store.js';
import { tripDays, glance, tripRange } from '../public/js/selectors.js';
import { defaultsFor } from '../public/js/forms.js';
import { isISO, addDays, diffDays, eachDay, longDate, time12 } from '../public/js/dates.js';

test('dates: no time zone drift, leap days, invalid dates rejected', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(diffDays('2026-12-25', '2027-01-03'), 9);
  assert.equal(isISO('2026-02-31'), false);
  assert.equal(isISO('2026-2-3'), false);
  assert.equal(longDate('2026-12-25'), 'Friday, 25 December');
  assert.equal(time12('00:05'), '12:05 am');
  assert.equal(time12('12:00'), '12:00 pm');
  assert.equal(time12('23:59'), '11:59 pm');
  assert.equal(eachDay('2026-12-30', '2027-01-02').length, 4);
});
test('store: persists across reloads, outbox survives, local edits only use known fields, malformed ops are ignored', () => {
  const storage = memoryStorage();
  const a = createStore({ storage });
  a.create('trip', { name: 'Not shared' });
  assert.equal(a.outbox().length, 0, 'nothing queues up while the phone is not sharing');
  a.setSettings({ groupCode: 'X' });
  const t = a.create('trip', { name: 'Persist', hacked: 'x' });
  a.flush();
  const b = createStore({ storage });
  assert.equal(b.get(t).name, 'Persist');
  assert.equal(b.get(t).hacked, undefined);
  assert.equal(b.outbox().length, 1);
  assert.equal(
    b.applyRemote([
      { ent: 'trip', id: 'q' },
      { ent: 'Bad Type', id: 'z', set: { a: 1 }, t: '0000000000001-0000-x' },
      { ent: 'trip', id: 'z', set: { name: 'x' }, t: 'not-a-stamp' },
      null,
      7,
    ]),
    false,
  );
  const seen = [];
  const c = createStore({ storage: { getItem: () => '{bad json', setItem: (k, v) => seen.push(k) } });
  assert.equal(c.list('trip').length, 0, 'corrupt storage starts fresh instead of crashing');
  assert.ok(seen.includes('routeplot.v1.unreadable'), 'and the unreadable data is set aside, not overwritten');
});
test('store: same op twice and older op after newer change nothing', () => {
  const s = createStore();
  const id = s.create('trip', { name: 'v1' });
  const [first] = s.outbox();
  s.set('trip', id, { name: 'v2' });
  assert.equal(s.applyRemote([first]), false);
  assert.equal(s.get(id).name, 'v2');
});
test('days: overnight journey appears on both days; stay covers first to last day; undated and deleted items are skipped', () => {
  const s = createStore();
  const t = s.create('trip', { name: 'T' });
  s.create('stay', { tripId: t, place: 'Puri', startDate: '2026-12-25', endDate: '2026-12-27' });
  s.create('leg', {
    tripId: t,
    mode: 'train',
    from: 'A',
    to: 'B',
    departDate: '2026-12-27',
    departTime: '22:00',
    arriveDate: '2026-12-28',
    arriveTime: '06:00',
  });
  const gone = s.create('leg', { tripId: t, mode: 'bus', from: 'X', to: 'Y', departDate: '2026-12-26' });
  s.remove('leg', gone);
  s.create('leg', { tripId: t, mode: 'car', from: 'no', to: 'date' });
  const d = tripDays(s, t);
  assert.deepEqual(
    d.map((x) => x.date),
    ['2026-12-25', '2026-12-26', '2026-12-27', '2026-12-28'],
  );
  assert.equal(d[0].stays[0].first, true);
  assert.equal(d[2].stays[0].last, true);
  assert.equal(d[2].legs[0].role, 'depart');
  assert.equal(d[3].legs[0].role, 'arrive');
  assert.equal(d[1].legs.length, 0);
  const g = glance(s, t, '2026-12-20');
  assert.equal(g.daysToGo, 5);
  assert.equal(g.legs, 2);
  assert.equal(g.gaps, 1, 'the 28th has no stay');
  assert.equal(g.needsTimes, 1);
  assert.equal(g.upcoming.item.place, 'Puri');
});
test('defaults: a journey starts from the stay you leave and goes to the stay you reach', () => {
  const s = createStore();
  const t = s.create('trip', { name: 'T' });
  s.create('stay', { tripId: t, place: 'Puri', startDate: '2026-12-25', endDate: '2026-12-28' });
  s.create('stay', { tripId: t, place: 'Konark', startDate: '2026-12-28', endDate: '2026-12-30' });
  const d = defaultsFor(s, t, 'leg', '2026-12-28');
  assert.deepEqual([d.from, d.to], ['Puri', 'Konark']);
  const st = defaultsFor(s, t, 'stay');
  assert.deepEqual([st.startDate, st.endDate], ['2026-12-30', '2026-12-31']);
  assert.deepEqual(tripRange(s.get(t), [], []), null);
});

test('arrival date guess: from both times, else overnight for evening trains and buses', async () => {
  const { predictArriveDate: p } = await import('../public/js/transport.js');
  const d = '2026-12-26';
  assert.equal(p({ mode: 'train', departDate: d, departTime: '06:15' }), d);
  assert.equal(p({ mode: 'train', departDate: d, departTime: '19:30' }), '2026-12-27');
  assert.equal(p({ mode: 'bus', departDate: d, departTime: '21:00', arriveTime: '23:30' }), d, 'times say same day');
  assert.equal(
    p({ mode: 'flight', departDate: d, departTime: '19:30' }),
    d,
    'flights: same day unless times say otherwise',
  );
  assert.equal(p({ mode: 'flight', departDate: d, departTime: '23:10', arriveTime: '01:05' }), '2026-12-27');
  assert.equal(p({ mode: 'car', departDate: d }), d);
  assert.equal(p({ mode: 'car', departDate: '' }), '');
});

test('activities share the day timeline with journeys; untimed ones sit at midday in listed order', async () => {
  const s = createStore();
  const t = s.create('trip', { name: 'T' });
  s.create('leg', { tripId: t, mode: 'car', from: 'A', to: 'B', departDate: '2026-12-27', departTime: '09:30' });
  s.create('act', { tripId: t, title: 'Second', date: '2026-12-27', seq: 2 });
  s.create('act', { tripId: t, title: 'First', date: '2026-12-27', seq: 1 });
  s.create('leg', { tripId: t, mode: 'car', from: 'B', to: 'Airport', departDate: '2026-12-27', arriveTime: '16:00' });
  const day = tripDays(s, t)[0];
  assert.deepEqual(
    day.timeline.map((x) => (x.kind === 'act' ? x.act.title : x.leg.to)),
    ['B', 'First', 'Second', 'Airport'],
  );
  assert.equal(day.empty, false);
  const { buildICS } = await import('../public/js/ics.js');
  assert.match(buildICS({ name: 'T', acts: [s.list('act')[0]] }), /SUMMARY:📍 Second/);
});

test('a day arranged by hand keeps its order; mixed days follow the clock', () => {
  const s = createStore();
  const t = s.create('trip', { name: 'T' });
  s.create('act', { tripId: t, title: 'Late', date: '2026-12-27', time: '18:00', seq: 1 });
  s.create('act', { tripId: t, title: 'Early', date: '2026-12-27', time: '08:00', seq: 2 });
  const names = () => tripDays(s, t)[0].timeline.map((x) => x.act.title);
  assert.deepEqual(names(), ['Late', 'Early']);
  s.create('act', { tripId: t, title: 'Added later', date: '2026-12-27', time: '10:00' });
  assert.deepEqual(names(), ['Early', 'Added later', 'Late']);
});

test('trip list: upcoming first (soonest, undated after), past trips in their own section, most recent first', async () => {
  const { tripLists } = await import('../public/js/selectors.js');
  const s = createStore();
  const mk = (name, a, b) => {
    const t = s.create('trip', { name, startDate: '', endDate: '' });
    if (a) s.create('stay', { tripId: t, place: name, startDate: a, endDate: b });
    return t;
  };
  mk('Later', '2027-03-01', '2027-03-05');
  mk('Soon', '2026-12-20', '2026-12-25');
  mk('Now', '2026-12-04', '2026-12-08');
  mk('Old', '2026-01-10', '2026-01-12');
  mk('Older', '2025-06-01', '2025-06-03');
  mk('No dates');
  const names = (secs) => secs.map((x) => [x.title, x.trips.map((t) => t.name)]);
  assert.deepEqual(names(tripLists(s, '2026-12-06')), [
    ['Upcoming', ['Now', 'Soon', 'Later', 'No dates']],
    ['Past trips', ['Old', 'Older']],
  ]);
  assert.deepEqual(names(tripLists(s, '2026-12-06', 'date'))[0][1], [
    'Older',
    'Old',
    'Now',
    'Soon',
    'Later',
    'No dates',
  ]);
  assert.deepEqual(names(tripLists(s, '2026-12-06', 'name'))[0][1], [
    'Later',
    'No dates',
    'Now',
    'Old',
    'Older',
    'Soon',
  ]);
  assert.deepEqual(
    names(tripLists(s, '2025-01-01')).map((x) => x[0]),
    ['Upcoming'],
    'no past section when nothing is past',
  );
});
