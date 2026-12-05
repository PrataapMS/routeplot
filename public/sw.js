// Offline shell. Same-origin files are served from cache and refreshed in the background.
// Sync calls (/g/...) and anything that is not a GET always go straight to the network.
const CACHE = 'routeplot-v7'; // bump when files are removed or renamed (test/shell.test.js checks the list below)
const SHELL = [
  './',
  'index.html',
  'manifest.webmanifest',
  'css/app.css',
  'icons/icon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'js/app.js',
  'js/config.js',
  'js/dates.js',
  'js/transport.js',
  'js/schema.js',
  'js/store.js',
  'js/selectors.js',
  'js/quickplan.js',
  'js/places.js',
  'places/places.json',
  'js/itinerary.js',
  'js/ics.js',
  'js/share.js',
  'js/crypto.js',
  'js/sync.js',
  'js/ui.js',
  'js/fx.js',
  'js/theme.js',
  'js/forms.js',
  'js/quickplanui.js',
  'js/views.js',
  'js/settings.js'
];
self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) => c.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
self.addEventListener('fetch', (e) => {
  const req = e.request,
    url = new URL(req.url);
  if (
    req.method !== 'GET' ||
    url.origin !== location.origin ||
    url.pathname.startsWith('/g/') ||
    url.pathname === '/healthz'
  )
    return;
  e.respondWith(
    caches.open(CACHE).then(async (c) => {
      const hit = await c.match(req, { ignoreSearch: true });
      const net = fetch(req)
        .then((r) => {
          if (r.ok) c.put(req, r.clone());
          return r;
        })
        .catch(() => null);
      return hit || (await net) || (req.mode === 'navigate' ? c.match('index.html') : Response.error());
    }),
  );
});
