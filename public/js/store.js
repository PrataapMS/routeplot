// @ts-check
// Local-first store. Every change is an "op" that sets fields on an entity.
// Merge rule: per field, the write with the later hybrid-logical-clock stamp wins.
// Applying the same op twice changes nothing, so sync can safely re-deliver.
//
// Two op shapes travel through sync:
//   edit:  { ent, id, set: { field: value }, t, d }       one stamp for all fields
//   state: { ent, id, f: { field: { v, t } } }            per-field stamps (snapshots, backups, compaction)
// Internally both are flattened to field entries { ent, id, k, v, t } and checked against the schema.
import { STORAGE_KEY } from './config.js';
import { SCHEMA, TYPES, ID, STAMP, isType, cleanField, stampMs } from './schema.js';

export { TYPES };
export const MAX_DRIFT_MS = 24 * 3600 * 1000; // stamps further ahead of this phone's clock wait until it catches up
const MAX_PARKED = 2000;
const VERSION = 2;

const rand = (n) => {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
};
export const newId = () => rand(8);

const stamp = (ms, c, d) => `${String(ms).padStart(13, '0')}-${String(c).padStart(4, '0')}-${d}`;
const own = (o, k) => Object.hasOwn(o, k);
const fieldKey = (id, k, t) => `${id}\n${k}\n${t}`;

// Every valid field entry carried by an op of either shape. Anything malformed yields nothing.
export function entriesOf(op) {
  const out = [];
  if (!op || typeof op !== 'object' || !isType(op.ent) || typeof op.id !== 'string' || !ID.test(op.id)) return out;
  if (op.set && typeof op.set === 'object' && typeof op.t === 'string' && STAMP.test(op.t)) {
    for (const [k, v] of Object.entries(op.set)) out.push({ ent: op.ent, id: op.id, k, v, t: op.t });
  } else if (op.f && typeof op.f === 'object') {
    for (const [k, x] of Object.entries(op.f))
      if (x && typeof x === 'object' && typeof x.t === 'string' && STAMP.test(x.t))
        out.push({ ent: op.ent, id: op.id, k, v: x.v, t: x.t });
  }
  return out;
}

export function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

export function createStore({ storage = memoryStorage(), key = STORAGE_KEY, now = () => Date.now() } = {}) {
  const fresh = () => ({
    v: VERSION,
    deviceId: rand(3),
    hlc: { ms: 0, c: 0 },
    ents: {},
    outbox: [],
    parked: [],
    cursor: 0,
    epoch: 0,
    settings: { mode: 'simple', syncUrl: '', groupCode: '', groupName: '', onlinePlaces: true, tripOrder: 'upcoming' },
  });

  // Bring older saved data up to date. Unreadable data is set aside rather than overwritten.
  function migrate(x) {
    if (!x || typeof x !== 'object' || !x.ents || typeof x.ents !== 'object') return null;
    if (!(x.v >= 2)) {
      x.parked = [];
      x.epoch = 0;
      if (!x.settings?.groupCode) x.outbox = [];
    }
    x.v = VERSION;
    x.settings = { ...fresh().settings, ...(x.settings || {}) };
    if (!Array.isArray(x.outbox)) x.outbox = [];
    if (!Array.isArray(x.parked)) x.parked = [];
    if (typeof x.deviceId !== 'string' || !/^[0-9a-z]{1,16}$/.test(x.deviceId)) x.deviceId = rand(3);
    if (!x.hlc || !Number.isFinite(x.hlc.ms) || !Number.isFinite(x.hlc.c)) x.hlc = { ms: 0, c: 0 };
    if (x.hlc.ms > now() + MAX_DRIFT_MS) x.hlc = { ms: now(), c: 0 }; // a clock poisoned by an earlier version
    if (!Number.isInteger(x.cursor) || x.cursor < 0) x.cursor = 0;
    if (!Number.isInteger(x.epoch) || x.epoch < 0) x.epoch = 0;
    return x;
  }

  let s;
  const raw = storage.getItem(key);
  try {
    s = migrate(JSON.parse(raw));
  } catch {
    s = null;
  }
  if (!s) {
    if (raw)
      try {
        storage.setItem(`${key}.unreadable`, raw);
      } catch {
        /* keep going */
      }
    s = fresh();
  }
  const subs = new Set();
  let saveTimer = null;

  const save = () => {
    try {
      storage.setItem(key, JSON.stringify(s));
    } catch {
      /* storage full or blocked: keep working in memory */
    }
  };
  const flush = () => {
    clearTimeout(saveTimer);
    saveTimer = null;
    save();
  };
  const changed = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 120);
    subs.forEach((f) => f());
  };
  const sharing = () => !!s.settings.groupCode;

  function tick() {
    const t = now();
    if (t > s.hlc.ms) {
      s.hlc.ms = t;
      s.hlc.c = 0;
    } else if (++s.hlc.c > 9999) {
      s.hlc.ms += 1;
      s.hlc.c = 0;
    } // keep the counter at 4 digits so stamps still compare as strings
    return stamp(s.hlc.ms, s.hlc.c, s.deviceId);
  }
  function observe(t) {
    const ms = stampMs(t),
      c = Number(t.slice(14, 18));
    if (ms > s.hlc.ms) {
      s.hlc.ms = ms;
      s.hlc.c = c;
    } else if (ms === s.hlc.ms && c > s.hlc.c) s.hlc.c = c;
  }
  function mergeEntry({ ent, id, k, v, t }, strict = false) {
    const val = cleanField(ent, k, v, { strict });
    if (val === undefined) return false;
    const e = own(s.ents, id) ? s.ents[id] : (s.ents[id] = { type: ent, f: {} });
    if (e.type !== ent) return false;
    const cur = own(e.f, k) ? e.f[k] : null;
    if (cur && !(t > cur.t)) return false;
    e.f[k] = { v: val, t };
    return true;
  }

  // Changes from other phones (or a backup). Stamps from too far in the future are parked, not applied,
  // so one phone with a wrong clock cannot freeze everyone's clock or make its edits win forever.
  function applyRemote(ops) {
    const limit = now() + MAX_DRIFT_MS;
    const todo = s.parked.concat((ops || []).flatMap(entriesOf));
    const hadParked = s.parked.length;
    s.parked = [];
    let any = false;
    for (const en of todo) {
      if (stampMs(en.t) > limit) {
        s.parked.push(en);
        continue;
      }
      observe(en.t);
      if (mergeEntry(en)) any = true;
    }
    if (s.parked.length > MAX_PARKED) s.parked.splice(0, s.parked.length - MAX_PARKED);
    if (any || hadParked !== s.parked.length) changed();
    return any;
  }

  function set(type, id, fields) {
    if (!own(SCHEMA, type) || !ID.test(id)) return id;
    const clean = {};
    for (const k of Object.keys(fields)) {
      const v = cleanField(type, k, fields[k] === undefined ? '' : fields[k], { strict: true });
      if (v !== undefined) clean[k] = v;
      else if (own(SCHEMA[type], k)) console.warn(`Ignored an invalid value for ${type}.${k}`);
    }
    if (!Object.keys(clean).length) return id;
    const op = { ent: type, id, set: clean, t: tick(), d: s.deviceId };
    entriesOf(op).forEach((en) => mergeEntry(en, true));
    if (sharing()) s.outbox.push(op);
    changed();
    return id;
  }
  const create = (type, fields) => set(type, newId(), fields);

  const materialize = (id) => {
    if (!own(s.ents, id)) return null;
    const e = s.ents[id];
    const o = { id, type: e.type };
    for (const [k, x] of Object.entries(e.f)) o[k] = x.v;
    return o;
  };
  const list = (type, pred) =>
    Object.keys(s.ents)
      .filter((id) => s.ents[id].type === type)
      .map(materialize)
      .filter((o) => o && (!pred || pred(o)));
  const live = (o) => !o.deleted;

  // The whole current state as state ops (one per entity), plus anything parked, so nothing is lost when the
  // server log is replaced by a snapshot. skip: field keys the server already has.
  function snapshot(skip = null) {
    const ops = [];
    const add = (ent, id, k, x) => {
      if (skip?.has(fieldKey(id, k, x.t))) return;
      const last = ops[ops.length - 1];
      if (last && last.id === id && last.ent === ent && !own(last.f, k)) last.f[k] = x;
      else ops.push({ ent, id, f: { [k]: x } });
    };
    for (const [id, e] of Object.entries(s.ents))
      for (const [k, x] of Object.entries(e.f)) add(e.type, id, k, { v: x.v, t: x.t });
    for (const p of s.parked) add(p.ent, p.id, p.k, { v: p.v, t: p.t });
    return ops;
  }

  return {
    get state() {
      return s;
    },
    settings: () => s.settings,
    setSettings(patch) {
      Object.assign(s.settings, patch);
      changed();
    },
    subscribe(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    flush,
    create,
    set,
    get: materialize,
    list,
    live,
    applyRemote,
    remove: (type, id) => set(type, id, { deleted: true }),
    restore: (type, id) => set(type, id, { deleted: false }),
    // sync plumbing
    outbox: () => s.outbox.slice(),
    ackOutbox(n) {
      s.outbox.splice(0, n);
      changed();
    },
    clearOutbox() {
      s.outbox = [];
      changed();
    },
    cursor: () => s.cursor,
    setCursor(c) {
      s.cursor = c;
      changed();
    },
    epoch: () => s.epoch,
    setEpoch(e) {
      s.epoch = e;
      changed();
    },
    entityCount: () => Object.keys(s.ents).length,
    snapshot,
    fieldKeys: (ops) => new Set(ops.flatMap(entriesOf).map((en) => fieldKey(en.id, en.k, en.t))),
    // share everything on this phone with the group (skip what the server already holds)
    queueAll(skip = null) {
      s.outbox = snapshot(skip);
      changed();
    },
    exportJSON: () => JSON.stringify({ app: 'routeplot', v: VERSION, ents: s.ents }),
    importJSON(text) {
      const data = JSON.parse(text);
      if (!data || data.app !== 'routeplot' || !data.ents || typeof data.ents !== 'object')
        throw new Error('Not a backup file from this app');
      const ops = Object.entries(data.ents)
        .filter(([, e]) => e && typeof e === 'object')
        .map(([id, e]) => ({ ent: e.type, id, f: e.f || {} }));
      const n = ops.reduce((sum, op) => sum + entriesOf(op).length, 0);
      applyRemote(ops);
      if (sharing()) {
        s.outbox.push(...ops.filter((op) => entriesOf(op).length));
        changed();
      }
      return n;
    },
    reset() {
      s = fresh();
      changed();
      flush();
    },
  };
}
