import { createStore } from './store.js';
import { createSync } from './sync.js';
import { toast } from './ui.js';
import { homeView, tripView } from './views.js';
import { settingsView } from './settings.js';
import { APP_NAME } from './config.js';

const store = createStore({ storage: window.localStorage });
const ctx = {
  store,
  sync: null,
  pendingJoin: null,
  go: (hash) => {
    if (location.hash === hash) render();
    else location.hash = hash;
  },
  rerender: (opts) => rerender(opts),
  applyMode: () => document.body.classList.toggle('simple', store.settings().mode === 'simple'),
};
ctx.sync = createSync(store, { onStatus: () => rerender() });

const app = document.getElementById('app');
let lastRoute = '',
  pending = false,
  raf = 0,
  animNext = false;

function route() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, query = ''] = raw.split('?');
  const parts = path.split('/').filter(Boolean);
  return { parts, params: new URLSearchParams(query), key: path };
}
function render() {
  const { parts, params, key } = route();
  // pages fade in when you arrive or switch tabs, not on every background refresh (sync, edits)
  const same = key === lastRoute;
  ctx.animating = !same || animNext;
  animNext = false;
  app.classList.toggle('enter', ctx.animating);
  let view;
  if (parts[0] === 'trip' && parts[1]) view = tripView(ctx, parts[1]);
  else if (parts[0] === 'settings') view = settingsView(ctx);
  else if (parts[0] === 'join' && parts[1]) {
    const code = decodeURIComponent(parts[1]);
    if (!store.settings().groupCode) ctx.pendingJoin = { code, server: params.get('s') || '' };
    else
      toast(
        'This phone is already sharing trips with a group. Stop sharing in Settings first if you want to join a different one.',
        { ms: 8000 },
      );
    history.replaceState(null, '', '#/settings');
    return render();
  } else view = homeView(ctx);
  const y = window.scrollY;
  app.replaceChildren(view);
  document.title = parts[0] === 'trip' ? `${store.get(parts[1])?.name || 'Trip'} · ${APP_NAME}` : APP_NAME;
  window.scrollTo(0, same ? y : 0);
  lastRoute = key;
}
function typing() {
  const a = document.activeElement;
  return a && app.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
}
function rerender(opts) {
  if (opts?.animate) animNext = true;
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    if (typing()) {
      pending = true;
      return;
    }
    render();
  });
}
document.addEventListener('focusout', () => {
  if (pending)
    setTimeout(() => {
      if (!typing()) {
        pending = false;
        render();
      }
    }, 50);
});
window.addEventListener('hashchange', render);
store.subscribe(rerender);
window.addEventListener('pagehide', () => store.flush());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) store.flush();
});

ctx.applyMode();
render();
ctx.sync.resume().catch(() => {});
if ('serviceWorker' in navigator && location.protocol.startsWith('http'))
  navigator.serviceWorker.register('./sw.js').catch(() => {});
if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) window.__rp = { store, ctx }; // debugging and browser tests, never in production
