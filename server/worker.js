// @ts-check
// Cloudflare Worker: serves the app (static assets from ../public) and the sync API on the same origin.
// Each group is one Durable Object with its own SQLite storage, so appends to a group are strictly ordered.
// A single Registry object counts groups and limits how many each IP can create. Deploy: see README.
import { DurableObject } from 'cloudflare:workers';
import { LIMITS, API_HEADERS, GID, parseRoute, corsHeaders, handle, createLimiter, sha256hex } from './protocol.js';
import { createGroupStore } from './store-sql.js';

const limitsFrom = (env) => ({
  ...LIMITS,
  groups: Number(env.MAX_GROUPS || 1000),
  groupBytes: Number(env.GROUP_BYTES || LIMITS.groupBytes),
  createsPerHour: Number(env.CREATES_PER_HOUR || LIMITS.createsPerHour),
});
const sqlDb = (ctx) => ({
  all: (q, ...p) => ctx.storage.sql.exec(q, ...p).toArray(),
  tx: (fn) => ctx.storage.transactionSync(fn),
});

// Per-isolate request limit. Best effort: Cloudflare runs many isolates. For a hard limit add a WAF rate limiting rule on /g/*.
const tooFast = createLimiter({ limit: LIMITS.reqPerMin, windowMs: 60_000 });

export class Group extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.store = createGroupStore(sqlDb(ctx));
  }
  async run(req) {
    const registry = this.env.REGISTRY.get(this.env.REGISTRY.idFromName('registry'));
    return handle(req, this.store, limitsFrom(this.env), { canCreate: () => registry.reserve(req.gid, req.ipHash) });
  }
}

export class Registry extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.db = sqlDb(ctx);
    this.db.all('CREATE TABLE IF NOT EXISTS groups (gid TEXT PRIMARY KEY, ip TEXT, at INTEGER NOT NULL)');
  }
  // null = go ahead, otherwise {status, error}. Idempotent per group id. IP hashes are forgotten after an hour.
  reserve(gid, ipHash) {
    const L = limitsFrom(this.env);
    const hourAgo = Date.now() - 3_600_000;
    this.db.all('UPDATE groups SET ip = NULL WHERE at < ? AND ip IS NOT NULL', hourAgo);
    if (this.db.all('SELECT 1 FROM groups WHERE gid = ?', gid).length) return null;
    if (this.db.all('SELECT COUNT(*) AS n FROM groups WHERE ip = ?', ipHash)[0].n >= L.createsPerHour)
      return { status: 429, error: 'too many new groups, try later' };
    if (this.db.all('SELECT COUNT(*) AS n FROM groups')[0].n >= L.groups) return { status: 503, error: 'server full' };
    this.db.all('INSERT INTO groups (gid, ip, at) VALUES (?, ?, ?)', gid, ipHash, Date.now());
    return null;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(request.headers.get('origin'), env.ALLOW_ORIGIN || '*');
    const json = (status, body, extra = {}) =>
      new Response(status === 204 ? null : JSON.stringify(body), {
        status,
        headers: { ...API_HEADERS, ...cors, ...extra },
      });

    if (request.method === 'OPTIONS') return json(204);
    if (url.pathname === '/healthz') return json(200, { ok: true });
    const route = parseRoute(url.pathname);
    if (!route) return env.ASSETS ? env.ASSETS.fetch(request) : json(404, { error: 'not found' });
    if (!GID.test(route.gid)) return json(400, { error: 'bad group id' });

    const ip = request.headers.get('cf-connecting-ip') || 'unknown';
    if (tooFast(ip)) return json(429, { error: 'slow down' }, { 'retry-after': '30' });
    let body = null;
    if (request.method === 'PUT' || request.method === 'POST') {
      if (Number(request.headers.get('content-length') || 0) > LIMITS.body) return json(413, { error: 'too large' });
      const text = await request.text();
      if (text.length > LIMITS.body) return json(413, { error: 'too large' });
      try {
        body = JSON.parse(text || '{}');
      } catch {
        return json(400, { error: 'bad json' });
      }
    }
    const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const stub = env.GROUPS.get(env.GROUPS.idFromName(route.gid));
    const out = await stub.run({
      method: request.method,
      gid: route.gid,
      action: route.action,
      token,
      body,
      since: url.searchParams.get('since'),
      ipHash: await sha256hex(`routeplot:${ip}`),
    });
    return json(out.status, out.body);
  },
};
