// Builds public/places/places.json, the offline place list, from open datasets.
//   node scripts/build-places.mjs <folder with the downloaded files>
// Needs in the folder: cities5000.txt, admin1CodesASCII.txt, countryInfo.txt (GeoNames, CC BY 4.0),
// airports.dat (OpenFlights, ODbL), stations.json (DataMeet Indian railways, ODbL).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = process.argv[2];
if (!dir) {
  console.error('usage: node scripts/build-places.mjs <data folder>');
  process.exit(1);
}
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
const MIN_POP = 15000,
  MIN_POP_LOCAL = 5000,
  LOCAL = new Set(['IN', 'NP', 'LK', 'BT', 'BD']); // smaller towns for the region this app is used in most
const latin = (s) => /^[\x20-\x7e]+$/.test(s);
const q = (n) => Math.round(n * 100); // 0.01 degree, about 1 km

const countries = [];
const ccIdx = new Map();
const ccByName = new Map();
for (const l of read('countryInfo.txt').split('\n')) {
  if (!l || l[0] === '#') continue;
  const c = l.split('\t');
  ccByName.set(c[4].toLowerCase(), c[0]);
}
const ccName = new Map([...ccByName].map(([n, c]) => [c, n]));
const cc = (code, name) => {
  if (!ccIdx.has(code)) {
    ccIdx.set(code, countries.length);
    countries.push([code, name]);
  }
  return ccIdx.get(code);
};
const pretty = (code) => (ccName.get(code) || code).replace(/\b\w/g, (m) => m.toUpperCase());

const a1names = new Map();
for (const l of read('admin1CodesASCII.txt').split('\n')) {
  const c = l.split('\t');
  if (c[0]) a1names.set(c[0], c[2] || c[1]);
}
const a1 = [];
const a1Idx = new Map();
const a1i = (s) => {
  if (!s) return -1;
  if (!a1Idx.has(s)) {
    a1Idx.set(s, a1.length);
    a1.push(s);
  }
  return a1Idx.get(s);
};
const tz = [];
const tzIdx = new Map();
const tzi = (s) => {
  if (!s) return -1;
  if (!tzIdx.has(s)) {
    tzIdx.set(s, tz.length);
    tz.push(s);
  }
  return tzIdx.get(s);
};

const rows = [];
for (const l of read('cities5000.txt').split('\n')) {
  if (!l) continue;
  const c = l.split('\t');
  const pop = +c[14],
    code = c[8];
  if (pop < (LOCAL.has(code) ? MIN_POP_LOCAL : MIN_POP)) continue;
  const name = c[2] && latin(c[2]) ? c[2] : c[1]; // plain spelling for display; the original and other spellings stay searchable
  const alts = [
    ...new Set([c[1], ...c[3].split(',')].filter((x) => x && latin(x) && x !== name && x.length <= 28)),
  ].slice(0, pop >= 100000 ? 10 : 6);
  rows.push([
    name,
    q(+c[4]),
    q(+c[5]),
    cc(code, pretty(code)),
    a1i(a1names.get(`${code}.${c[10]}`)),
    tzi(c[17]),
    Math.round(pop / 1000),
    alts.join(';'),
  ]);
}

// states and regions ("Goa", "Rajasthan"), placed at the middle of their cities, unless a city has the same name
const names = new Set(rows.map((r) => `${r[3]}|${r[0].toLowerCase()}`));
const agg = new Map();
for (const r of rows) {
  if (r[4] < 0) continue;
  const k = `${r[3]}|${r[4]}`;
  const g = agg.get(k) || { w: 0, la: 0, lo: 0, pop: 0, cc: r[3], a: r[4] };
  const w = r[6] + 1;
  g.w += w;
  g.la += r[1] * w;
  g.lo += r[2] * w;
  g.pop += r[6];
  agg.set(k, g);
}
const reg = [];
for (const g of agg.values()) {
  const nm = a1[g.a];
  if (!names.has(`${g.cc}|${nm.toLowerCase()}`))
    reg.push([nm, g.cc, Math.round(g.la / g.w), Math.round(g.lo / g.w), Math.min(Math.round(g.pop / 4), 20000)]);
}

const air = [];
for (const l of read('airports.dat').split('\n')) {
  const m = []; // CSV with quoted fields
  for (let i = 0; i <= l.length;) {
    if (l[i] === '"') {
      let j = i + 1,
        v = '';
      for (; j < l.length; j++) {
        if (l[j] === '"') {
          if (l[j + 1] === '"') {
            v += '"';
            j++;
          } else break;
        } else v += l[j];
      }
      m.push(v);
      i = j + 2;
    } else {
      let j = l.indexOf(',', i);
      if (j < 0) j = l.length;
      m.push(l.slice(i, j));
      i = j + 1;
    }
  }
  if (m.length < 13 || !/^[A-Z]{3}$/.test(m[4]) || m[12] !== 'airport') continue;
  const code = ccByName.get(m[3].toLowerCase()) || m[3].slice(0, 2).toUpperCase();
  air.push([
    m[4],
    m[1],
    m[2],
    cc(code, ccName.has(code) ? pretty(code) : m[3]),
    q(+m[6]),
    q(+m[7]),
    tzi(m[11] === '\\N' ? '' : m[11]),
  ]);
}

const stn = [];
for (const f of JSON.parse(read('stations.json')).features) {
  const p = f.properties,
    g = f.geometry;
  if (!g || !p.name || /^[A-Z]{2}-/.test(p.code) || !/^[A-Z]{1,5}$/.test(p.code)) continue;
  stn.push([p.code, p.name, p.state || '', q(g.coordinates[1]), q(g.coordinates[0])]);
}

const out = { v: 1, cc: countries, a1, tz, rows, reg, air, stn };
const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'places', 'places.json');
fs.writeFileSync(file, JSON.stringify(out));
console.log(
  `${rows.length} places, ${reg.length} regions, ${air.length} airports, ${stn.length} stations, ${(fs.statSync(file).size / 1e6).toFixed(2)} MB`,
);
