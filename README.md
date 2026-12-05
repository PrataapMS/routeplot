<div align="center">

# 🧭 Routeplot

**Plan trips together. Stays, flights, trains, buses and drives in one shared, private plan.**

[![CI](https://github.com/PrataapMS/routeplot/actions/workflows/ci.yml/badge.svg)](https://github.com/PrataapMS/routeplot/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![No build step](https://img.shields.io/badge/build-none-brightgreen)
![PWA](https://img.shields.io/badge/PWA-offline--first-0f766e)
![E2EE](https://img.shields.io/badge/sync-end--to--end%20encrypted-purple)

### [▶ Try it live](https://routeplot.prataap-one.workers.dev)

</div>

Routeplot (working name) is an offline-first PWA for planning trips with family and friends. Add places to stay and journeys, see every day on one big card, browse a calendar, drop everything into your phone calendar, and share one plan through a secret group code. The sync server never sees your trip: everything is encrypted on the device first.

<table>
<tr><td align="center" width="25%"><img src="docs/screenshots/welcome.png" alt="Start" width="200"><br><sub>Start</sub></td><td align="center" width="25%"><img src="docs/screenshots/add-menu.png" alt="Add anything" width="200"><br><sub>Add anything</sub></td><td align="center" width="25%"><img src="docs/screenshots/guided-stay.png" alt="Guided, big-text input" width="200"><br><sub>Guided, big-text input</sub></td><td align="center" width="25%"><img src="docs/screenshots/paste-list.png" alt="Paste a list" width="200"><br><sub>Paste a list</sub></td></tr>
<tr><td align="center" width="25%"><img src="docs/screenshots/trip-overview.png" alt="Trip at a glance" width="200"><br><sub>Trip at a glance</sub></td><td align="center" width="25%"><img src="docs/screenshots/days.png" alt="Day by day" width="200"><br><sub>Day by day</sub></td><td align="center" width="25%"><img src="docs/screenshots/calendar.png" alt="Calendar" width="200"><br><sub>Calendar</sub></td><td align="center" width="25%"><img src="docs/screenshots/share.png" alt="Share and export" width="200"><br><sub>Share and export</sub></td></tr>
<tr><td align="center" width="25%"><img src="docs/screenshots/trips.png" alt="All your trips" width="200"><br><sub>All your trips</sub></td><td align="center" width="25%"><img src="docs/screenshots/full-form.png" alt="Full mode" width="200"><br><sub>Full mode</sub></td><td align="center" width="25%"><img src="docs/screenshots/dark.png" alt="Dark mode" width="200"><br><sub>Dark mode</sub></td></tr>
</table>

## Highlights

- 🔒 **Private by design.** AES-256-GCM with keys derived on the phone from a 160-bit group code. The server stores blobs it cannot read.
- 📴 **Works offline.** Everything saves locally first and syncs later. Installable as an app.
- 🪄 **Paste a list.** Turn `Flight BLR to BBI 25 Dec 6:30am` or `Konark to Puri by bus 28 Dec` into a plan. Rule-based, no AI, no account.
- 🗓️ **Calendar export.** `.ics` with stable IDs (re-import updates, never duplicates), reminders, time zones and Google Calendar links.
- 🧭 **Easy input.** Guided _Simple_ mode with big text, or _Full_ mode with every field on one page.
- ⚡ **No build, no runtime dependencies.** Plain ES modules in `public/`, deployed as is.

## Quick start

```bash
git clone https://github.com/PrataapMS/routeplot.git
cd routeplot
npm run serve        # app + sync server on http://localhost:8787
```

Needs Node 22.13 or newer. No install is required to run it.

## Deploy

Recommended: **Cloudflare Workers**. One Worker serves the static app and the sync API on the same origin, with each group in its own SQLite-backed Durable Object (the free plan is enough).

```bash
npx wrangler@4 login && npm run cf:deploy
```

Netlify can host the static app only. Details, Node hosting and limits: [docs/deployment.md](docs/deployment.md).

## Docs

|                                      |                                              |
| ------------------------------------ | -------------------------------------------- |
| [How it works](docs/how-it-works.md) | Group codes, encryption, merging, compaction |
| [Deployment](docs/deployment.md)     | Cloudflare, Netlify, Node, CI/CD, limits     |
| [Security](docs/security.md)         | Threat model and honest limits               |
| [Development](docs/development.md)   | Commands, project layout, place data, ideas  |

## Contributing

Run `npm run check` and `npm run format:check` before opening a pull request. `main` is protected, so changes go through a PR. Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Place data keeps its own licences (see [Development](docs/development.md#place-names)).
