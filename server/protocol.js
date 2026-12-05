// @ts-check
// Sync protocol, shared by the Node server (server.js) and the Cloudflare Worker (worker.js).
// It stores encrypted blobs and cannot read them. Plain JS on Web APIs only, so it runs in both.
//
//   PUT    /g/:gid               {readToken, writeToken}     create a group (idempotent for the same tokens)
//   POST   /g/:gid/ops           Bearer writeToken {ops}     append blobs, returns {head, epoch}
//   GET    /g/:gid/ops?since=N   Bearer readToken            returns {ops:[{seq,b}], head, more, epoch}
//   POST   /g/:gid/compact       Bearer writeToken {base, epoch, ops}   replace the log with a snapshot
//   DELETE /g/:gid               Bearer writeToken           close the group for good (410 from then on)
//
// Sequence numbers count from 1 within an epoch. Compaction starts a new epoch, and clients that see a new
// epoch read again from 0. Compaction only succeeds if nothing was appended since the client's last read
// (base === head), so a snapshot can never drop a change it has not seen.

export const LIMITS = {
  body: 2_500_000, // bytes per request
  opBytes: 24_000, // characters per blob
  opsPerPost: 100, // blobs per request
  groupBytes: 8_000_000, // stored per group; clients compact before reaching it
  groupOps: 50_000, // blobs per group
  page: 500, // blobs per GET
  groups: 5000, // groups per server
  totalBytes: 2_000_000_000, // stored per server (Node only; on Cloudflare groups x groupBytes bounds it)
  reqPerMin: 240, // requests per IP per minute
  createsPerHour: 20, // new groups per IP per hour
};

export const GID = /^[0-9a-f]{32}$/;
const TOKEN = /^[A-Za-z0-9_-]{20,64}$/;
const BLOB = /^[A-Za-z0-9_-]+$/;

export async function sha256hex(s) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s))));
  return [...d].map((x) => x.toString(16).padStart(2, '0')).join('');
}
// Constant-time comparison for equal-length hex strings (both sides are hashes we computed).
export function sameHash(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

// '/g/<gid>' -> {gid, action: 'group'}, '/g/<gid>/ops' -> 'ops', '/g/<gid>/compact' -> 'compact'
export function parseRoute(pathname) {
  const m = /^\/g\/([^/]+)(?:\/(ops|compact))?$/.exec(pathname);
  return m ? { gid: m[1], action: m[2] || 'group' } : null;
}

export function corsHeaders(origin, allowOrigin) {
  const list = String(allowOrigin || '*')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allowed = list.includes('*') ? '*' : list.includes(origin) ? origin : list[0];
  return {
    'access-control-allow-origin': allowed,
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'access-control-max-age': '86400',
    ...(allowed === '*' ? {} : { vary: 'Origin' }),
  };
}
export const API_HEADERS = {
  'content-type': 'application/json',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};

const res = (status, body) => ({ status, body });
const blobsOk = (ops, L) =>
  Array.isArray(ops) &&
  ops.length > 0 &&
  ops.length <= L.opsPerPost &&
  ops.every((x) => typeof x === 'string' && x.length <= L.opBytes && BLOB.test(x));
const size = (ops) => ops.reduce((n, x) => n + x.length, 0);

// One request against one group. `store` is a group store (store-sql.js). `quota` holds server-wide checks:
//   quota.canCreate(gid) -> null | {status, error}   (called before a new group is created)
//   quota.canGrow(bytes) -> boolean                   (total storage, may be omitted)
// All storage calls are synchronous after the hashing, so a request runs atomically on a single-threaded
// server and inside a Durable Object.
export async function handle({ method, gid, action, token, body, since }, store, L = LIMITS, quota = {}) {
  if (!GID.test(gid)) return res(400, { error: 'bad group id' });
  const tokHash = token ? await sha256hex(token) : '';

  if (action === 'group' && method === 'PUT') {
    const b = body || {};
    if (!TOKEN.test(b.readToken || '') || !TOKEN.test(b.writeToken || '')) return res(400, { error: 'bad tokens' });
    const readHash = await sha256hex(b.readToken),
      writeHash = await sha256hex(b.writeToken);
    const existing = () => {
      const g = store.get(gid);
      if (!g) return null;
      if (g.closed) return res(410, { error: 'group closed' });
      return sameHash(g.readHash, readHash) && sameHash(g.writeHash, writeHash)
        ? res(200, { ok: true, head: g.head, epoch: g.epoch })
        : res(409, { error: 'group exists' });
    };
    const found = existing();
    if (found) return found;
    const refused = (await quota.canCreate?.(gid)) || null;
    if (refused) return res(refused.status, { error: refused.error });
    const raced = existing(); // the quota check may be async; another request could have created it meanwhile
    if (raced) return raced;
    store.create(gid, { readHash, writeHash });
    return res(201, { ok: true, head: 0, epoch: 0 });
  }

  const g = store.get(gid);
  if (!g) return res(404, { error: 'no such group' });
  if (g.closed) return res(410, { error: 'group closed' });
  const canRead = sameHash(g.readHash, tokHash),
    canWrite = sameHash(g.writeHash, tokHash);

  if (action === 'ops' && method === 'GET') {
    if (!canRead) return res(403, { error: 'not allowed' });
    const from = Math.max(0, Number.parseInt(since || '0', 10) || 0);
    const rows = store.read(gid, from, L.page);
    return res(200, { ops: rows, head: g.head, more: from + rows.length < g.head, epoch: g.epoch });
  }
  if (method === 'GET' || method === 'PUT') return res(405, { error: 'method not allowed' });
  if (!canWrite) return res(403, { error: 'not allowed' });

  if (action === 'ops' && method === 'POST') {
    const ops = body?.ops;
    if (!blobsOk(ops, L)) return res(400, { error: 'bad ops' });
    const add = size(ops);
    if (g.head + ops.length > L.groupOps || g.bytes + add > L.groupBytes) return res(413, { error: 'group is full' });
    if (quota.canGrow && !quota.canGrow(add)) return res(507, { error: 'server is out of space' });
    const head = store.append(gid, ops);
    return res(200, { head, epoch: g.epoch });
  }
  if (action === 'compact' && method === 'POST') {
    const ops = body?.ops;
    if (!blobsOk(ops, L) || !Number.isInteger(body.base) || !Number.isInteger(body.epoch))
      return res(400, { error: 'bad compaction' });
    if (body.base !== g.head || body.epoch !== g.epoch)
      return res(409, { error: 'log changed, read it again', head: g.head, epoch: g.epoch });
    if (size(ops) > L.groupBytes) return res(413, { error: 'snapshot too large' });
    const epoch = store.compact(gid, ops);
    return res(200, { head: ops.length, epoch });
  }
  if (action === 'group' && method === 'DELETE') {
    store.close(gid);
    return res(200, { ok: true });
  }
  return res(405, { error: 'method not allowed' });
}

// Fixed-window counter per key with bounded memory: stale entries are swept, and when full the oldest go first.
export function createLimiter({ limit, windowMs, maxKeys = 50_000, now = () => Date.now() }) {
  const hits = new Map();
  let lastSweep = now();
  return function hit(key) {
    const t = now();
    if (t - lastSweep > windowMs) {
      for (const [k, h] of hits) if (t - h.t > windowMs) hits.delete(k);
      lastSweep = t;
    }
    let h = hits.get(key);
    if (!h || t - h.t > windowMs) {
      hits.delete(key);
      h = { t, n: 0 };
    }
    h.n += 1;
    hits.set(key, h);
    while (hits.size > maxKeys) hits.delete(hits.keys().next().value);
    return h.n > limit; // true = over the limit
  };
}
