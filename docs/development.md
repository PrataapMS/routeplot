# Development

```bash
npm run serve        # app + sync server on http://localhost:8787
npm test             # unit and integration tests (Node only, no install needed)
npm install          # dev tools only: ESLint, Prettier, TypeScript (nothing is shipped)
npm run check        # lint + typecheck + tests, as CI runs them
npm run format:check # Prettier
npm run e2e          # two-phone browser test (needs python3 + playwright)
```

Node 22.13 or newer (the server uses the built-in `node:sqlite`). There is no build step: the app is plain ES modules in `public/`, and that folder is exactly what gets published.

The app name lives in one place: `public/js/config.js` (`APP_NAME`), plus `public/manifest.webmanifest` and `public/index.html`. It has not been checked for trademarks.

## Features in detail

- **Trips, stays and journeys.** A journey has a mode (flight, train, bus, car, other), from, to, dates and times, and mode-specific details (airline and flight number, train number, booking reference, seat).
- **Days view.** One big card per day. Overnight journeys show on both days. Today is highlighted.
- **Calendar view.** Month grid, tap a day to see or add.
- **Easy input.** _Simple_ mode asks one group of questions at a time with big text. _Full_ mode shows everything on one page. Dates and times use the phone's own pickers. Journeys pre-fill from your stays: leaving Puri on the 28th, arriving at Konark.
- **Paste a list.** Turn lines like `Puri 25-28 Dec`, `Flight BLR to BBI 25 Dec 6:30am` or `Konark to Puri by bus 28 Dec` into a plan. Rule-based, about 150 lines, no AI. A preview shows what was understood and lets you fix missing dates before anything is added.
- **Calendar export.** `.ics` built on the device with stable event IDs (re-importing updates instead of duplicating), optional reminders, optional time zones for international flights, plus a Google Calendar link per item.
- **Share.** Day-by-day text for WhatsApp, print or PDF, and a list format that "Paste a list" can read back.
- **Trash and backup.** Deletes go to the trash and can be undone. Backup and restore as a JSON file.

## Place names

Places are recognised offline from `public/places/places.json`, built with `node scripts/build-places.mjs <folder with the downloaded files>` from:

- [GeoNames](https://www.geonames.org/) cities, CC BY 4.0
- [OpenFlights](https://openflights.org/data) airports, ODbL
- [DataMeet](https://github.com/datameet/railways) Indian railway stations, ODbL

When _Settings → Look up unknown places online_ is on (the default) and the offline list has no match, the typed place name is sent to [photon.komoot.io](https://photon.komoot.io) (OpenStreetMap data). Nothing else is sent. Turn it off to keep every name on the phone.

## Project layout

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

## Ideas for later

QR code for the invite, view-only codes (the key chain already supports them), more than one group per phone, per-person notes, expenses, importing booking emails.
