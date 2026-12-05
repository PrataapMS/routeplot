// @ts-check
// Sync client. Ops are encrypted on this device before they leave it.
// Offline is normal: changes wait in the outbox and go out when the network is back.
//
// Each encrypted blob holds one op or { batch: [ops] }. The server log is append-only until a phone that is
// fully up to date replaces it with a snapshot of the current state ("compaction"). Each compaction starts a
// new epoch; a phone that sees a different epoch simply reads the log again from the start (merging is idempotent).
import { deriveKeys, encryptOp, decryptOp, decodeCode, newGroupCode } from './crypto.js';
import { POLL_MS } from './config.js';

const enc = new TextEncoder();
const BLOB_BYTES = 12_000; // plaintext per blob; the server accepts 24,000 characters after encryption and encoding
const BLOBS_PER_POST = 100;
const COMPACT_MIN = 400; // log length (blobs) before compaction is considered

export class SyncError extends Error {
  constructor(msg, kind) {
    super(msg);
    this.kind = kind;
  }
}

const bytes = (x) => enc.encode(JSON.stringify(x)).length;
// An op too large for one blob is split per field (same stamps, same meaning).
function split(op) {
  if (bytes(op) <= BLOB_BYTES) return [op];
  if (op.set) return Object.entries(op.set).map(([k, v]) => ({ ...op, set: { [k]: v } }));
  if (op.f) return Object.entries(op.f).map(([k, x]) => ({ ent: op.ent, id: op.id, f: { [k]: x } }));
  return [op];
}
// Pack ops into blob payloads. Returns payloads and how many of the given ops they cover.
function pack(ops, maxBlobs = BLOBS_PER_POST) {
  const payloads = [];
  let cur = [],
    size = 0,
    used = 0;
  const close = () => {
    if (cur.length) payloads.push(cur.length === 1 ? cur[0] : { batch: cur });
    cur = [];
    size = 0;
  };
  for (const op of ops) {
    const parts = split(op);
    const need = parts.reduce((n, p) => n + bytes(p) + 1, 0);
    if (payloads.length + (cur.length ? 1 : 0) + Math.ceil(need / BLOB_BYTES) > maxBlobs) break;
    for (const p of parts) {
      const b = bytes(p) + 1;
      if (size + b > BLOB_BYTES) close();
      cur.push(p);
      size += b;
    }
    used += 1;
  }
  close();
  return { payloads, used };
}
const unpack = (x) => (x && Array.isArray(x.batch) ? x.batch : [x]);

/**
 * @param {ReturnType<typeof import('./store.js').createStore>} store
 * @param {{ fetchImpl?: typeof fetch, pollMs?: number, onStatus?: (status: object) => void }} [options]
 */
export function createSync(store, { fetchImpl, pollMs = POLL_MS, onStatus = () => {} } = {}) {
  /** @type {typeof fetch} */
  const doFetch = fetchImpl || ((input, init) => globalThis.fetch(input, init));
  let keys = null,
    url = '',
    timer = null,
    unsub = null,
    inflight = null,
    kickTimer = null,
    canCompact = true;
  let st = { state: 'off', message: '', last: null, bad: 0 };
  const setStatus = (patch) => {
    st = { ...st, ...patch };
    onStatus(st);
  };
  const cleanUrl = (u) =>
    String(u || '')
      .trim()
      .replace(/\/+$/, '');

  async function call(method, path, token, body, retry = true) {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), 15000);
    try {
      const res = await doFetch(url + path, {
        method,
        signal: ctl.signal,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      let json = {};
      try {
        json = await res.json();
      } catch {
        /* empty body */
      }
      return { status: res.status, json: json || {} };
    } catch {
      // A connection kept open from earlier can be dead by now; one quick retry covers that. Every call here is safe to repeat.
      if (retry && !ctl.signal.aborted) return call(method, path, token, body, false);
      throw new SyncError('Cannot reach the sync server.', 'offline');
    } finally {
      clearTimeout(to);
    }
  }
  function check(r, ok = [200]) {
    if (ok.includes(r.status)) return r;
    if (r.status === 404) throw new SyncError('Group missing on the server.', 'missing');
    if (r.status === 403) throw new SyncError('This code was not accepted.', 'denied');
    if (r.status === 410)
      throw new SyncError(
        'This group was closed, probably because its code was changed. Ask your group for the new code.',
        'closed',
      );
    if (r.status === 413) throw new SyncError('The group is full on the server.', 'full');
    if (r.status === 429) throw new SyncError('Slow down, trying again soon.', 'offline');
    throw new SyncError(r.json.error || `Server said ${r.status}`, 'server');
  }
  const create = (k = keys) => call('PUT', `/g/${k.gid}`, null, { readToken: k.readToken, writeToken: k.writeToken });
  const seal = (payloads, k = keys) => Promise.all(payloads.map((p) => encryptOp(k, p)));

  async function push() {
    for (;;) {
      const ops = store.outbox();
      if (!ops.length) return;
      const { payloads, used } = pack(ops);
      if (!used) {
        store.ackOutbox(1);
        continue;
      } // cannot happen with schema limits; never let one op block the rest
      check(await call('POST', `/g/${keys.gid}/ops`, keys.writeToken, { ops: await seal(payloads) }));
      store.ackOutbox(used);
    }
  }
  // Returns the server's head. seen: collects field keys the server already has (used when joining).
  async function pull(seen = null) {
    for (;;) {
      const since = store.cursor();
      const r = check(await call('GET', `/g/${keys.gid}/ops?since=${since}`, keys.readToken));
      const epoch = Number.isInteger(r.json.epoch) ? r.json.epoch : 0;
      if (epoch !== store.epoch()) {
        store.setEpoch(epoch);
        store.setCursor(0);
        if (since !== 0) continue;
      }
      const ops = [];
      let bad = 0;
      for (const item of r.json.ops || []) {
        try {
          ops.push(...unpack(await decryptOp(keys, item.b)));
        } catch {
          bad += 1;
        }
      }
      if (seen) store.fieldKeys(ops).forEach((k) => seen.add(k));
      store.applyRemote(ops);
      if (r.json.ops?.length) store.setCursor(r.json.ops[r.json.ops.length - 1].seq);
      if (bad) setStatus({ bad: st.bad + bad });
      if (!r.json.more) return r.json.head ?? store.cursor();
    }
  }
  // Replace the server log with one snapshot of this phone's state. Only safe when this phone has read the
  // whole log (cursor === head); the server refuses if anything was added since (409) and we try another time.
  async function compact(head) {
    if (!canCompact || store.cursor() !== head) return false;
    const pending = store.outbox().length; // all of it is already in the snapshot
    const ops = store.snapshot();
    const { payloads, used } = pack(ops);
    if (used < ops.length) return false; // too big for one request: keep the log as it is
    const r = await call('POST', `/g/${keys.gid}/compact`, keys.writeToken, {
      base: head,
      epoch: store.epoch(),
      ops: await seal(payloads),
    });
    if (r.status === 409) return false;
    if (r.status !== 200) {
      if ([400, 404, 405].includes(r.status)) canCompact = false;
      return false;
    }
    store.setEpoch(r.json.epoch);
    store.setCursor(r.json.head);
    store.ackOutbox(pending);
    return true;
  }
  const shouldCompact = (head) => head >= COMPACT_MIN && head > 4 * Math.ceil(store.entityCount() / 20 + 1);

  async function round() {
    let full = false;
    try {
      await push();
    } catch (e) {
      if (e.kind !== 'full') throw e;
      full = true;
    }
    const head = await pull();
    if (full || shouldCompact(head)) {
      const ok = await compact(head);
      if (full && !ok)
        throw new SyncError('The group is full on the server and could not be tidied up. Try again later.', 'server');
      if (ok) await push();
    }
  }
  async function run() {
    if (!keys) return;
    setStatus({ state: 'syncing', message: '' });
    try {
      try {
        await round();
      } catch (e) {
        if (e.kind !== 'missing') throw e;
        // The server lost this group (e.g. it was reset). Any device with the code can bring it back.
        const c = await create();
        if (c.status >= 300 && c.status !== 409)
          throw new SyncError(
            c.status === 410
              ? 'This group was closed. Ask your group for the new code.'
              : 'Could not restore the group.',
            c.status === 410 ? 'closed' : 'server',
          );
        store.setCursor(0);
        store.setEpoch(0);
        store.queueAll();
        await round();
      }
      setStatus({ state: 'idle', message: '', last: Date.now() });
    } catch (e) {
      if (e.kind === 'offline') setStatus({ state: 'offline', message: e.message });
      else {
        setStatus({ state: 'error', message: e.message || 'Sync problem' });
        if (e.kind === 'denied' || e.kind === 'closed') stop();
      }
    }
  }
  const syncNow = () =>
    (inflight ||= run().finally(() => {
      inflight = null;
    }));

  function start() {
    stop(); // clear any previous timers
    unsub = store.subscribe(() => {
      if (!store.outbox().length) return;
      clearTimeout(kickTimer);
      kickTimer = setTimeout(syncNow, 400);
    });
    timer = setInterval(() => {
      if (typeof document === 'undefined' || !document.hidden) syncNow();
    }, pollMs);
    timer.unref?.();
    if (typeof window !== 'undefined') {
      window.addEventListener('online', syncNow);
      window.addEventListener('focus', syncNow);
      document.addEventListener('visibilitychange', onVis);
    }
    return syncNow();
  }
  const onVis = () => {
    if (!document.hidden) syncNow();
  };
  function stop() {
    clearInterval(timer);
    clearTimeout(kickTimer);
    timer = null;
    kickTimer = null;
    if (unsub) {
      unsub();
      unsub = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', syncNow);
      window.removeEventListener('focus', syncNow);
      document.removeEventListener('visibilitychange', onVis);
    }
  }

  return {
    status: () => st,
    syncNow,
    // mode 'create': make a brand new group on the server. mode 'join': the group must already exist.
    async connect({ serverUrl, code, mode }) {
      if (!decodeCode(code))
        throw new SyncError('That does not look like a group code. It has 32 letters and numbers.', 'code');
      const u = cleanUrl(serverUrl);
      if (!/^https?:\/\/[^\s/]+/.test(u))
        throw new SyncError('Enter the sync server address, starting with https://', 'url');
      stop();
      await inflight;
      url = u;
      keys = await deriveKeys(code);
      canCompact = true;
      store.setCursor(0);
      store.setEpoch(0);
      let seen = null;
      try {
        if (mode === 'create') {
          const r = await create();
          if (r.status === 409 || r.status === 410)
            throw new SyncError('A group with this code already exists.', 'exists');
          if (r.status >= 300) throw new SyncError(r.json.error || `Server said ${r.status}`, 'server');
        } else {
          seen = new Set();
          await pull(seen); // read the group first, so only what the server does not have yet is sent
        }
      } catch (e) {
        keys = null;
        if (e.kind === 'missing')
          throw new SyncError('No group found with this code. Check it and try again.', 'notfound');
        throw e;
      }
      store.setSettings({ syncUrl: url, groupCode: code });
      store.queueAll(seen); // share what is already on this device; merging is safe, ops never overwrite newer edits
      await start();
    },
    async resume() {
      const { syncUrl, groupCode } = store.settings();
      if (!syncUrl || !groupCode) return false;
      url = cleanUrl(syncUrl);
      keys = await deriveKeys(groupCode);
      start();
      return true;
    },
    // Move everything to a brand new group code and close the old group, so anyone who only has the old
    // code loses access. Everyone who should stay needs the new code.
    async rotate() {
      if (!keys) throw new SyncError('This phone is not sharing with a group.', 'off');
      stop();
      await inflight;
      await syncNow();
      if (st.state !== 'idle') {
        start();
        throw new SyncError('Could not reach the group. Connect to the internet and try again.', 'offline');
      }
      const oldKeys = keys;
      const code = newGroupCode();
      const next = await deriveKeys(code);
      const r = await create(next);
      if (r.status >= 300) {
        start();
        throw new SyncError(r.json.error || `Server said ${r.status}`, 'server');
      }
      keys = next;
      canCompact = true;
      store.setCursor(0);
      store.setEpoch(0);
      store.queueAll();
      try {
        await push();
      } catch (e) {
        keys = oldKeys;
        store.clearOutbox();
        start();
        throw e;
      }
      store.setSettings({ groupCode: code });
      const closed = await call('DELETE', `/g/${oldKeys.gid}`, oldKeys.writeToken).then(
        (x) => x.status === 200 || x.status === 410,
        () => false,
      );
      await start();
      return { code, closedOld: closed };
    },
    disconnect() {
      stop();
      keys = null;
      store.setSettings({ groupCode: '', groupName: '' });
      store.setCursor(0);
      store.setEpoch(0);
      store.clearOutbox();
      setStatus({ state: 'off', message: '' });
    },
    stop,
  };
}
