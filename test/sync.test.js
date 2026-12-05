import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server/server.js';
import { createStore } from '../public/js/store.js';
import { createSync } from '../public/js/sync.js';
import {
  newGroupCode,
  encodeCode,
  decodeCode,
  deriveKeys,
  encryptOp,
  decryptOp,
  normalizeCode,
} from '../public/js/crypto.js';

async function boot(dir) {
  const srv = createServer({ dataDir: dir });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { srv, url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
}
const mkdir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rp-'));
const device = (clock) => {
  const store = createStore({ now: clock });
  return { store, sync: createSync(store, { pollMs: 1e9 }) };
};

test('group codes: 32 chars, round trip, forgiving input, distinct keys per group', async () => {
  const code = newGroupCode();
  assert.match(code, /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.equal(encodeCode(decodeCode(code)), code);
  assert.equal(normalizeCode(code.toLowerCase().replace(/-/g, ' ')), code.replace(/-/g, ''));
  assert.equal(decodeCode('short'), null);
  const a = await deriveKeys(code),
    b = await deriveKeys(newGroupCode());
  assert.notEqual(a.gid, b.gid);
  assert.notEqual(a.readToken, b.readToken);
  assert.notEqual(a.readToken, a.writeToken);
  assert.deepEqual((await deriveKeys(code)).gid, a.gid, 'derivation is deterministic');
});
test('crypto: round trip, tamper and wrong group both fail', async () => {
  const k1 = await deriveKeys(newGroupCode()),
    k2 = await deriveKeys(newGroupCode());
  const blob = await encryptOp(k1, { hello: 'Puri' });
  assert.deepEqual(await decryptOp(k1, blob), { hello: 'Puri' });
  assert.notEqual(blob, await encryptOp(k1, { hello: 'Puri' }), 'fresh IV each time');
  await assert.rejects(decryptOp(k2, blob));
  const flipped = blob.slice(0, 30) + (blob[30] === 'A' ? 'B' : 'A') + blob.slice(31);
  await assert.rejects(decryptOp(k1, flipped));
});
test('two devices converge, offline edits sync later, conflicts resolve the same on both', async () => {
  const dir = mkdir();
  const s = await boot(dir);
  let tA = 1_800_000_000_000,
    tB = 1_800_000_000_000;
  const A = device(() => tA),
    B = device(() => tB);
  const code = newGroupCode();
  const trip = A.store.create('trip', { name: 'Odisha' });
  const stay = A.store.create('stay', { tripId: trip, place: 'Puri', startDate: '2026-12-25', endDate: '2026-12-28' });
  await A.sync.connect({ serverUrl: s.url, code, mode: 'create' });
  await B.sync.connect({ serverUrl: s.url, code, mode: 'join' });
  assert.equal(B.store.get(trip).name, 'Odisha');
  assert.equal(B.store.get(stay).place, 'Puri');

  // both go "offline" and edit; B edits the same field later than A
  B.sync.stop();
  A.sync.stop();
  tA += 1000;
  A.store.set('stay', stay, { place: 'Puri beach hotel', address: 'Sea Rd' });
  tB += 2000;
  B.store.set('stay', stay, { place: 'Puri (Hotel Z)' });
  B.store.create('leg', {
    tripId: trip,
    mode: 'train',
    from: 'Bhubaneswar',
    to: 'Puri',
    departDate: '2026-12-25',
    departTime: '11:00',
  });
  await A.sync.syncNow();
  await B.sync.syncNow();
  await A.sync.syncNow();
  const view = (d) => JSON.stringify([d.store.get(stay), d.store.list('leg').map((l) => l.from)]);
  assert.equal(view(A), view(B));
  assert.equal(A.store.get(stay).place, 'Puri (Hotel Z)', 'later write wins per field');
  assert.equal(A.store.get(stay).address, 'Sea Rd', 'other fields from the earlier editor survive');
  assert.equal(A.store.list('leg').length, 1);

  // delete on one side, edit of a different field on the other: delete (tombstone) sticks, edit retained
  tA += 5000;
  A.store.remove('stay', stay);
  await A.sync.syncNow();
  await B.sync.syncNow();
  assert.equal(B.store.get(stay).deleted, true);
  assert.equal(B.store.list('stay', B.store.live).length, 0);
  tB += 5000;
  B.store.restore('stay', stay);
  await B.sync.syncNow();
  await A.sync.syncNow();
  assert.equal(A.store.list('stay', A.store.live).length, 1, 'restore from trash syncs');
  assert.equal(A.store.outbox().length + B.store.outbox().length, 0);
  A.sync.stop();
  B.sync.stop();
  await s.close();
});
test('server stores no readable data; wrong codes are refused; typo code does not create a group', async () => {
  const dir = mkdir();
  const s = await boot(dir);
  const A = device(() => Date.now());
  const code = newGroupCode();
  A.store.create('stay', { tripId: 'x', place: 'SecretPlaceName', notes: 'passport in blue bag' });
  await A.sync.connect({ serverUrl: s.url, code, mode: 'create' });
  A.sync.stop();
  assert.equal(s.srv.store.totals().groups, 1);
  const raw = fs
    .readdirSync(dir)
    .map((f) => fs.readFileSync(path.join(dir, f), 'latin1'))
    .join('');
  assert.ok(!/SecretPlaceName|passport/.test(raw), 'plaintext never reaches the server');
  assert.ok(!raw.includes(code.replace(/-/g, '')), 'code never reaches the server');
  const keys = await deriveKeys(code);
  assert.ok(!raw.includes(keys.readToken) && !raw.includes(keys.writeToken), 'only token hashes are stored');

  const stranger = device(() => Date.now());
  const typo = code.slice(0, -1) + (code.endsWith('0') ? '1' : '0');
  await assert.rejects(stranger.sync.connect({ serverUrl: s.url, code: typo, mode: 'join' }), /No group found/);
  assert.equal(s.srv.store.totals().groups, 1, 'joining with a typo must not create a group');
  await assert.rejects(stranger.sync.connect({ serverUrl: s.url, code: 'nope', mode: 'join' }), /does not look like/);
  // right group, forged read token
  const res = await fetch(`${s.url}/g/${keys.gid}/ops?since=0`, {
    headers: { authorization: 'Bearer ' + 'x'.repeat(30) },
  });
  assert.equal(res.status, 403);
  // creating again with different tokens is refused
  const dup = await fetch(`${s.url}/g/${keys.gid}`, {
    method: 'PUT',
    body: JSON.stringify({ readToken: 'a'.repeat(30), writeToken: 'b'.repeat(30) }),
  });
  assert.equal(dup.status, 409);
  await s.close();
});
test('server survives restart, validates input, limits abuse', async () => {
  const dir = mkdir();
  let s = await boot(dir);
  const A = device(() => Date.now());
  const code = newGroupCode();
  A.store.create('trip', { name: 'Persist me' });
  await A.sync.connect({ serverUrl: s.url, code, mode: 'create' });
  A.sync.stop();
  await s.close();
  s = await boot(dir);
  const B = device(() => Date.now());
  await B.sync.connect({ serverUrl: s.url, code, mode: 'join' });
  B.sync.stop();
  assert.equal(B.store.list('trip')[0].name, 'Persist me');
  const keys = await deriveKeys(code);
  const post = (body, tok = keys.writeToken) =>
    fetch(`${s.url}/g/${keys.gid}/ops`, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + tok },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  assert.equal((await post({ ops: [] })).status, 400);
  assert.equal((await post({ ops: ['has spaces!'] })).status, 400);
  assert.equal((await post('{not json')).status, 400);
  assert.equal((await post({ ops: ['abc'] }, keys.readToken)).status, 403, 'read token cannot write');
  assert.equal((await fetch(`${s.url}/g/../../etc/passwd`)).status, 404);
  assert.equal((await fetch(`${s.url}/g/${'z'.repeat(32)}/ops`)).status, 400);
  const big = await post({ ops: ['A'.repeat(30000)] });
  assert.equal(big.status, 400);
  await s.close();
  const tiny = await (async () => {
    const srv = createServer({ dataDir: mkdir(), limits: { reqPerMin: 3 } });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    return srv;
  })();
  const u = `http://127.0.0.1:${tiny.address().port}/g/${'a'.repeat(32)}/ops`;
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await fetch(u, { headers: { authorization: 'Bearer x' } })).status);
  assert.ok(codes.includes(429), 'rate limit kicks in: ' + codes);
  await new Promise((r) => tiny.close(r));
});
test('offline: outbox keeps changes, status says offline, recovers when server returns', async () => {
  const dir = mkdir();
  let s = await boot(dir);
  const port = s.srv.address().port;
  const A = device(() => Date.now());
  const code = newGroupCode();
  await A.sync.connect({ serverUrl: s.url, code, mode: 'create' });
  A.sync.stop();
  await s.close();
  A.store.create('trip', { name: 'Made offline' });
  await A.sync.syncNow();
  assert.equal(A.sync.status().state, 'offline');
  assert.ok(A.store.outbox().length > 0, 'nothing lost while offline');
  const srv2 = createServer({ dataDir: dir });
  await new Promise((r) => srv2.listen(port, '127.0.0.1', r));
  await A.sync.syncNow();
  assert.equal(A.sync.status().state, 'idle');
  assert.equal(A.store.outbox().length, 0);
  A.sync.stop();
  await new Promise((r) => srv2.close(r));
});
test('server data loss: any device restores the group', async () => {
  const dir1 = mkdir();
  let s = await boot(dir1);
  const port = s.srv.address().port;
  const A = device(() => Date.now());
  const code = newGroupCode();
  A.store.create('trip', { name: 'Survives wipe' });
  await A.sync.connect({ serverUrl: s.url, code, mode: 'create' });
  await s.close();
  const fresh = createServer({ dataDir: mkdir() });
  await new Promise((r) => fresh.listen(port, '127.0.0.1', r));
  await A.sync.syncNow();
  assert.equal(A.sync.status().state, 'idle');
  const B = device(() => Date.now());
  await B.sync.connect({ serverUrl: `http://127.0.0.1:${port}`, code, mode: 'join' });
  B.sync.stop();
  A.sync.stop();
  assert.equal(B.store.list('trip')[0]?.name, 'Survives wipe');
  await new Promise((r) => fresh.close(r));
});
test('a corrupted blob is skipped without breaking sync', async () => {
  const dir = mkdir();
  const s = await boot(dir);
  const A = device(() => Date.now());
  const B = device(() => Date.now());
  const code = newGroupCode();
  await A.sync.connect({ serverUrl: s.url, code, mode: 'create' });
  A.sync.stop();
  const keys = await deriveKeys(code);
  await fetch(`${s.url}/g/${keys.gid}/ops`, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + keys.writeToken },
    body: JSON.stringify({ ops: ['AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'] }),
  });
  A.store.create('trip', { name: 'After the bad blob' });
  A.sync.connect;
  await A.sync.resume();
  await A.sync.syncNow();
  A.sync.stop();
  await B.sync.connect({ serverUrl: s.url, code, mode: 'join' });
  B.sync.stop();
  assert.equal(B.store.list('trip')[0].name, 'After the bad blob');
  assert.ok(B.sync.status().bad >= 1);
  await s.close();
});
