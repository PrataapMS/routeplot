# Deployment

The app is static files in `public/`. The sync server is optional and can run on Cloudflare or any Node host. `public/_headers` sets a strict Content-Security-Policy and other security headers; Netlify, Cloudflare Pages, Cloudflare Workers and the Node server all read it.

| Option                                | App                                | Sync server                    |
| ------------------------------------- | ---------------------------------- | ------------------------------ |
| **Cloudflare (one deploy)**           | Worker static assets               | Same Worker, Durable Objects   |
| **Netlify + Cloudflare**              | Netlify                            | Cloudflare Worker              |
| **Netlify / Cloudflare Pages + Node** | Netlify or Pages                   | `server/server.js` on any host |
| **Node only**                         | `server/server.js --static public` | same process                   |

## Cloudflare (recommended)

One Worker serves the app and the sync API on the same origin. Each group is a Durable Object with its own SQLite storage (available on the Workers Free plan), so changes to a group are strictly ordered.

```bash
npx wrangler@4 login
npm run cf:dev        # local run on http://localhost:8787
npm run cf:deploy     # deploys server/wrangler.toml
```

**Continuous deployment.** `.github/workflows/deploy.yml` deploys `main` to Cloudflare after CI passes. Add two repository secrets (_Settings → Secrets and variables → Actions_): `CLOUDFLARE_API_TOKEN` (the "Edit Cloudflare Workers" template) and `CLOUDFLARE_ACCOUNT_ID`. Without them the deploy job is skipped.

Settings are in `server/wrangler.toml` (`[vars]`): `ALLOW_ORIGIN`, `MAX_GROUPS` (default 1000), `GROUP_BYTES` (default 8 MB per group), `CREATES_PER_HOUR` (new groups per IP). Requests per IP are limited per Worker isolate, which is best effort; for a hard limit add a Cloudflare WAF rate limiting rule on `/g/*`. On the app's Settings page the sync address fills itself in when the app and server share an origin.

## Netlify

Connect the repository; `netlify.toml` publishes `public/` with no build command. Netlify cannot run the sync server (its functions have no ordered, shared storage), so deploy it to Cloudflare as above or to a Node host, and set `ALLOW_ORIGIN` there to your Netlify address, e.g. `https://routeplot.netlify.app`. Cloudflare Pages works the same way: build command empty, output directory `public`.

## Node

```bash
node server/server.js --port 8787 --data ./data [--static public]
# env: ALLOW_ORIGIN=https://your-app.example   comma-separated, default *
#      TRUST_PROXY=1                            number of reverse proxies in front (Caddy, nginx); default 0
```

- It needs **HTTPS** in production (a page served over https cannot call a plain http server). Put it behind Caddy or nginx and set `TRUST_PROXY=1`, so rate limits apply to each client instead of to the proxy.
- Data is one SQLite file (`data/routeplot.db`, WAL mode, fully synced writes). Groups saved by the earlier file-per-group server are imported on first start.
- If the server loses its data, any phone that has the group code restores the group on its next sync.

## Built-in limits

Per request 2.5 MB and 100 blobs of up to 24,000 characters. Per group 8 MB and 50,000 blobs (phones compact long before that). Per IP 240 requests a minute and 20 new groups an hour. Per server 5,000 groups and 2 GB on Node (on Cloudflare, `MAX_GROUPS` x `GROUP_BYTES`). All are in `server/protocol.js`.

See also [Development](development.md).
