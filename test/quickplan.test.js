import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, connectStays } from '../public/js/quickplan.js';

const REF = '2026-12-05';
test('stays with ranges, nights and year rollover', () => {
  const r = parse(
    'Odisha trip\n- Puri: 25-28 Dec\n- Konark 28 Dec - 30 Dec\n- Kolkata 30 Dec to 3 Jan\n- Goa, 3 nights from 3 Jan',
    REF,
  );
  assert.equal(r.name, 'Odisha trip');
  const s = r.items.filter((i) => i.kind === 'stay');
  assert.deepEqual(
    s.map((x) => [x.place, x.startDate, x.endDate]),
    [
      ['Puri', '2026-12-25', '2026-12-28'],
      ['Konark', '2026-12-28', '2026-12-30'],
      ['Kolkata', '2026-12-30', '2027-01-03'],
      ['Goa', '2027-01-03', '2027-01-06'],
    ],
  );
  assert.equal(r.warnings.filter((w) => w.level === 'warn').length, 0);
});
test('flight line with times', () => {
  const [l] = parse('- Flight 6E 512 BLR to BBI 25 Dec 6:30am - 8:45am', REF).items;
  assert.equal(l.kind, 'leg');
  assert.equal(l.mode, 'flight');
  assert.equal(l.from, 'BLR');
  assert.equal(l.to, 'BBI');
  assert.equal(l.number, '6E 512');
  assert.equal(l.departDate, '2026-12-25');
  assert.equal(l.departTime, '06:30');
  assert.equal(l.arriveTime, '08:45');
});
test('train with number and arrow, 9pm', () => {
  const [l] = parse('Train 12864: Bangalore -> Bhubaneswar, 24 Dec 9pm', REF).items;
  assert.equal(l.mode, 'train');
  assert.equal(l.number, '12864');
  assert.equal(l.from, 'Bangalore');
  assert.equal(l.to, 'Bhubaneswar');
  assert.equal(l.departDate, '2026-12-24');
  assert.equal(l.departTime, '21:00');
});
test('"by bus" and drive forms', () => {
  const [a, b] = parse('Konark to Puri by bus 28 Dec\nDrive Puri to Chilika 27 Dec 10:15', REF).items;
  assert.equal(a.mode, 'bus');
  assert.equal(a.from, 'Konark');
  assert.equal(a.to, 'Puri');
  assert.equal(a.departDate, '2026-12-28');
  assert.equal(b.mode, 'car');
  assert.equal(b.departTime, '10:15');
});
test('numeric dates are day first, ISO works, month-first works', () => {
  const r = parse('Hampi 25/12 - 27/12\nGokarna 2027-01-02\nMysuru Jan 10-12', REF).items;
  assert.deepEqual([r[0].startDate, r[0].endDate], ['2026-12-25', '2026-12-27']);
  assert.equal(r[1].startDate, '2027-01-02');
  assert.deepEqual([r[2].startDate, r[2].endDate], ['2027-01-10', '2027-01-12']);
});
test('problems and warnings are reported, not hidden', () => {
  const r = parse('Trip: Test\nSomewhere nice\nPuri 25-28 Dec\nKonark 27 Dec - 29 Dec', REF);
  assert.ok(r.items[0].problems.length, 'undated stay flagged');
  assert.ok(r.warnings.some((w) => /Overlaps/.test(w.text)));
  assert.ok(parse('Puri 30 Dec - 25 Dec', REF).warnings.some((w) => /swapped/.test(w.text)));
});
test('connectStays adds legs on change days only', () => {
  const r = parse('Puri 25-28 Dec\nKonark 28 Dec - 30 Dec\nGoa 5 Jan - 7 Jan', REF);
  const legs = connectStays(r.items, 'bus');
  assert.equal(legs.length, 1);
  assert.deepEqual(
    [legs[0].mode, legs[0].from, legs[0].to, legs[0].departDate],
    ['bus', 'Puri', 'Konark', '2026-12-28'],
  );
});
test('empty and junk input do not throw', () => {
  assert.deepEqual(parse('', REF).items, []);
  assert.doesNotThrow(() => parse('!!!\n---\n12345\n31/02', REF));
});

const TOUR = `Day 1  –  27-Dec-2026
Pickup from Bhubaneshwar airport at 9.30am, Sakshi Gopal, Travel to Puri, Sri Jagannath Temple Tour
Day 2  –  28-Dec-2026
Local Temples of Puri, Mahodadhi Samudra Snan, Shopping
Day 3  –  29-Dec-2026
Konark, Bhubaneshwar Local Temples, Drop to airport at 4pm`;
const TREK = `Day 1
Drive from Rishikesh to Lohajung
Drive distance: 270 km | Drive duration: 10-11 hr | Pick up point: Live Free Hostel, Rishikesh | Pick up Time: 5.30 am | Location of Basecamp: Lohajung

It is a 10-11 hour drive from Rishikesh. Transport will be arranged from Live Free Hostel, Rishikesh at 5.30 am.

Day 2
Trek from Lohajung to Gujreni
Trek distance: 4.5 km | Trek Duration: 5 hours

Day 3
Trek from Gujreni to Brahmatal via Brahmatal Top
Trek distance: 6 km

Day 4
Trek from Brahmatal to Lohajung

Day 5
Drive from Lohajung to Rishikesh
Drive distance: 270 km | Drop off Time: 7 pm

You will reach Rishikesh by 6-7 pm.`;
const brief = (items) =>
  items.map((i) =>
    i.kind === 'leg'
      ? `${i.mode} ${i.from} > ${i.to} ${i.departDate} ${i.departTime}-${i.arriveTime}`
      : `stay ${i.place} ${i.startDate} ${i.endDate}`,
  );

const acts = (r) => r.items.filter((i) => i.kind === 'act').map((a) => `${a.date} ${a.title}`);
test('day-by-day tour itinerary: journeys, a stay, and every place or activity as its own dated item', () => {
  const r = parse(TOUR, REF);
  assert.equal(r.needsDay1, false);
  assert.deepEqual(brief(r.items.filter((i) => i.kind !== 'act')), [
    'car Bhubaneshwar airport > Puri 2026-12-27 09:30-',
    'stay Puri 2026-12-27 2026-12-29',
    'car Puri > Bhubaneshwar airport 2026-12-29 -16:00',
  ]);
  assert.deepEqual(acts(r), [
    '2026-12-27 Sakshi Gopal',
    '2026-12-27 Sri Jagannath Temple Tour',
    '2026-12-28 Local Temples of Puri',
    '2026-12-28 Mahodadhi Samudra Snan',
    '2026-12-28 Shopping',
    '2026-12-29 Konark',
    '2026-12-29 Bhubaneshwar Local Temples',
  ]);
  assert.equal(r.items.find((i) => i.title === 'Konark').place, 'Konark');
  assert.ok(r.items.every((i) => !i.problems.length));
});
test('trek itinerary without dates: asks for Day 1, then counts days from it', () => {
  const r = parse(TREK, REF);
  assert.equal(r.needsDay1, true);
  assert.ok(r.items.length && r.items.every((i) => i.problems.length));
  const d = parse(TREK, REF, { day1: '2027-01-10' });
  assert.deepEqual(brief(d.items), [
    'car Rishikesh > Lohajung 2027-01-10 05:30-',
    'stay Lohajung 2027-01-10 2027-01-11',
    'trek Lohajung > Gujreni 2027-01-11 -',
    'stay Gujreni 2027-01-11 2027-01-12',
    'trek Gujreni > Brahmatal 2027-01-12 -',
    'stay Brahmatal 2027-01-12 2027-01-13',
    'trek Brahmatal > Lohajung 2027-01-13 -',
    'stay Lohajung 2027-01-13 2027-01-14',
    'car Lohajung > Rishikesh 2027-01-14 -19:00',
  ]);
  assert.match(d.items[0].memo, /Drive distance: 270 km/);
  assert.match(d.items[0].memo, /Pick up point: Live Free Hostel, Rishikesh/);
  assert.match(d.items[4].memo, /^Via Brahmatal Top/);
  assert.ok(d.items.every((i) => !i.problems.length));
});
test('Activity: lines are read, with time and place', () => {
  const [a] = parse('Activity: Temple tour at Puri, 28 Dec 10am - 12pm', REF).items;
  assert.deepEqual(
    [a.kind, a.title, a.place, a.date, a.time, a.endTime],
    ['act', 'Temple tour', 'Puri', '2026-12-28', '10:00', '12:00'],
  );
});
test('more date and time formats; "6.10am" is a time, not 6 October', () => {
  const r = parse('Goa 27-Dec-2026 to 30-Dec-2026\nFlight AI 101 DEL to BOM 3-Jan-27 6.10am', REF).items;
  assert.deepEqual([r[0].startDate, r[0].endDate], ['2026-12-27', '2026-12-30']);
  assert.equal(r[1].departDate, '2027-01-03');
  assert.equal(r[1].departTime, '06:10');
  assert.equal(r[1].arriveDate, '2027-01-03');
});
test('overnight legs from a list get the next day as arrival', () => {
  const [a, b] = parse(
    'Train 12864: Bangalore -> Bhubaneswar, 24 Dec 9pm - 6am\nTrek Lohajung to Gujreni 2 Jan',
    REF,
  ).items;
  assert.equal(a.arriveDate, '2026-12-25');
  assert.equal(b.mode, 'trek');
});

test('itinerary order: a returning journey closes the day, sights at a destination follow the journey', () => {
  const day = (txt) =>
    parse(`Day 1 – 27-Dec-2026\n${txt}\nDay 2 – 28-Dec-2026\nShopping`, REF)
      .items.filter((i) => i.date === '2026-12-27' || i.departDate === '2026-12-27')
      .map((i) => (i.kind === 'act' ? i.title : `> ${i.to}`));
  assert.deepEqual(day('Drop to Bhubaneshwar airport at 4pm, Konark, Bhubaneshwar Local Temples'), [
    'Konark',
    'Bhubaneshwar Local Temples',
    '> Bhubaneshwar airport',
  ]);
  assert.deepEqual(day('Local Temples of Bhubaneswar, Travel from Puri to Bhubaneswar, Lunch'), [
    '> Bhubaneswar',
    'Local Temples of Bhubaneswar',
    'Lunch',
  ]);
  const seqs = parse('Day 1 – 27-Dec-2026\nKonark, Drop to airport at 4pm\nDay 2 – 28-Dec-2026\nShopping', REF)
    .items.filter((i) => i.kind !== 'stay')
    .map((i) => i.seq);
  assert.deepEqual(seqs, [1, 2, 3]);
});
