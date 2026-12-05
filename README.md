<div align="center">

# 🧭 Routeplot

**Plan trips together. Stays, flights, trains, buses and drives in one shared, private plan.**

[![CI](https://github.com/PrataapMS/routeplot/actions/workflows/ci.yml/badge.svg)](https://github.com/PrataapMS/routeplot/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![No build step](https://img.shields.io/badge/build-none-brightgreen)
![Dependencies](https://img.shields.io/badge/runtime%20deps-0-brightgreen)
![PWA](https://img.shields.io/badge/PWA-offline--first-0f766e)
![E2EE](https://img.shields.io/badge/sync-end--to--end%20encrypted-purple)

### [▶ Try it live](https://routeplot.prataap-one.workers.dev)

</div>

---

Routeplot (working name) is an offline-first PWA for planning trips with family and friends. Add places to stay and journeys, see every day on one big card, browse a calendar, drop everything into your phone calendar, and share one plan through a secret group code. The sync server never sees your trip: everything is encrypted on the device first.

## Why it is different

|                                      |                                                                                                                      |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| 🔒 **Private by design**             | AES-256-GCM, keys derived on the phone from a 160-bit group code. The server stores blobs it cannot read.            |
| 📴 **Works offline**                 | Everything saves locally first. Edits made on a plane sync when you land.                                            |
| 🪄 **Paste a list**                  | Turn `Flight BLR to BBI 25 Dec 6:30am` or `Konark to Puri by bus 28 Dec` into a plan. Rule-based, no AI, no account. |
| 🗓️ **Calendar export**               | `.ics` with stable IDs (re-import updates, never duplicates), reminders, time zones and Google Calendar links.       |
| ⚡ **Zero build, zero runtime deps** | Plain ES modules in `public/`. That folder is exactly what gets deployed.                                            |
| 🌍 **Offline place lookup**          | Cities, airports and Indian railway stations recognised on the device.                                               |

## How sync works

```mermaid
flowchart LR
  A[Phone A<br/>edits offline] -- encrypted change --> S[(Sync server<br/>Cloudflare Durable Object<br/>or Node + SQLite)]
  S -- encrypted blobs --> B[Phone B<br/>decrypts and merges]
  C{{Group code<br/>never leaves phones}} -.-> A
  C -.-> B
```

Changes are per-field and stamped with a hybrid logical clock, so merges are deterministic and replays are harmless. Details are under [Sharing and sync](#sharing-and-sync).

## Quick start

```bash
git clone https://github.com/PrataapMS/routeplot.git
cd routeplot
npm run serve        # app + sync server on http://localhost:8787
```

Needs Node 22.13 or newer. No install is required to run it; `npm install` only adds dev tools (ESLint, Prettier, TypeScript).

## Deploy in one command

The recommended target is **Cloudflare Workers**: one Worker serves the static app and the sync API on the same origin, with each group in its own SQLite-backed Durable Object (free plan is enough). Netlify cannot host the sync server, so it only suits the static app. See [Deploying](#deploying).

```bash
npx wrangler@4 login && npm run cf:deploy
```

## Develop

```bash
npm run serve        # app + sync server on http://localhost:8787
npm test             # unit and integration tests (Node only, no install needed)
npm install          # dev tools only: ESLint, Prettier, TypeScript (nothing is shipped)
npm run check        # lint + typecheck + tests, as CI runs them
npm run e2e          # two-phone browser test (needs python3 + playwright)
```

Node 22.13 or newer (the server uses the built-in `node:sqlite`). There is no build step: the app is plain ES modules in `public/`, and that folder is exactly what gets published.

## What is in it

- **Trips, stays and journeys.** A journey has a mode (flight, train, bus, car, other), from, to, dates and times, and mode-specific details (airline and flight number, train number, booking reference, seat).
- **Days view.** One big card per day. Overnight journeys show on both days. Today is highlighted.
- **Calendar view.** Month grid, tap a day to see or add.
- **Easy input.** _Simple_ mode asks one group of questions at a time with big text. _Full_ mode shows everything on one page. Dates and times use the phone's own pickers. Journeys pre-fill from your stays: leaving Puri on the 28th, arriving at Konark.
- **Paste a list.** Turn lines like `Puri 25-28 Dec`, `Flight BLR to BBI 25 Dec 6:30am` or `Konark to Puri by bus 28 Dec` into a plan. Rule-based, about 150 lines, no AI. A preview shows what was understood and lets you fix missing dates before anything is added.
- **Calendar export.** `.ics` built on the device with stable event IDs (re-importing updates instead of duplicating), optional reminders, optional time zones for international flights, plus a Google Calendar link per item.
- **Share.** Day-by-day text for WhatsApp, print or PDF, and a list format that "Paste a list" can read back.
- **Trash and backup.** Deletes go to the trash and can be undone. Backup and restore as a JSON file.

## Sharing and sync

Everything is saved on the phone first. Sharing is optional.

1. Someone taps **Create a new family group**. The app makes a code of 160 random bits (32 characters).
2. Everyone else taps **Join with a code**, or opens the invite link.
3. Each change is encrypted on the phone and sent to the sync server. Other phones fetch and decrypt it.

How the keys work (`public/js/crypto.js`):

```
code (edit access) --HKDF--> view secret --HKDF--> group id, AES-256-GCM key, read token
code               --HKDF--> write token
```

The server stores the group id, SHA-256 hashes of the two tokens, and a list of encrypted blobs. It never receives the code or the key. The invite link keeps the code after the `#`, which browsers never send to a server.

Merging: every change sets fields on an item, stamped with a hybrid logical clock. For each field the later stamp wins. Applying the same change twice does nothing, so a retry or a duplicate is harmless. Deleting is a flag, so deletes sync and can be undone.

Changes from far in the future are held back: a stamp more than 24 hours ahead of the phone's clock waits until the clock catches up, so one phone with a wrong date cannot freeze everyone's clock or make its edits win forever. Every value is checked against one schema (`public/js/schema.js`) before it is stored, whether it was typed, synced or restored from a backup. Fields and item types written by a newer version of the app are kept (size-limited), so an older phone never erases them.

**Compaction.** The server keeps a log of encrypted changes. Once it grows past a few hundred entries, a phone that is fully up to date replaces it with an encrypted snapshot of the current state. The server only accepts this if nothing was added since that phone last read the log, so a snapshot can never drop a change. Other phones notice the new "epoch" and read the snapshot from the start. A group that hits its size limit compacts itself automatically.

**Changing the code.** _Settings → Change group code_ makes a new code, moves everything to a new group and closes the old one. Anyone who only has the old code loses access (the server answers "closed" and the old group cannot be re-created). Use it to remove someone from the group. Everyone who should stay needs the new code.

## Deploying

The app is static files in `public/`. The sync server is optional and can run on Cloudflare or any Node host. `public/_headers` sets a strict Content-Security-Policy and other security headers; Netlify, Cloudflare Pages, Cloudflare Workers and the Node server all read it.

| Option                                | App                                | Sync server                    |
| ------------------------------------- | ---------------------------------- | ------------------------------ |
| **Cloudflare (one deploy)**           | Worker static assets               | Same Worker, Durable Objects   |
| **Netlify + Cloudflare**              | Netlify                            | Cloudflare Worker              |
| **Netlify / Cloudflare Pages + Node** | Netlify or Pages                   | `server/server.js` on any host |
| **Node only**                         | `server/server.js --static public` | same process                   |

### Cloudflare (recommended)

One Worker serves the app and the sync API on the same origin. Each group is a Durable Object with its own SQLite storage (available on the Workers Free plan), so changes to a group are strictly ordered.

```bash
npx wrangler@4 login
npm run cf:dev        # local run on http://localhost:8787
npm run cf:deploy     # deploys server/wrangler.toml
```

**Continuous deployment.** `.github/workflows/deploy.yml` deploys `main` to Cloudflare after CI passes. Add two repository secrets (_Settings → Secrets and variables → Actions_): `CLOUDFLARE_API_TOKEN` (the "Edit Cloudflare Workers" template) and `CLOUDFLARE_ACCOUNT_ID`. Without them the deploy job is skipped.

Settings are in `server/wrangler.toml` (`[vars]`): `ALLOW_ORIGIN`, `MAX_GROUPS` (default 1000), `GROUP_BYTES` (default 8 MB per group), `CREATES_PER_HOUR` (new groups per IP). Requests per IP are limited per Worker isolate, which is best effort; for a hard limit add a Cloudflare WAF rate limiting rule on `/g/*`. On the app's Settings page the sync address fills itself in when the app and server share an origin.

### Netlify

Connect the repository; `netlify.toml` publishes `public/` with no build command. Netlify cannot run the sync server (its functions have no ordered, shared storage), so deploy it to Cloudflare as above or to a Node host, and set `ALLOW_ORIGIN` there to your Netlify address, e.g. `https://routeplot.netlify.app`. Cloudflare Pages works the same way: build command empty, output directory `public`.

### Node

```bash
node server/server.js --port 8787 --data ./data [--static public]
# env: ALLOW_ORIGIN=https://your-app.example   comma-separated, default *
#      TRUST_PROXY=1                            number of reverse proxies in front (Caddy, nginx); default 0
```

- It needs **HTTPS** in production (a page served over https cannot call a plain http server). Put it behind Caddy or nginx and set `TRUST_PROXY=1`, so rate limits apply to each client instead of to the proxy.
- Data is one SQLite file (`data/routeplot.db`, WAL mode, fully synced writes). Groups saved by the earlier file-per-group server are imported on first start.
- If the server loses its data, any phone that has the group code restores the group on its next sync.

### Built-in limits

Per request 2.5 MB and 100 blobs of up to 24,000 characters. Per group 8 MB and 50,000 blobs (phones compact long before that). Per IP 240 requests a minute and 20 new groups an hour. Per server 5,000 groups and 2 GB on Node (on Cloudflare, `MAX_GROUPS` x `GROUP_BYTES`). All are in `server/protocol.js`.

## Security

- Content is end-to-end encrypted (AES-256-GCM, keys from HKDF). The server holds only token hashes and blobs it cannot read; a blob changed by the server fails to decrypt and is skipped.
- Nothing typed is ever inserted as HTML (`h()` in `public/js/ui.js` adds text nodes only), and the CSP allows scripts and styles only from the app's own origin.
- An invite link carries a server address. When it points somewhere other than the app's own server, the app names that server and asks before joining.
- Every synced or restored value goes through the schema; future-dated stamps are held back (see above).
- The debugging hook `window.__rp` exists only on `localhost`.

## Honest limits

- **Tested in Chromium only** (headless, phone-sized). Not tested on real iPhones or Safari. Check install, the date and time pickers and sharing on a real iPhone before relying on it.
- Anyone with the group code can read and edit. To remove someone, change the group code (everyone else needs the new one).
- The server can see group ids, how many changes there are, their sizes and timing, and IP addresses. It can delete or withhold data. It cannot read or alter the contents without the phones noticing (tampered blobs fail to decrypt and are skipped).
- The group code is stored on each phone in plain local storage. Whoever can open the phone's browser data can read it.
- Calendar times have no time zone unless you set one, so they show at the same clock time wherever the phone is. Set zones on international flights.
- A calendar file is a snapshot. It does not update by itself (a live feed would break the encryption).
- Data is kept in `localStorage`. That is fine for trips, but move it to IndexedDB if you add photos or documents.

## Ideas for later

QR code for the invite, view-only codes (the key chain already supports them), more than one group per phone, per-person notes, expenses, importing booking emails.

## Place names

Places are recognised offline from `public/places/places.json`, built with `node scripts/build-places.mjs <folder with the downloaded files>` from:

- [GeoNames](https://www.geonames.org/) cities, CC BY 4.0
- [OpenFlights](https://openflights.org/data) airports, ODbL
- [DataMeet](https://github.com/datameet/railways) Indian railway stations, ODbL

When _Settings → Look up unknown places online_ is on (the default) and the offline list has no match, the typed place name is sent to [photon.komoot.io](https://photon.komoot.io) (OpenStreetMap data). Nothing else is sent. Turn it off to keep every name on the phone.

## Files

```
public/                                        everything that is published
  index.html  manifest.webmanifest  sw.js      app shell, install, offline
  _headers                                     security headers (CSP) for every host
  css/app.css                                  styles (light, dark, print)
  js/  schema store dates transport selectors  data model, validation and read helpers
       quickplan itinerary places ics share    list parser, place lookup, calendar export, text
       crypto sync                             group code, encryption, sync client
       ui forms quickplanui views settings app screens
server/
  protocol.js                                  sync protocol and limits (shared)
  store-sql.js                                 group storage on SQLite (shared)
  server.js                                    Node server
  worker.js  wrangler.toml                     Cloudflare Worker and Durable Objects
scripts/build-places.mjs                       builds the offline place list
test/                                          unit, integration and browser tests
netlify.toml  eslint.config.js  tsconfig.json  .github/workflows/  (ci.yml, deploy.yml)
```

## Contributing

Run `npm run check` (lint, typecheck, tests) and `npm run format:check` before opening a pull request. CI runs the same.

## License

[MIT](LICENSE). Place data keeps its own licences (see [Place names](#place-names)).
