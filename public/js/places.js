// Place recognition. Works offline from a list of about 37,000 cities and towns, 6,000 airports and 8,500 Indian
// railway stations (places/places.json). Optionally asks an online search (Photon, OpenStreetMap data) for
// anything it does not know, such as temples, forts and small villages. Nothing here needs an account or key.
//   suggest(text)  instant, offline, sorted best first
//   lookup(text)   offline first, then online if allowed and nothing was found for sure
// Each result has `sure`: true for an exact name, a known spelling variant or a code. Prefix and typo matches are
// only suggestions; use bestOf(list) to pick a place without asking, so a guess is never applied silently.
// A recognised place is { kind, name, label, region, country, cc, lat, lon, tz, code?, online? }.

const FILE = 'places/places.json';
const PHOTON = 'https://photon.komoot.io/api/';
const CACHE_KEY = 'routeplot.geocache.v1';

let db = null,
  loading = null;

/* ---------- text matching ---------- */
const plain = (s) =>
  String(s || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
export const norm = (s) => plain(s).replace(/[^a-z0-9]+/g, '');
// Spellings of Indian (and other) names vary: Bhubaneshwar/Bhubaneswar, Benares/Varanasi aside, Jodhpur/Jodhapur.
export const skel = (s) =>
  norm(s)
    .replace(/sh/g, 's')
    .replace(/ph/g, 'f')
    .replace(/w/g, 'v')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/kh/g, 'k')
    .replace(/([a-z])\1+/g, '$1')
    .replace(/[aeiouy]+/g, (m) => m[0]);
const titleCase = (s) =>
  String(s)
    .toLowerCase()
    .replace(/(^|[\s(\-/])([a-z])/g, (m, a, b) => a + b.toUpperCase());

function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
export const km = (a, b, c, d) => {
  const r = Math.PI / 180,
    x = (c - a) * r,
    y = (d - b) * r;
  const t = Math.sin(x / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(y / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(t));
};

/* ---------- the offline list ---------- */
export function usePlaces(data) {
  const cc = data.cc,
    tz = data.tz,
    a1 = data.a1;
  const rows = data.rows.map((r, i) => ({
    i,
    name: r[0],
    lat: r[1] / 100,
    lon: r[2] / 100,
    cc: r[3],
    reg: r[4] < 0 ? '' : a1[r[4]],
    tz: r[5] < 0 ? '' : tz[r[5]],
    pop: r[6],
    alts: r[7] ? r[7].split(';') : [],
  }));
  for (const g of data.reg || [])
    rows.push({
      i: rows.length,
      kind: 'region',
      name: g[0],
      lat: g[2] / 100,
      lon: g[3] / 100,
      cc: g[1],
      reg: '',
      tz: '',
      pop: g[4],
      alts: [],
    });
  const exact = new Map(),
    skels = new Map(),
    byLetter = new Map(),
    grid = new Map();
  const add = (m, k, i) => {
    if (!k) return;
    const l = m.get(k);
    if (l) {
      if (l[l.length - 1] !== i) l.push(i);
    } else m.set(k, [i]);
  };
  const keyList = [];
  for (const r of rows) {
    for (const nm of [r.name, ...r.alts]) {
      const n = norm(nm),
        s = skel(nm);
      add(exact, n, r.i);
      add(skels, s, r.i);
      keyList.push([n, r.i]);
      if (n) {
        const l = byLetter.get(n[0]);
        if (l) l.push([n, r.i]);
        else byLetter.set(n[0], [[n, r.i]]);
      }
    }
    const g = `${Math.floor(r.lat)},${Math.floor(r.lon)}`;
    (grid.get(g) || grid.set(g, []).get(g)).push(r.i);
  }
  keyList.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const air = data.air.map((a, i) => ({
    i,
    code: a[0],
    name: a[1],
    city: a[2],
    cc: a[3],
    lat: a[4] / 100,
    lon: a[5] / 100,
    tz: a[6] < 0 ? '' : tz[a[6]],
    nCity: norm(a[2]),
    sCity: skel(a[2]),
    nName: norm(a[1]),
  }));
  const airByCode = new Map(air.map((a) => [a.code, a]));
  const stn = data.stn.map((s, i) => ({
    i,
    code: s[0],
    name: titleCase(s[1]),
    state: s[2],
    lat: s[3] / 100,
    lon: s[4] / 100,
    n: norm(s[1]),
    s: skel(s[1]),
  }));
  db = { cc, rows, exact, skels, byLetter, keyList, grid, air, airByCode, stn };
  return db;
}

export async function loadPlaces(fetchImpl) {
  if (db) return db;
  loading ||= (fetchImpl || globalThis.fetch)(FILE)
    .then((r) => {
      if (!r.ok) throw new Error('places missing');
      return r.json();
    })
    .then(usePlaces)
    .catch(() => {
      loading = null;
      return null;
    });
  return loading;
}
export const placesReady = () => !!db;

function nearestRow(lat, lon, maxKm = 150) {
  if (!db) return null;
  let best = null,
    bd = Infinity;
  const fl = Math.floor(lat),
    fo = Math.floor(lon);
  for (let ring = 0; ring <= 3 && (best == null || ring <= 1); ring++) {
    for (let a = -ring; a <= ring; a++)
      for (let b = -ring; b <= ring; b++) {
        if (Math.max(Math.abs(a), Math.abs(b)) !== ring) continue;
        for (const i of db.grid.get(`${fl + a},${fo + b}`) || []) {
          const r = db.rows[i],
            d = km(lat, lon, r.lat, r.lon);
          if (d < bd) {
            bd = d;
            best = r;
          }
        }
      }
  }
  return best && bd <= maxKm ? best : null;
}
export const tzFor = (lat, lon) => nearestRow(lat, lon, 400)?.tz || '';

/* ---------- building results ---------- */
const countryOf = (i) => db.cc[i]?.[1] || '';
const join = (...p) =>
  p
    .filter(Boolean)
    .filter((x, i, a) => a.indexOf(x) === i)
    .join(', ');
function cityPlace(r) {
  return {
    kind: r.kind || 'city',
    name: r.name,
    region: r.reg,
    country: countryOf(r.cc),
    cc: db.cc[r.cc]?.[0] || '',
    label: join(r.name, r.reg, countryOf(r.cc)),
    lat: r.lat,
    lon: r.lon,
    tz: r.tz,
    pop: r.pop,
  };
}
function airportPlace(a) {
  const near = nearestRow(a.lat, a.lon, 80);
  const country = countryOf(a.cc);
  return {
    kind: 'airport',
    name: `${a.city} Airport (${a.code})`,
    code: a.code,
    region: near?.reg || '',
    country,
    cc: db.cc[a.cc]?.[0] || '',
    label: join(`${a.name} (${a.code})`, a.city !== a.name ? a.city : '', near?.reg, country),
    lat: a.lat,
    lon: a.lon,
    tz: a.tz || near?.tz || '',
  };
}
function stationPlace(s) {
  const near = nearestRow(s.lat, s.lon, 80);
  return {
    kind: 'station',
    name: `${s.name} Station (${s.code})`,
    code: s.code,
    region: s.state || near?.reg || '',
    country: 'India',
    cc: 'IN',
    label: join(`${s.name} Railway Station (${s.code})`, s.state || near?.reg, 'India'),
    lat: s.lat,
    lon: s.lon,
    tz: near?.tz || 'Asia/Kolkata',
  };
}

/* ---------- searching the offline list ---------- */
// ctx: { cc, lat, lon } from places already in the trip, so "Puri" near Konark beats another Puri.
export function contextOf(geos) {
  const g = geos.filter((x) => x && Number.isFinite(x.lat));
  if (!g.length) return null;
  const count = {};
  g.forEach((x) => {
    count[x.cc] = (count[x.cc] || 0) + 1;
  });
  return {
    cc: Object.entries(count).sort((a, b) => b[1] - a[1])[0][0],
    lat: g.reduce((s, x) => s + x.lat, 0) / g.length,
    lon: g.reduce((s, x) => s + x.lon, 0) / g.length,
  };
}
const bonus = (p, ctx) => {
  let s = Math.min(30, Math.log10((p.pop || 0) + 1) * 10) + (p.cc === 'IN' ? 4 : 0);
  if (ctx) {
    if (p.cc === ctx.cc) s += 15;
    const d = km(p.lat, p.lon, ctx.lat, ctx.lon);
    s += d < 300 ? 40 : d < 1000 ? 20 : d < 2500 ? 8 : 0;
  }
  return s;
};
const AIR_WORDS = /\b(?:international|intl|domestic)?\s*airport\b|\bairfield\b|\bhawai\s*adda\b/gi;
const STN_WORDS = /\b(?:railway\s+station|rly\s+stn|railway|station|junction|jn|jct|central|stn)\b/gi;

function searchCities(q, ctx) {
  const n = norm(q),
    s = skel(q);
  if (n.length < 2) return [];
  const found = new Map(); // row index -> tier
  const put = (i, t) => {
    if ((found.get(i) || 0) < t) found.set(i, t);
  };
  (db.exact.get(n) || []).forEach((i) => put(i, 4));
  (db.skels.get(s) || []).forEach((i) => put(i, 3));
  if (n.length >= 2) {
    // prefix on names, found by binary search in the sorted list
    let lo = 0,
      hi = db.keyList.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (db.keyList[m][0] < n) lo = m + 1;
      else hi = m;
    }
    for (let k = lo; k < db.keyList.length && db.keyList[k][0].startsWith(n) && k < lo + 4000; k++)
      put(db.keyList[k][1], 2);
  }
  if (!found.size && n.length >= 5) {
    // a typo: compared letter by letter (not on the vowel-free skeleton, which is far too loose)
    const max = n.length >= 9 ? 2 : 1;
    for (const [key, i] of db.byLetter.get(n[0]) || [])
      if (Math.abs(key.length - n.length) <= max && lev(n, key, max) <= max) put(i, 1);
  }
  const seen = new Set(),
    out = [];
  const ranked = [...found]
    .map(([i, t]) => {
      const r = db.rows[i],
        p = cityPlace(r);
      return { p, t, score: t * 100 + bonus(p, ctx) };
    })
    .sort((a, b) => b.score - a.score);
  for (const { p, t, score } of ranked) {
    const k = `${p.name}|${p.region}|${p.cc}`;
    if (seen.has(k)) continue;
    seen.add(k);
    // a small town (pop is in thousands) far from the rest of the trip is probably a namesake of a village nearby that the list does not have
    const far = ctx && (p.pop || 0) < 50 && km(p.lat, p.lon, ctx.lat, ctx.lon) > 800;
    out.push({ ...p, score, sure: t >= 3 && !far });
  }
  return out;
}
function searchAirports(q, ctx) {
  const raw = q.trim(),
    n = norm(raw.replace(AIR_WORDS, ' ')),
    s = skel(raw.replace(AIR_WORDS, ' '));
  const out = [];
  if (/^[A-Za-z]{3}$/.test(raw) && db.airByCode.has(raw.toUpperCase()))
    out.push({
      ...airportPlace(db.airByCode.get(raw.toUpperCase())),
      score: raw === raw.toUpperCase() ? 500 : 150,
      sure: raw === raw.toUpperCase(),
    });
  if (n.length >= 3)
    for (const a of db.air) {
      if (a.code === raw.toUpperCase()) continue;
      const t =
        a.nCity === n || a.nName === n ? 4 : a.sCity === s ? 3 : a.nCity.startsWith(n) || a.nName.startsWith(n) ? 2 : 0;
      if (t) {
        const p = airportPlace(a);
        out.push({ ...p, score: t * 100 + bonus(p, ctx) + (/international/i.test(a.name) ? 3 : 0), sure: t >= 3 });
      }
    }
  return out;
}
function searchStations(q, ctx) {
  const raw = q.trim(),
    n = norm(raw.replace(STN_WORDS, ' ')),
    s = skel(raw.replace(STN_WORDS, ' '));
  const out = [];
  if (/^[A-Z]{2,5}$/.test(raw))
    db.stn.filter((x) => x.code === raw).forEach((x) => out.push({ ...stationPlace(x), score: 450, sure: true }));
  if (n.length >= 3)
    for (const x of db.stn) {
      const t = x.n === n ? 4 : x.s === s ? 3 : x.n.startsWith(n) ? 2 : 0;
      if (t) {
        const p = stationPlace(x);
        out.push({ ...p, score: t * 100 + bonus(p, ctx) - 2, sure: t >= 3 });
      }
    }
  return out;
}

export function suggest(text, { ctx = null, limit = 6 } = {}) {
  if (!db) return [];
  const q = String(text || '').trim();
  if (q.length < 2) return [];
  const wantAir = /\bairport\b|\bairfield\b/i.test(q),
    wantStn = !wantAir && /\b(?:station|junction|railway|stn|jn)\b/i.test(q);
  let all;
  const first = (list) => list.map((p) => ({ ...p, score: p.score + 1000 })); // they asked for an airport or station, so that comes first
  if (wantAir) all = [...first(searchAirports(q, ctx)), ...searchCities(q.replace(AIR_WORDS, ' '), ctx).slice(0, 1)];
  else if (wantStn)
    all = [...first(searchStations(q, ctx)), ...searchCities(q.replace(STN_WORDS, ' '), ctx).slice(0, 1)];
  else {
    all = searchCities(q, ctx);
    if (/^[A-Za-z]{3}$/.test(q) || !all.length || all[0].score < 300) all.push(...searchAirports(q, ctx));
    if (!all.length || /^[A-Z]{2,5}$/.test(q)) all.push(...searchStations(q, ctx));
  }
  const seen = new Set(),
    out = [];
  for (const p of all.sort((a, b) => b.score - a.score)) {
    const k = p.kind + p.name + p.region;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(p);
    }
  }
  return out.slice(0, limit);
}

/* ---------- online lookup (optional) ---------- */
const mem = new Map();
function loadCache() {
  try {
    return JSON.parse(globalThis.localStorage?.getItem(CACHE_KEY) || '{}');
  } catch {
    return {};
  }
}
function saveCache(k, v) {
  try {
    const c = loadCache();
    c[k] = v;
    const keys = Object.keys(c);
    if (keys.length > 150) delete c[keys[0]];
    globalThis.localStorage?.setItem(CACHE_KEY, JSON.stringify(c));
  } catch {
    /* storage full or blocked */
  }
}
const kindOf = (p) =>
  ['city', 'town', 'village', 'hamlet', 'suburb', 'locality', 'county', 'state', 'district'].includes(p.osm_value) ||
  ['city', 'district', 'locality', 'county', 'state'].includes(p.type)
    ? 'city'
    : 'place';

export async function searchOnline(text, { ctx = null, fetchImpl, signal } = {}) {
  const q = String(text || '').trim();
  if (q.length < 3) return [];
  const key = `${plain(q)}|${ctx ? Math.round(ctx.lat) + ',' + Math.round(ctx.lon) : ''}`;
  if (mem.has(key)) return mem.get(key);
  const cached = loadCache()[key];
  if (cached) {
    mem.set(key, cached);
    return cached;
  }
  const url = new URL(PHOTON);
  url.searchParams.set('q', q);
  url.searchParams.set('limit', '5');
  url.searchParams.set('lang', 'en');
  if (ctx) {
    url.searchParams.set('lat', ctx.lat.toFixed(2));
    url.searchParams.set('lon', ctx.lon.toFixed(2));
  }
  try {
    const res = await (fetchImpl || globalThis.fetch)(url.toString(), { signal });
    if (!res.ok) return [];
    const json = await res.json();
    const seen = new Set();
    const out = (json.features || [])
      .map((f) => {
        const p = f.properties || {},
          [lon, lat] = f.geometry?.coordinates || [];
        if (!p.name || !Number.isFinite(lat)) return null;
        const near = db ? nearestRow(lat, lon, 400) : null;
        const region = p.state || near?.reg || '';
        const area = p.city || p.county || p.district || '';
        return {
          kind: kindOf(p),
          name: p.name,
          region,
          country: p.country || '',
          cc: (p.countrycode || '').toUpperCase(),
          label: join(p.name, area !== p.name ? area : '', region, p.country),
          lat: +lat.toFixed(4),
          lon: +lon.toFixed(4),
          tz: near?.tz || '',
          online: true,
        };
      })
      .filter((p) => p && !seen.has(p.label) && seen.add(p.label));
    // Photon's location bias is a hint; rank by distance to the rest of the trip ourselves. Several villages often
    // share a name, so a result only counts as sure if its name matches and it is the only one, or clearly the nearest.
    const dist = (p) => (ctx ? km(p.lat, p.lon, ctx.lat, ctx.lon) : 0);
    if (ctx) out.sort((a, b) => dist(a) - dist(b));
    const same = out.filter((p) => norm(p.name) === norm(q) || skel(p.name) === skel(q));
    for (const p of out)
      p.sure =
        same.includes(p) &&
        (same.length === 1 ||
          (!!ctx && p === same[0] && dist(p) < 300 && (same.length < 2 || dist(same[1]) > 2 * dist(p))));
    mem.set(key, out);
    saveCache(key, out);
    return out;
  } catch {
    return [];
  }
}

export const isSure = (p) => !!p?.sure;
// Does a saved tag belong to the name as typed? Tags saved from an earlier guess ("Raithal" -> "Rath, Uttar Pradesh") do not.
export function tagFits(name, geoText) {
  const g = decodeGeo(geoText);
  if (!g) return false;
  const n = norm(name),
    first = String(g.label).split(',')[0];
  return (
    !n ||
    norm(g.label).includes(n) ||
    skel(first) === skel(name) ||
    (norm(first).length >= 3 && n.includes(norm(first)))
  );
}
export const bestOf = (list) => (list || []).find(isSure) || null;
// Sure answers first, then online ones, then offline guesses. Never two entries for the same place.
export function mergeResults(offline, online) {
  const out = [],
    seen = new Set();
  for (const p of [...offline.filter(isSure), ...online, ...offline.filter((x) => !isSure(x))]) {
    const k = `${norm(p.name)}|${Math.round(p.lat * 10)},${Math.round(p.lon * 10)}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push(p);
    }
  }
  return out;
}

// Offline first. Online only when nothing sure was found offline and the person allows it.
export async function lookup(text, { ctx = null, online = false, fetchImpl, signal } = {}) {
  await loadPlaces(fetchImpl);
  const here = suggest(text, { ctx });
  if (bestOf(here) || !online || String(text || '').trim().length < 3) return here;
  return mergeResults(here, await searchOnline(text, { ctx, fetchImpl, signal }));
}

/* ---------- storing a tag on a trip item ---------- */
// "Puri, Odisha, India|19.8|85.83|IN|Asia/Kolkata"
export const encodeGeo = (p) =>
  p ? [String(p.label).replace(/\|/g, ' '), p.lat, p.lon, p.cc || '', p.tz || ''].join('|') : '';
export function decodeGeo(s) {
  if (!s || typeof s !== 'string') return null;
  const [label, lat, lon, cc, tz] = s.split('|');
  return Number.isFinite(+lat) && Number.isFinite(+lon) && label
    ? { label, lat: +lat, lon: +lon, cc: cc || '', tz: tz || '' }
    : null;
}

/* ---------- Google Maps links and rough travel estimates ---------- */
// Google Maps is given the place name (so the pin is labelled and found by name), not coordinates.
// A typed name like "Hotel Sea View" tagged with Puri becomes "Hotel Sea View, Puri, Odisha, India".
export function placeQuery(name, geo) {
  const n = String(name || '').trim();
  if (!geo) return n;
  if (!n || geo.label.toLowerCase().startsWith(n.toLowerCase())) return geo.label;
  return `${n}, ${geo.label}`;
}
const pt = (x) =>
  typeof x === 'string' ? x.trim() : x && x.label ? x.label : x && Number.isFinite(x.lat) ? `${x.lat},${x.lon}` : '';
export const mapLink = (g, name) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(name ? placeQuery(name, g) : pt(g))}`;
const TRAVELMODE = { car: 'driving', bus: 'transit', train: 'transit', trek: 'walking' };
// Directions in Google Maps. from, to and via can be a recognised place or plain text.
export function dirLink({ from, to, via = [], mode }) {
  const q = new URLSearchParams({ api: '1' });
  if (pt(from)) q.set('origin', pt(from));
  if (pt(to)) q.set('destination', pt(to));
  const w = via.map(pt).filter(Boolean).slice(0, 9);
  if (w.length) q.set('waypoints', w.join('|'));
  if (TRAVELMODE[mode]) q.set('travelmode', TRAVELMODE[mode]);
  return `https://www.google.com/maps/dir/?${q}`;
}
// Straight-line distance stretched to a road or rail distance, at an average speed. Only a rough guide.
const SPEED = {
  car: [1.3, 55, 'by car'],
  bus: [1.3, 45, 'by bus'],
  train: [1.25, 55, 'by train'],
  flight: [1, 750, 'flying'],
};
const hoursText = (h) =>
  h < 1 ? `${Math.max(10, Math.round((h * 60) / 5) * 5)} min` : `${Math.round(h * 2) / 2} h`.replace('.5', '½');
export function legEstimate(mode, a, b) {
  const sp = SPEED[mode];
  if (!sp || !a || !b) return null;
  const line = km(a.lat, a.lon, b.lat, b.lon);
  if (line < 5) return null;
  const dist = line * sp[0],
    hours = dist / sp[1] + (mode === 'flight' ? 0.5 : 0);
  return {
    km: Math.round(dist / 5) * 5,
    hours,
    text: `≈ ${(Math.round(dist / 5) * 5).toLocaleString('en-IN')} km · about ${hoursText(hours)} ${sp[2]}`,
    flightFaster: mode !== 'flight' && dist > 700,
  };
}
// "Odisha, India" for a place called "Puri" (empty when the tag says no more than the name)
export function regionOf(geoText, name) {
  const g = decodeGeo(geoText);
  if (!g) return '';
  const rest = g.label.startsWith(`${name}, `) ? g.label.slice(name.length + 2) : g.label === name ? '' : g.label;
  return rest;
}
