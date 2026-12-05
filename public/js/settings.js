import { getTheme, setTheme, THEMES } from './fx.js';
import { h, openSheet, confirmSheet, toast, copyText, download } from './ui.js';
import { APP_NAME, DEFAULT_SYNC_URL } from './config.js';
import { newGroupCode, decodeCode, encodeCode } from './crypto.js';
import { trips, TRIP_ORDERS } from './selectors.js';
import { topbar } from './views.js';
import { rangeLabel } from './dates.js';
import { modeOf, legRoute } from './transport.js';

const pretty = (code) => {
  const b = decodeCode(code);
  return b ? encodeCode(b) : String(code || '');
};

function codeSheet(ctx, code, { fresh = false } = {}) {
  const s = ctx.store.settings();
  const link = `${location.origin}${location.pathname}#/join/${code}?s=${encodeURIComponent(s.syncUrl)}`;
  const sheet = openSheet({
    title: fresh ? 'Your group is ready' : 'Group code',
    content: h(
      'div',
      {},
      fresh &&
        h(
          'p',
          { class: 'big' },
          'Give this code to the people you travel with. They tap “Join with a code” and type it in, or you can send them the invite link.',
        ),
      h(
        'div',
        { class: 'codebox', 'aria-label': 'Group code' },
        pretty(code)
          .split('-')
          .reduce((rows, g, i) => {
            (rows[i >> 2] ||= []).push(g);
            return rows;
          }, [])
          .map((r) => h('div', {}, r.join('-'))),
      ),
      h(
        'div',
        { class: 'warn' },
        'Treat it like a house key. Anyone who has it can see and change your trips, and nobody can recover it for you. Write it down somewhere safe.',
      ),
      h(
        'div',
        { class: 'row', style: 'margin-top:12px' },
        h(
          'button',
          {
            class: 'btn primary',
            onclick: async () => toast((await copyText(pretty(code))) ? 'Code copied' : 'Could not copy'),
          },
          'Copy code',
        ),
        h(
          'button',
          {
            class: 'btn',
            onclick: async () => toast((await copyText(link)) ? 'Invite link copied' : 'Could not copy'),
          },
          'Copy invite link',
        ),
        navigator.share &&
          h(
            'button',
            {
              class: 'btn',
              onclick: () =>
                navigator
                  .share({ title: `Join my trips on ${APP_NAME}`, text: `Join my trips on ${APP_NAME}:`, url: link })
                  .catch(() => {}),
            },
            'Share link',
          ),
      ),
    ),
  });
  return sheet;
}

export function settingsView(ctx) {
  const { store, sync } = ctx;
  const s = store.settings();
  const connected = !!s.groupCode;
  const page = h('div', { class: 'page' }, topbar(ctx, { title: 'Settings', back: '#/' }));

  // display mode
  page.append(
    h(
      'div',
      { class: 'card' },
      h('h3', {}, 'How it looks'),
      h(
        'p',
        { class: 'muted' },
        'Simple shows bigger text and asks one question at a time. Full shows more options on each screen. This only changes this phone.',
      ),
      h(
        'div',
        { class: 'seg', role: 'group', 'aria-label': 'Display mode' },
        [
          ['simple', 'Simple (big and easy)'],
          ['full', 'Full (more options)'],
        ].map(([k, label]) =>
          h(
            'button',
            {
              'aria-pressed': String(s.mode === k),
              onclick: () => {
                store.setSettings({ mode: k });
                ctx.applyMode();
                ctx.rerender();
              },
            },
            label,
          ),
        ),
      ),
    ),
  );

  page.append(
    h(
      'div',
      { class: 'card' },
      h('h3', {}, 'Colours'),
      h('p', { class: 'muted' }, 'Auto follows your phone. Light and dark stay as you set them.'),
      h(
        'div',
        { class: 'seg', role: 'group', 'aria-label': 'Colour theme' },
        THEMES.map(([k, label, icon]) =>
          h(
            'button',
            {
              'aria-pressed': String(getTheme() === k),
              onclick: () => {
                setTheme(k);
                ctx.rerender();
              },
            },
            `${icon} ${label}`,
          ),
        ),
      ),
    ),
  );

  // sharing
  const share = h('div', { class: 'card' }, h('h3', {}, '👨‍👩‍👧 Share with family'));
  const err = h('div', { class: 'errmsg', role: 'alert' });
  if (connected) {
    const st = sync.status();
    share.append(
      h(
        'p',
        { class: 'big' },
        st.state === 'error'
          ? `Problem: ${st.message}`
          : st.state === 'offline'
            ? 'Offline. Changes are saved and will go out when you are back online.'
            : st.last
              ? `Up to date (${new Date(st.last).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })})`
              : 'Connecting…',
      ),
      h(
        'p',
        { class: 'muted small' },
        `Server: ${s.syncUrl}. Everything is scrambled on your phone before it is sent, so the server only holds data it cannot read.`,
      ),
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'btn primary', onclick: () => codeSheet(ctx, s.groupCode) }, 'Show group code'),
        h(
          'button',
          {
            class: 'btn',
            onclick: async () => {
              await sync.syncNow();
              ctx.rerender();
            },
          },
          'Sync now',
        ),
        h(
          'button',
          {
            class: 'btn ghost',
            onclick: async () => {
              if (
                !(await confirmSheet({
                  title: 'Change the group code?',
                  message:
                    'This makes a new code, moves all trips to it and closes the old group. Anyone with only the old code loses access, so use it when someone should no longer see your trips. Everyone who should stay needs the new code.',
                  yes: 'Change code',
                  danger: true,
                }))
              )
                return;
              try {
                const { code, closedOld } = await sync.rotate();
                ctx.rerender();
                codeSheet(ctx, code, { fresh: true });
                if (!closedOld)
                  toast(
                    'New code is ready, but the old group could not be closed yet. Try again later from a phone with the old code.',
                    { ms: 8000 },
                  );
              } catch (e) {
                toast(e.message || 'Could not change the code');
              }
            },
          },
          'Change group code',
        ),
        h(
          'button',
          {
            class: 'btn danger ghost',
            onclick: async () => {
              if (
                !(await confirmSheet({
                  title: 'Stop sharing?',
                  message:
                    'Your trips stay on this phone, but it will stop sending and receiving changes. You can join again later with the code.',
                  yes: 'Stop sharing',
                  danger: true,
                }))
              )
                return;
              sync.disconnect();
              ctx.rerender();
            },
          },
          'Stop sharing',
        ),
      ),
    );
  } else {
    const pj = ctx.pendingJoin;
    const url = h('input', {
      type: 'url',
      placeholder: 'https://your-sync-server.example',
      value: pj?.server || s.syncUrl || DEFAULT_SYNC_URL,
      'aria-label': 'Sync server address',
      autocapitalize: 'off',
      autocomplete: 'off',
    });
    const code = h('input', {
      type: 'text',
      placeholder: 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX',
      value: pj?.code ? pretty(pj.code) : '',
      'aria-label': 'Group code',
      autocapitalize: 'characters',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    if (!url.value && location.protocol.startsWith('http'))
      fetch(`${location.origin}/healthz`)
        .then((r) => r.ok && r.json())
        .then((j) => {
          if (j?.ok && !url.value) url.value = location.origin;
        })
        .catch(() => {});
    const run = async (mode) => {
      err.textContent = '';
      try {
        let c = code.value;
        if (mode === 'create') c = newGroupCode();
        else if (!decodeCode(c))
          throw new Error('That does not look like a group code. It has 32 letters and numbers.');
        else {
          // An invite link can point at any server. Say which one, unless it is the server this app came from.
          let host = url.value;
          try {
            host = new URL(url.value).host;
          } catch {
            /* checked by connect */
          }
          const fromLink = !!pj?.server && url.value.trim() === pj.server.trim() && host !== location.host;
          const n = trips(store).length;
          const message = [
            fromLink &&
              `This invite uses the sync server ${host}. Only join if you know and trust the person who sent it.`,
            n &&
              `This phone already has ${n} trip${n === 1 ? '' : 's'}. They will be added to the group so everyone in it sees them. Nothing is replaced.`,
          ]
            .filter(Boolean)
            .join(' ');
          if (
            message &&
            !(await confirmSheet({
              title: n ? 'Add your trips to the group?' : 'Join this group?',
              message,
              yes: 'Join group',
            }))
          )
            return;
        }
        await sync.connect({ serverUrl: url.value, code: c, mode });
        ctx.pendingJoin = null;
        ctx.rerender();
        if (mode === 'create') codeSheet(ctx, c, { fresh: true });
        else toast('Joined the group');
      } catch (e) {
        err.textContent = e.message || 'Something went wrong.';
      }
    };
    share.append(
      h(
        'p',
        { class: 'muted' },
        'One person creates a group and shares the code. Everyone else joins with it. All phones then show the same trips.',
      ),
      h(
        'div',
        { class: 'field' },
        h('label', {}, 'Sync server address'),
        url,
        h(
          'div',
          { class: 'hint' },
          'The server that holds your scrambled data. Whoever set up this app gives you this address.',
        ),
      ),
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'btn primary', onclick: () => run('create') }, 'Create a new family group'),
      ),
      h('hr', { style: 'border:0;border-top:1px solid var(--line);margin:16px 0' }),
      h('div', { class: 'field' }, h('label', {}, 'Already have a code?'), code),
      h('button', { class: 'btn', onclick: () => run('join') }, 'Join with this code'),
      err,
    );
  }
  page.append(share);

  // trip list order
  page.append(
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '🗂 Trip list order'),
      h(
        'div',
        { class: 'field' },
        h(
          'select',
          { 'aria-label': 'Trip list order', onchange: (e) => store.setSettings({ tripOrder: e.target.value }) },
          Object.entries(TRIP_ORDERS).map(([k, label]) =>
            h('option', { value: k, selected: (s.tripOrder || 'upcoming') === k }, label),
          ),
        ),
      ),
    ),
  );

  // place lookup privacy
  page.append(
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '📍 Place names'),
      h(
        'label',
        { class: 'switch' },
        h('input', {
          type: 'checkbox',
          checked: s.onlinePlaces !== false,
          onchange: (e) => store.setSettings({ onlinePlaces: e.target.checked }),
        }),
        h('span', {}, 'Look up unknown places online'),
      ),
      h(
        'p',
        { class: 'muted small' },
        'Place names the built-in list does not know (temples, small villages) are sent to photon.komoot.io (OpenStreetMap data) as you type. Nothing else is sent. Turn off to keep every name on this phone.',
      ),
    ),
  );

  // backup
  const file = h('input', {
    type: 'file',
    accept: '.json,application/json',
    class: 'sr',
    'aria-label': 'Choose backup file',
    onchange: async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        const n = store.importJSON(await f.text());
        toast(`Restored ${n} changes`);
        ctx.rerender();
      } catch (x) {
        toast(x.message || 'That file could not be read');
      }
    },
  });
  page.append(
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '💾 Backup'),
      h(
        'p',
        { class: 'muted' },
        'Save all your trips to a file, or bring them back from one. Restoring merges with what is here and never deletes.',
      ),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            class: 'btn',
            onclick: () =>
              download(
                `${APP_NAME.toLowerCase()}-backup-${new Date().toISOString().slice(0, 10)}.json`,
                store.exportJSON(),
                'application/json',
              ),
          },
          'Save backup',
        ),
        h('button', { class: 'btn', onclick: () => file.click() }, 'Restore from file'),
        file,
      ),
    ),
  );

  // trash
  const deleted = [
    ...store
      .list('trip', (o) => o.deleted)
      .map((o) => ({ kind: 'trip', o, label: `🧳 ${o.name || 'Trip'}`, sub: 'Whole trip' })),
    ...store
      .list('stay', (o) => o.deleted && !store.get(o.tripId)?.deleted)
      .map((o) => ({
        kind: 'stay',
        o,
        label: `🏨 ${o.place || 'Stay'}`,
        sub: `${store.get(o.tripId)?.name || 'Trip'} · ${rangeLabel(o.startDate, o.endDate)}`,
      })),
    ...store
      .list('act', (o) => o.deleted && !store.get(o.tripId)?.deleted)
      .map((o) => ({ kind: 'act', o, label: `📍 ${o.title || 'Activity'}`, sub: store.get(o.tripId)?.name || 'Trip' })),
    ...store
      .list('leg', (o) => o.deleted && !store.get(o.tripId)?.deleted)
      .map((o) => ({
        kind: 'leg',
        o,
        label: `${modeOf(o.mode).icon} ${legRoute(o)}`,
        sub: store.get(o.tripId)?.name || 'Trip',
      })),
  ];
  page.append(
    h(
      'div',
      { class: 'card' },
      h('h3', {}, `🗑 Trash (${deleted.length})`),
      deleted.length
        ? deleted.map((d) =>
            h(
              'div',
              { class: 'prev-row' },
              h(
                'div',
                { style: 'flex:1;min-width:0' },
                h('div', { style: 'font-weight:800' }, d.label),
                h('div', { class: 'muted small' }, d.sub),
              ),
              h(
                'button',
                {
                  class: 'btn small',
                  onclick: () => {
                    store.restore(d.kind, d.o.id);
                    toast('Brought back');
                  },
                },
                'Restore',
              ),
            ),
          )
        : h('p', { class: 'muted' }, 'Nothing deleted.'),
    ),
  );

  page.append(
    h(
      'p',
      { class: 'muted small', style: 'text-align:center' },
      `${APP_NAME} · works offline · your trips are stored on this phone`,
    ),
  );
  return page;
}
