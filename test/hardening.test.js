// Protections against bad data, wrong clocks, abuse, and growth; plus the Cloudflare Worker and offline shell.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createServer } from '../server/server.js';
import { createStore } from '../public/js/store.js';
import { createSync } from '../public/js/sync.js';
import { newGroupCode, deriveKeys, encryptOp } from '../public/js/crypto.js';

const mkdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rp-'));
async function boot(opts = {}) {
  const srv = createServer({ dataDir: mkdir(), ...opts });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
}
const device = (clock = () => Date.now(), fetchImpl) => {
  const store = createStore({ now: clock });
  return { store, sync: createSync(store, { pollMs: 1e9, fetchImpl }) };
};
const DAY = 24 * 3600 * 1000;
const T0 = 1_800_000_000_000;
const stampAt = (ms, c = 0, d = 'zz') => `${String(ms).padStart(13, '0')}-${String(c).padStart(4, '0')}-${d}`;

test('clock: a far-future stamp is parked, does not move the clock, and applies once time catches up', () => {
  let now = T0;
  const s = createStore({ now: () => now });
  const id = s.create('trip', { name: 'Mine' });
  s.applyRemote([{ ent: 'trip', id, set: { name: 'From 2099' }, t: stampAt(4_070_000_000_000) }]);
  assert.equal(s.get(id).name, 'Mine', 'future write does not win');
  assert.ok(s.state.hlc.ms < T0 + DAY, 'clock not dragged into the future');
  assert.equal(s.state.parked.length, 1);
  s.set('trip', id, { notes: 'still editable' });
  assert.equal(s.get(id).notes, 'still editable');
  assert.ok(
    s.snapshot().some((op) => op.f.name?.v === 'From 2099'),
    'parked data is kept in snapshots, never dropped',
  );
  now = 4_070_000_000_001;
  s.applyRemote([]);
  assert.equal(s.get(id).name, 'From 2099');
  assert.equal(s.state.parked.length, 0);
});

test('clock: counter overflow keeps stamps ordered; remote counters are respected', () => {
  const s = createStore({ now: () => T0 });
  const id = s.create('trip', { name: 'v0' });
  let last = '';
  for (let i = 0; i < 10_050; i++) {
    s.set('trip', id, { name: `v${i}` });
    const t = s.state.ents[id].f.name.t;
    assert.ok(t > last);
    last = t;
  }
  assert.equal(s.get(id).name, 'v10049');
  const b = createStore({ now: () => T0 });
  b.applyRemote([{ ent: 'trip', id: 'x1', set: { name: 'remote' }, t: stampAt(T0, 50) }]);
  b.set('trip', 'x1', { name: 'local, later' });
  assert.equal(b.get('x1').name, 'local, later', 'an edit made after seeing a change beats it');
});

test('schema: bad values are dropped, long text is cut, prototype keys are harmless, newer fields survive', () => {
  const s = createStore({ now: () => T0 });
  const t = stampAt(T0 - 1000);
  s.applyRemote([
    {
      ent: 'stay',
      id: 's1',
      set: {
        place: { evil: 1 },
        startDate: '2026-13-45',
        endDate: 7,
        notes: 'x'.repeat(9000),
        status: 'booked',
        deleted: 'yes',
      },
      t,
    },
    { ent: 'trip', id: '__proto__', set: { name: 'p' }, t },
    { ent: 'trip', id: 'constructor', set: { name: 'c' }, t },
    {
      ent: 'trip',
      id: 't1',
      set: { name: 'ok', __proto__x: 1, constructor: 'x', id: 'other', type: 'stay', costEstimate: 1200 },
      t,
    },
    { ent: 'expense', id: 'e1', f: { amount: { v: 50, t }, blob: { v: { nested: true }, t } } },
  ]);
  const st = s.get('s1');
  assert.equal(st.place, undefined);
  assert.equal(st.startDate, undefined);
  assert.equal(st.endDate, undefined);
  assert.equal(st.deleted, undefined);
  assert.equal(st.notes.length, 4000);
  assert.equal(st.status, 'booked');
  assert.equal({}.name, undefined, 'Object.prototype untouched');
  assert.equal(s.get('constructor').name, 'c');
  assert.equal(s.get('t1').costEstimate, 1200, 'a field from a newer app version is kept');
  assert.equal(s.get('t1').constructor, Object, 'reserved names are not stored as fields');
  assert.equal(s.get('t1').id, 't1');
  assert.equal(s.get('t1').type, 'trip');
  assert.equal(s.get('e1').amount, 50);
  assert.equal(s.get('e1').blob, undefined);
  assert.ok(
    s.snapshot().some((op) => op.ent === 'expense'),
    'so an older phone compacting the log keeps it',
  );
  assert.equal(s.get('__proto__'), null);
  assert.equal(Object.getPrototypeOf(s.state.ents), Object.prototype);
  assert.equal(s.list('trip').length, 2);
  s.set('trip', 't1', { name: 42, startDate: 'soon' });
  assert.equal(s.get('t1').name, '42');
  assert.equal(s.get('t1').startDate, undefined);
});

test('compaction: the log is replaced by a snapshot, others re-read it, stale snapshots are refused', async () => {
  const s = await boot();
  const A = device(),
    B = device();
  const code = newGroupCode();
  const keys = await deriveKeys(code);
  const trip = A.store.create('trip', { name: 'Long trip' });
  await A.sync.connect({ serverUrl: s.url, code, mode: 'create' });
  A.sync.stop();
  await B.sync.connect({ serverUrl: s.url, code, mode: 'join' });
  B.sync.stop();
  // 450 tiny edits from "another phone"
  for (let batch = 0; batch < 5; batch++) {
    const ops = await Promise.all(
      Array.from({ length: 90 }, (_, i) =>
        encryptOp(keys, {
          ent: 'trip',
          id: trip,
          set: { notes: `edit ${batch * 90 + i}` },
          t: stampAt(Date.now() - 5000, batch * 90 + i, 'ab'),
        }),
      ),
    );
    await fetch(`${s.url}/g/${keys.gid}/ops`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + keys.writeToken },
      body: JSON.stringify({ ops }),
    });
  }
  // a stale compaction (wrong base) is refused
  const stale = await fetch(`${s.url}/g/${keys.gid}/compact`, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + keys.writeToken },
    body: JSON.stringify({ base: 3, epoch: 0, ops: ['AAAA'] }),
  });
  assert.equal(stale.status, 409);
  const before = s.srv.store.get(keys.gid).head;
  await A.sync.syncNow();
  const g = s.srv.store.get(keys.gid);
  assert.ok(before > 450 && g.head < 5, `log compacted from ${before} to ${g.head}`);
  assert.equal(g.epoch, 1);
  await B.sync.syncNow();
  assert.equal(B.store.epoch(), 1);
  assert.equal(B.store.get(trip).notes, 'edit 449');
  const C = device();
  await C.sync.connect({ serverUrl: s.url, code, mode: 'join' });
  C.sync.stop();
  assert.equal(C.store.get(trip).notes, 'edit 449', 'a new phone gets the same state from the snapshot');
  B.store.set('trip', trip, { name: 'After compaction' });
  await B.sync.syncNow();
  await A.sync.syncNow();
  assert.equal(A.store.get(trip).name, 'After compaction');
  A.sync.stop();
  B.sync.stop();
  await s.close();
});

test('a full group is tidied up automatically; joining does not re-upload what the server has', async () => {
  const s = await boot({ limits: { groupBytes: 40_000 } });
  const A = device();
  const code = newGroupCode();
  const keys = await deriveKeys(code);
  const trip = A.store.create('trip', { name: 'Busy' });
  await A.sync.connect({ serverUrl: s.url, code, mode: 'create' });
  A.sync.stop();
  for (let i = 0; i < 60; i++) {
    A.store.set('trip', trip, { notes: `${i} ${'n'.repeat(600)}` });
    await A.sync.syncNow();
  }
  assert.equal(A.sync.status().state, 'idle', A.sync.status().message);
  assert.equal(A.store.outbox().length, 0);
  assert.ok(s.srv.store.get(keys.gid).epoch >= 1, 'compacted when full');
  const head = s.srv.store.get(keys.gid).head;
  const B = device();
  await B.sync.connect({ serverUrl: s.url, code, mode: 'join' });
  B.sync.stop();
  assert.equal(s.srv.store.get(keys.gid).head, head, 'joining added nothing to the log');
  assert.match(B.store.get(trip).notes, /^59 /);
  await s.close();
});

test('changing the code moves everything and locks out the old code', async () => {
  const s = await boot();
  const A = device(),
    B = device();
  const code = newGroupCode();
  A.store.create('trip', { name: 'Private' });
  await A.sync.connect({ serverUrl: s.url, code, mode: 'create' });
  A.sync.stop();
  await B.sync.connect({ serverUrl: s.url, code, mode: 'join' });
  B.sync.stop();
  const { code: next, closedOld } = await A.sync.rotate();
  A.sync.stop();
  assert.ok(closedOld);
  assert.notEqual(next, code);
  assert.equal(A.store.settings().groupCode, next);
  await B.sync.syncNow();
  assert.equal(B.sync.status().state, 'error');
  assert.match(B.sync.status().message, /closed/);
  const old = await deriveKeys(code);
  const recreate = await fetch(`${s.url}/g/${old.gid}`, {
    method: 'PUT',
    body: JSON.stringify({ readToken: old.readToken, writeToken: old.writeToken }),
  });
  assert.equal(recreate.status, 410, 'the old group cannot be brought back with the old code');
  const C = device();
  await assert.rejects(C.sync.connect({ serverUrl: s.url, code, mode: 'join' }), /closed/);
  const D = device();
  await D.sync.connect({ serverUrl: s.url, code: next, mode: 'join' });
  D.sync.stop();
  assert.equal(D.store.list('trip')[0].name, 'Private');
  await s.close();
});

test('server: per-IP group creation limit, proxy-aware client IP, server-wide cap', async () => {
  const put = (url, k, ip) =>
    fetch(`${url}/g/${k.gid}`, {
      method: 'PUT',
      headers: ip ? { 'x-forwarded-for': `${ip}, 10.0.0.1` } : {},
      body: JSON.stringify({ readToken: k.readToken, writeToken: k.writeToken }),
    });
  const keys = await Promise.all(Array.from({ length: 6 }, () => deriveKeys(newGroupCode())));
  const s = await boot({ limits: { createsPerHour: 2 }, trustProxy: 1 });
  assert.equal((await put(s.url, keys[0], '1.1.1.1')).status, 201);
  assert.equal((await put(s.url, keys[0], '1.1.1.1')).status, 200, 'retrying the same group is free');
  // with one trusted proxy, the client is the proxy's view of the caller (rightmost entry), which here is 10.0.0.1 for everyone
  assert.equal((await put(s.url, keys[1], '2.2.2.2')).status, 201);
  assert.equal(
    (await put(s.url, keys[2], '3.3.3.3')).status,
    429,
    'spoofed left-hand X-Forwarded-For entries do not help',
  );
  await s.close();
  const s2 = await boot({ limits: { groups: 1 } });
  assert.equal((await put(s2.url, keys[3])).status, 201);
  assert.equal((await put(s2.url, keys[4])).status, 503);
  await s2.close();
});

test('server: imports old file-per-group data and ignores a half-written last line', async () => {
  const dir = mkdir();
  const code = newGroupCode();
  const k = await deriveKeys(code);
  const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');
  const blob = await encryptOp(k, {
    ent: 'trip',
    id: 'old1',
    set: { name: 'From the old server' },
    t: stampAt(Date.now() - 1000),
  });
  fs.writeFileSync(
    path.join(dir, `${k.gid}.ndjson`),
    `${JSON.stringify({ readHash: sha(k.readToken), writeHash: sha(k.writeToken) })}\n${JSON.stringify({ b: blob })}\n{"b":"AAA`,
  );
  const srv = createServer({ dataDir: dir });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const A = device();
  await A.sync.connect({ serverUrl: `http://127.0.0.1:${srv.address().port}`, code, mode: 'join' });
  A.sync.stop();
  assert.equal(A.store.get('old1').name, 'From the old server');
  assert.ok(fs.existsSync(path.join(dir, `${k.gid}.ndjson.imported`)));
  await new Promise((r) => srv.close(r));
});

test('static: only public files, with the _headers security headers', async () => {
  const s = await boot({ staticDir: path.resolve('public') });
  const home = await fetch(`${s.url}/`);
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(home.headers.get('x-frame-options'), 'DENY');
  for (const p of ['/_headers', '/../server/server.js', '/%2e%2e/package.json', '/.hidden'])
    assert.equal((await fetch(s.url + p)).status, 404, p);
  assert.equal((await fetch(`${s.url}/sw.js`)).headers.get('cache-control'), 'no-cache');
  await s.close();
});

test('offline shell: the service worker caches every app file', () => {
  const sw = fs.readFileSync('public/sw.js', 'utf8');
  const shell = JSON.parse(sw.match(/const SHELL = (\[[\s\S]*?\]);/)[1].replace(/'/g, '"'));
  for (const f of shell.filter((x) => x !== './')) assert.ok(fs.existsSync(path.join('public', f)), `${f} exists`);
  for (const f of fs.readdirSync('public/js')) assert.ok(shell.includes(`js/${f}`), `js/${f} is in the offline shell`);
  for (const f of fs.readdirSync('public/css'))
    assert.ok(shell.includes(`css/${f}`), `css/${f} is in the offline shell`);
});

test('Cloudflare Worker: same protocol through Durable Objects, with the registry limiting creation', async (t) => {
  const mod = await import('node:module');
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    return t.skip('node:sqlite not available');
  }
  if (!mod.registerHooks) return t.skip('module.registerHooks not available');
  const stub = new URL('./fixtures/cloudflare-workers.js', import.meta.url).href;
  mod.registerHooks({
    resolve: (spec, ctx, next) => (spec === 'cloudflare:workers' ? { url: stub, shortCircuit: true } : next(spec, ctx)),
  });
  const worker = await import('../server/worker.js');
  const namespace = (Cls, env) => {
    const live = new Map();
    return {
      idFromName: (n) => n,
      get(id) {
        if (!live.has(id)) {
          const db = new DatabaseSync(':memory:');
          const sql = {
            exec: (q, ...p) => {
              const rows = db.prepare(q).all(...p);
              return { toArray: () => rows };
            },
          };
          const transactionSync = (fn) => {
            db.exec('BEGIN');
            try {
              const r = fn();
              db.exec('COMMIT');
              return r;
            } catch (e) {
              db.exec('ROLLBACK');
              throw e;
            }
          };
          live.set(id, new Cls({ storage: { sql, transactionSync } }, env));
        }
        return live.get(id);
      },
    };
  };
  const env = { ALLOW_ORIGIN: 'https://app.example', CREATES_PER_HOUR: '3' };
  env.GROUPS = namespace(worker.Group, env);
  env.REGISTRY = namespace(worker.Registry, env);
  const fetchImpl = (u, init) => worker.default.fetch(new Request(u, init), env);
  const url = 'https://sync.example';

  const A = device(Date.now, fetchImpl),
    B = device(Date.now, fetchImpl);
  const code = newGroupCode();
  const trip = A.store.create('trip', { name: 'On Cloudflare' });
  await A.sync.connect({ serverUrl: url, code, mode: 'create' });
  A.sync.stop();
  await B.sync.connect({ serverUrl: url, code, mode: 'join' });
  B.sync.stop();
  assert.equal(B.store.get(trip).name, 'On Cloudflare');
  B.store.set('trip', trip, { notes: 'from B' });
  await B.sync.syncNow();
  await A.sync.syncNow();
  assert.equal(A.store.get(trip).notes, 'from B');

  const pre = await fetchImpl(`${url}/g/${'a'.repeat(32)}/ops`, {
    method: 'OPTIONS',
    headers: { origin: 'https://app.example' },
  });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-origin'), 'https://app.example');
  assert.equal((await fetchImpl(`${url}/g/nope/ops`)).status, 400);
  assert.equal(
    (await fetchImpl(`${url}/g/${'b'.repeat(32)}/ops`, { headers: { authorization: 'Bearer x' } })).status,
    404,
  );

  const statuses = [];
  for (let i = 0; i < 4; i++) {
    const k = await deriveKeys(newGroupCode());
    statuses.push(
      (
        await fetchImpl(`${url}/g/${k.gid}`, {
          method: 'PUT',
          headers: { 'cf-connecting-ip': '9.9.9.9' },
          body: JSON.stringify({ readToken: k.readToken, writeToken: k.writeToken }),
        })
      ).status,
    );
  }
  assert.deepEqual(statuses, [201, 201, 201, 429]);

  const { code: next } = await A.sync.rotate();
  A.sync.stop();
  await B.sync.syncNow();
  assert.match(B.sync.status().message, /closed/);
  const C = device(Date.now, fetchImpl);
  await C.sync.connect({ serverUrl: url, code: next, mode: 'join' });
  C.sync.stop();
  assert.equal(C.store.get(trip).notes, 'from B');
});
