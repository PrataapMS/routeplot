import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  usePlaces,
  suggest,
  searchOnline,
  lookup,
  contextOf,
  encodeGeo,
  decodeGeo,
  tzFor,
} from '../public/js/places.js';

usePlaces(JSON.parse(fs.readFileSync(new URL('../public/places/places.json', import.meta.url))));
const top = (q, o) => suggest(q, o)[0];

test('cities across India and the world are recognised, with region and country', () => {
  assert.equal(top('Puri').label, 'Puri, Odisha, India');
  assert.equal(top('Jaipur').label, 'Jaipur, Rajasthan, India');
  assert.equal(top('Tokyo').country, 'Japan');
  assert.equal(top('Paris').label, 'Paris, Ile-de-France, France');
  assert.equal(top('Rishikesh').region, 'Uttarakhand');
});
test('spelling variants, old names and typos resolve to the same place', () => {
  assert.equal(top('Bhubaneshwar').label, top('Bhubaneswar').label);
  assert.equal(top('Bangalore').name, 'Bengaluru');
  assert.equal(top('Cochin').name, 'Kochi');
  assert.equal(top('Benares').name, 'Varanasi');
  assert.equal(top('Jodhapur').label, 'Jodhpur, Rajasthan, India');
});
test('states and regions work too', () => assert.equal(top('Goa').kind, 'region'));
test('airport codes, airport names and stations', () => {
  const a = top('BBI');
  assert.equal(a.kind, 'airport');
  assert.match(a.label, /Bhubaneswar/);
  assert.equal(top('Udaipur airport').kind, 'airport');
  assert.equal(top('Bhubaneshwar airport').kind, 'airport');
  const s = top('Puri station');
  assert.equal(s.kind, 'station');
  assert.equal(s.code, 'PURI');
});
test('the rest of the trip settles ambiguous names', () => {
  assert.equal(top('Udaipur').region, 'Rajasthan');
  const tripura = contextOf([{ lat: 23.8, lon: 91.3, cc: 'IN' }]); // near Agartala
  assert.equal(top('Udaipur', { ctx: tripura }).region, 'Tripura');
  const us = contextOf([{ lat: 39.8, lon: -89.6, cc: 'US' }]);
  assert.equal(top('Springfield', { ctx: us }).cc, 'US');
});
test('time zones come from the nearest town', () => {
  assert.equal(tzFor(51.5, -0.1), 'Europe/London');
  assert.equal(tzFor(19.8, 85.8), 'Asia/Kolkata');
});
test('a tag survives being stored as text', () => {
  const p = top('Puri'),
    g = decodeGeo(encodeGeo(p));
  assert.equal(g.label, p.label);
  assert.equal(g.tz, 'Asia/Kolkata');
  assert.ok(Math.abs(g.lat - p.lat) < 1e-9);
  assert.equal(decodeGeo('junk'), null);
  assert.equal(decodeGeo(''), null);
});
test('online lookup is only used when the offline list has nothing, and its answer is read safely', async () => {
  let calls = 0,
    url = '';
  const fetchImpl = async (u) => {
    calls++;
    url = u;
    return {
      ok: true,
      json: async () => ({
        features: [
          {
            geometry: { coordinates: [86.09, 19.89] },
            properties: {
              name: 'Konark Sun Temple',
              city: 'Konark',
              state: 'Odisha',
              country: 'India',
              countrycode: 'in',
              osm_value: 'temple',
            },
          },
          { geometry: { coordinates: ['x', 'y'] }, properties: { name: 'Bad' } },
          { properties: {} },
        ],
      }),
    };
  };
  assert.equal((await lookup('Puri', { online: true, fetchImpl })).length > 0, true);
  assert.equal(calls, 0, 'known place: no network');
  const r = await lookup('Konark Sun Temple', { online: true, fetchImpl });
  assert.equal(calls, 1);
  assert.match(url, /^https:\/\/photon\.komoot\.io\/api\/\?q=Konark/);
  assert.deepEqual(
    r.map((p) => [p.name, p.cc, p.tz, p.online]),
    [['Konark Sun Temple', 'IN', 'Asia/Kolkata', true]],
  );
  await lookup('Konark Sun Temple', { online: true, fetchImpl });
  assert.equal(calls, 1, 'second time comes from the cache');
  assert.deepEqual(
    await lookup('Zzzzzzzz Nowhere', { online: false, fetchImpl }),
    [],
    'offline setting: nothing is sent',
  );
  assert.equal(calls, 1);
  assert.deepEqual(
    await searchOnline('Konark failing', {
      fetchImpl: async () => {
        throw new Error('down');
      },
    }),
    [],
  );
});

import { mapLink, dirLink, legEstimate, regionOf } from '../public/js/places.js';
import { buildICS } from '../public/js/ics.js';
test('Google Maps links, rough travel estimates, region lines and calendar location', () => {
  const jaipur = decodeGeo(encodeGeo(top('Jaipur'))),
    jodhpur = decodeGeo(encodeGeo(top('Jodhpur')));
  assert.equal(mapLink(jaipur), 'https://www.google.com/maps/search/?api=1&query=Jaipur%2C%20Rajasthan%2C%20India');
  assert.equal(
    new URL(mapLink(jaipur, 'Hotel Sea View')).searchParams.get('query'),
    'Hotel Sea View, Jaipur, Rajasthan, India',
  );
  assert.equal(new URL(mapLink(jaipur, 'Jaipur')).searchParams.get('query'), 'Jaipur, Rajasthan, India');
  const d = new URL(dirLink({ from: jaipur, to: jodhpur, via: ['Ajmer', jaipur], mode: 'car' }));
  assert.equal(d.origin + d.pathname, 'https://www.google.com/maps/dir/');
  assert.equal(d.searchParams.get('travelmode'), 'driving');
  assert.equal(d.searchParams.get('destination'), 'Jodhpur, Rajasthan, India');
  assert.equal(d.searchParams.get('origin'), 'Jaipur, Rajasthan, India');
  assert.match(d.searchParams.get('waypoints'), /^Ajmer\|/);
  assert.equal(new URL(dirLink({ from: 'Puri', to: 'Konark', mode: 'flight' })).searchParams.has('travelmode'), false);
  const car = legEstimate('car', jaipur, jodhpur);
  assert.ok(car.km > 300 && car.km < 450 && car.hours > 5 && car.hours < 8, JSON.stringify(car));
  assert.match(car.text, /km · about .* h by car/);
  assert.equal(legEstimate('trek', jaipur, jodhpur), null);
  assert.equal(legEstimate('car', jaipur, jaipur), null);
  assert.equal(legEstimate('car', jaipur, decodeGeo(encodeGeo(top('Tokyo')))).flightFaster, true);
  assert.equal(regionOf(encodeGeo(top('Puri')), 'Puri'), 'Odisha, India');
  assert.equal(regionOf('', 'Puri'), '');
  const ics = buildICS({
    name: 'T',
    stays: [{ id: 's1', place: 'Puri', startDate: '2026-12-27', endDate: '2026-12-28', geo: encodeGeo(top('Puri')) }],
  });
  assert.match(ics, /LOCATION:Puri\\, Odisha\\, India/);
  assert.match(ics, /GEO:19\.8\d*;85\.\d+/);
});

test('a village missing from the offline list is never guessed into another state; online, the nearest match wins', async () => {
  const offline = suggest('Raithal');
  assert.ok(
    !offline.some((p) => p.sure),
    'no offline result counts as sure: ' + offline.map((p) => p.label).join('; '),
  );
  assert.ok(
    !offline.some((p) => /Rath|Raxaul/.test(p.name)),
    'typo matching compares real letters, not vowel-free skeletons',
  );
  assert.equal(top('Jodhapur').sure, false, 'a typo match is offered, not applied');
  assert.equal(top('Puri').sure, true);
  const dehradun = contextOf([top('Dehradun')]);
  const raithals = [
    [75.5247, 27.1155, 'Rajasthan'],
    [78.6038, 30.8167, 'Uttarakhand'],
    [76.3903, 25.2825, 'Rajasthan'],
  ];
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({
      features: raithals.map(([lon, lat, state]) => ({
        geometry: { coordinates: [lon, lat] },
        properties: { name: 'Raithal', state, country: 'India', countrycode: 'in', osm_value: 'village' },
      })),
    }),
  });
  const r = await lookup('Raithal', { online: true, ctx: dehradun, fetchImpl });
  assert.equal(r[0].region, 'Uttarakhand');
  assert.equal(r[0].sure, true);
  const blind = await searchOnline('Raithal', {
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        features: [
          {
            geometry: { coordinates: [75.6, 26.7] },
            properties: { name: 'Raithal', state: 'Rajasthan', country: 'India' },
          },
          {
            geometry: { coordinates: [78.6, 30.8] },
            properties: { name: 'Raithal', state: 'Uttarakhand', country: 'India' },
          },
        ],
      }),
    }),
  });
  assert.ok(!blind.some((p) => p.sure), 'several villages with that name and no trip context: ask, do not pick');
});
test('a small namesake far from the trip is not taken for sure; big cities still are', () => {
  const kerala = contextOf([{ lat: 9.9, lon: 76.3, cc: 'IN' }]);
  assert.equal(top('Konark', { ctx: kerala }).sure, false, 'Konark (17,000 people) seen from Kerala: check online');
  assert.equal(top('Konark', { ctx: contextOf([top('Puri')]) }).sure, true, 'but near Puri it is the one');
  assert.equal(top('Delhi', { ctx: kerala }).sure, true);
  assert.equal(top('Puri', { ctx: contextOf([top('Konark')]) }).sure, true);
});
