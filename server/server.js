// @ts-check
// Node sync server. No dependencies: node:http and node:sqlite (Node 22.13+). It stores encrypted blobs and cannot read them.
//   node server/server.js [--port 8787] [--data ./data] [--static public]
// env: PORT, ALLOW_ORIGIN (comma-separated origins, default *), TRUST_PROXY (number of reverse proxies in front, default 0)
// The protocol itself lives in protocol.js and is shared with the Cloudflare Worker (worker.js).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIMITS, API_HEADERS, parseRoute, corsHeaders, handle, createLimiter } from './protocol.js';
import { createGroupStore } from './store-sql.js';

// node:sqlite still prints an ExperimentalWarning on some Node versions; it is stable enough for this use.
const emitWarning = process.emitWarning;
process.emitWarning = (w, ...a) =>
  /SQLite/.test(String(w?.message || w)) ? undefined : emitWarning.call(process, w, ...a);
const { DatabaseSync } = await import('node:sqlite');
process.emitWarning = emitWarning;

function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 2000;');
  let depth = 0;
  return {
    raw: db,
    all: (sql, ...p) => db.prepare(sql).all(...p),
    tx(fn) {
      if (depth) return fn();
      depth += 1;
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      } finally {
        depth -= 1;
      }
    },
  };
}

// One-time import of groups saved by the earlier file-per-group server (<gid>.ndjson). A half-written last line is ignored.
function importLegacy(dir, db, store) {
  for (const name of fs.readdirSync(dir)) {
    const m = /^([0-9a-f]{32})\.ndjson$/.exec(name);
    if (!m) continue;
    const file = path.join(dir, name);
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const parse = (l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    };
    const meta = parse(lines[0]);
    if (meta?.readHash && meta?.writeHash && !store.get(m[1])) {
      const blobs = lines
        .slice(1)
        .map(parse)
        .filter((x) => typeof x?.b === 'string')
        .map((x) => x.b);
      db.tx(() => {
        store.create(m[1], meta);
        if (blobs.length) store.append(m[1], blobs);
      });
    }
    fs.renameSync(file, `${file}.imported`);
  }
}

// Netlify/Cloudflare-style _headers file, so local serving sends the same security headers as production.
function loadHeaderRules(dir) {
  const file = path.join(dir, '_headers');
  if (!fs.existsSync(file)) return [];
  const rules = [];
  let cur = null;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line)) rules.push((cur = { pattern: line.trim(), headers: {} }));
    else if (cur) {
      const i = line.indexOf(':');
      if (i > 0) cur.headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
  }
  return rules;
}
const matches = (pattern, p) => (pattern.endsWith('*') ? p.startsWith(pattern.slice(0, -1)) : p === pattern);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

export function createServer({
  dataDir = './data',
  staticDir = null,
  allowOrigin = '*',
  trustProxy = 0,
  limits = {},
} = {}) {
  const L = { ...LIMITS, ...limits };
  fs.mkdirSync(dataDir, { recursive: true });
  const db = openDb(path.join(dataDir, 'routeplot.db'));
  const store = createGroupStore(db);
  importLegacy(dataDir, db, store);
  const tooFast = createLimiter({ limit: L.reqPerMin, windowMs: 60_000 });
  const tooManyCreates = createLimiter({ limit: L.createsPerHour, windowMs: 3_600_000 });
  const headerRules = staticDir ? loadHeaderRules(staticDir) : [];

  // Behind N proxies, the client is the Nth address from the right of X-Forwarded-For. Never trust it otherwise.
  function clientIp(req) {
    const direct = req.socket.remoteAddress || 'unknown';
    if (!trustProxy) return direct;
    const chain = String(req.headers['x-forwarded-for'] || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    return chain[chain.length - trustProxy] || chain[0] || direct;
  }
  const send = (req, res, status, body, extra = {}) => {
    res.writeHead(status, { ...API_HEADERS, ...corsHeaders(req.headers.origin, allowOrigin), ...extra });
    res.end(status === 204 ? undefined : JSON.stringify(body));
  };
  const readBody = (req) =>
    new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > L.body) {
          reject(Object.assign(new Error('too large'), { code: 413 }));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}'));
        } catch {
          reject(Object.assign(new Error('bad json'), { code: 400 }));
        }
      });
      req.on('error', reject);
    });

  function serveStatic(req, res, pathname) {
    let rel;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      rel = '/';
    }
    if (rel.endsWith('/')) rel += 'index.html';
    const root = path.resolve(staticDir);
    const file = path.resolve(root, '.' + rel);
    const hidden = path
      .relative(root, file)
      .split(path.sep)
      .some((part) => part.startsWith('.') || part === '_headers');
    if (!file.startsWith(root + path.sep) || hidden || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('Not found');
    }
    const headers = {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-cache',
    };
    for (const r of headerRules)
      if (matches(r.pattern, rel) || (rel === '/index.html' && matches(r.pattern, '/')))
        Object.assign(headers, r.headers);
    res.writeHead(200, headers);
    fs.createReadStream(file).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === 'OPTIONS') return send(req, res, 204);
      const url = new URL(req.url, 'http://x');
      const route = parseRoute(url.pathname);
      if (!route) {
        if (url.pathname === '/healthz') return send(req, res, 200, { ok: true });
        if (staticDir && (req.method === 'GET' || req.method === 'HEAD')) return serveStatic(req, res, url.pathname);
        return send(req, res, 404, { error: 'not found' });
      }
      const ip = clientIp(req);
      if (tooFast(ip)) return send(req, res, 429, { error: 'slow down' }, { 'retry-after': '30' });
      const body = ['PUT', 'POST'].includes(req.method) ? await readBody(req) : null;
      const quota = {
        canCreate() {
          if (tooManyCreates(ip)) return { status: 429, error: 'too many new groups, try later' };
          const t = store.totals();
          if (t.groups >= L.groups || t.bytes >= L.totalBytes) return { status: 503, error: 'server full' };
          return null;
        },
        canGrow: (n) => store.totals().bytes + n <= L.totalBytes,
      };
      const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const out = await handle(
        { method: req.method, gid: route.gid, action: route.action, token, body, since: url.searchParams.get('since') },
        store,
        L,
        quota,
      );
      return send(req, res, out.status, out.body);
    } catch (e) {
      if (!res.headersSent)
        send(req, res, e.code === 413 || e.code === 400 ? e.code : 500, { error: e.code ? e.message : 'server error' });
      if (!e.code) console.error(e);
    }
  });
  server.on('close', () => {
    try {
      db.raw.close();
    } catch {
      /* already closed */
    }
  });
  /** @type {any} */ (server).store = store; // for tests and admin scripts
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (n, d) => {
    const i = process.argv.indexOf('--' + n);
    return i > -1 ? process.argv[i + 1] : d;
  };
  const port = +arg('port', process.env.PORT || 8787);
  const staticDir = arg('static', null);
  createServer({
    dataDir: arg('data', process.env.DATA_DIR || './data'),
    staticDir: staticDir && path.resolve(staticDir),
    allowOrigin: process.env.ALLOW_ORIGIN || '*',
    trustProxy: Number(process.env.TRUST_PROXY || 0),
  }).listen(port, () => console.log(`Routeplot sync server on :${port}${staticDir ? ' (also serving the app)' : ''}`));
}
