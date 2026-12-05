import { h, openSheet, confirmSheet, toast, copyText, download, safeName } from './ui.js';
import { APP_NAME, APP_TAGLINE } from './config.js';
import { modeOf, legTitle, legRoute } from './transport.js';
import {
  longDate,
  shortDate,
  rangeLabel,
  time12,
  todayISO,
  mkISO,
  MONTHS,
  weekday,
  WEEKDAYS,
  diffDays,
} from './dates.js';
import { countUp, greeting, getTheme, setTheme, nextTheme, THEMES } from './fx.js';
import { tripLists, tripDays, tripStays, tripLegs, tripActs, glance } from './selectors.js';
import { openAddChooser, openItem } from './forms.js';
import {
  decodeGeo,
  encodeGeo,
  mapLink,
  dirLink,
  legEstimate,
  regionOf,
  placeQuery,
  loadPlaces,
  suggest,
  searchOnline,
  contextOf,
  bestOf,
  tagFits,
} from './places.js';
import { openQuickPlan } from './quickplanui.js';
import { buildICS } from './ics.js';
import { planText, readableText } from './share.js';

export function topbar(ctx, { title, back, extra }) {
  const st = ctx.sync.status();
  const connected = !!ctx.store.settings().groupCode;
  const label = !connected
    ? 'Not shared'
    : st.state === 'syncing'
      ? 'Syncing…'
      : st.state === 'offline'
        ? 'Offline'
        : st.state === 'error'
          ? 'Sync problem'
          : 'Synced';
  const cls =
    (!connected ? 'off' : st.state === 'error' ? 'bad' : st.state === 'offline' ? 'off' : 'ok') +
    (connected && st.state === 'syncing' ? ' busy' : '');
  return h(
    'div',
    { class: 'topbar' },
    back && h('a', { class: 'icon-btn', href: back, 'aria-label': 'Back' }, '←'),
    back
      ? h('h1', {}, title)
      : h(
          'div',
          { class: 'brand' },
          h('img', { class: 'logo', src: 'icons/icon.svg', alt: '', width: 34, height: 34 }),
          h('h1', {}, title),
        ),
    extra,
    h('a', { class: `sync-chip ${cls}`, href: '#/settings', 'aria-label': `Sharing: ${label}` }, label),
    !back && h('a', { class: 'icon-btn', href: '#/settings', 'aria-label': 'Settings' }, '⚙️'),
  );
}

/* ---------- home ---------- */
// The big number on a hero: day N of a trip under way, days to go for one coming up, a tick for one that is over.
function countInfo(g, today) {
  if (g.onTrip) {
    const total = diffDays(g.range.start, g.range.end) + 1,
      n = diffDays(g.range.start, today) + 1;
    return {
      num: n,
      label: `of ${total} days`,
      pct: Math.round((n / total) * 100),
      eyebrow: n === 1 ? 'Starts today' : 'On this trip now',
    };
  }
  if (g.daysToGo != null)
    return { num: g.daysToGo, label: g.daysToGo === 1 ? 'day to go' : 'days to go', eyebrow: 'Coming up' };
  if (g.range) return { num: '✓', label: 'finished', eyebrow: 'Trip complete' };
  return { num: '', label: '', eyebrow: 'No dates yet' };
}
const countBlock = (ctx, ci) =>
  ci.label && h('div', { class: 'count' }, countNum(ctx, ci.num), h('span', {}, ci.label));
function countNum(ctx, n) {
  const el = h('b', {}, ctx.animating && typeof n === 'number' ? '0' : n);
  if (ctx.animating && typeof n === 'number') countUp(el, n);
  return el;
}
const bar = (pct) =>
  pct != null &&
  h(
    'div',
    {
      class: 'bar',
      role: 'progressbar',
      'aria-valuemin': 0,
      'aria-valuemax': 100,
      'aria-valuenow': pct,
      'aria-label': 'Trip progress',
    },
    h('i', { style: `--w:${pct}%` }),
  );
function nextText(g) {
  const u = g.upcoming;
  if (!u) return '';
  const what =
    u.kind === 'leg'
      ? `${modeOf(u.item.mode).icon} ${legTitle(u.item)} ${legRoute(u.item)}`
      : u.kind === 'act'
        ? `📍 ${u.item.title}`
        : `🏨 ${u.item.place}`;
  return `${what} on ${shortDate(u.date)}${u.time ? ' at ' + time12(u.time) : ''}`;
}

/* ---------- home ---------- */
export function homeView(ctx) {
  const { store } = ctx;
  const today = todayISO();
  const sections = tripLists(store, today, store.settings().tripOrder);
  const page = h('div', { class: 'page' }, topbar(ctx, { title: APP_NAME }));
  const info = new Map(sections.flatMap((sec) => sec.trips).map((t) => [t.id, glance(store, t.id, today)]));
  // the trip to feature: one under way, else the one that starts soonest
  const featured = [...info]
    .filter(([, g]) => g.onTrip || g.daysToGo != null)
    .sort((a, b) => b[1].onTrip - a[1].onTrip || (a[1].daysToGo ?? 0) - (b[1].daysToGo ?? 0))[0]?.[0];
  if (!sections.length) {
    page.append(
      h(
        'div',
        { class: 'card empty' },
        h('div', { class: 'emoji' }, '🧳'),
        h('h2', {}, 'Plan your first trip'),
        h(
          'p',
          { class: 'muted big' },
          `${APP_TAGLINE}. Add places to stay and how you will get there: flight, train, bus or car.`,
        ),
        h(
          'ol',
          { class: 'steps' },
          h('li', {}, 'Make a trip'),
          h('li', {}, 'Add where you stay and how you travel'),
          h('li', {}, 'Share the group code with your family so everyone sees the same plan'),
        ),
      ),
    );
  } else {
    const cur = THEMES.find((x) => x[0] === getTheme());
    page.append(
      h(
        'div',
        { class: 'greet row between' },
        h(
          'div',
          {},
          h('div', { class: 'eyebrow' }, greeting()),
          h('h2', {}, featured ? 'Your next journey' : 'Your trips'),
        ),
        h(
          'button',
          {
            class: 'icon-btn',
            title: `Theme: ${cur[1]}. Tap to change`,
            'aria-label': `Theme: ${cur[1]}. Tap to change`,
            onclick: () => {
              const [k, label] = nextTheme();
              setTheme(k);
              ctx.rerender();
              toast(`Theme: ${label}`);
            },
          },
          cur[2],
        ),
      ),
    );
  }
  if (featured) {
    const t = store.get(featured),
      g = info.get(featured),
      ci = countInfo(g, today);
    page.append(
      h(
        'a',
        { class: 'hero', href: `#/trip/${t.id}` },
        h('div', { class: 'eyebrow' }, ci.eyebrow),
        h(
          'div',
          { class: 'hero-main' },
          h(
            'div',
            {},
            h('h2', {}, t.name || 'Untitled trip'),
            h('div', { class: 'dates' }, g.range ? rangeLabel(g.range.start, g.range.end) : 'No dates yet'),
          ),
          countBlock(ctx, ci),
        ),
        bar(ci.pct),
        g.upcoming && h('div', { class: 'hero-next' }, `Next: ${nextText(g)}`),
      ),
    );
  }
  const rest = sections
    .map((sec) => ({ ...sec, trips: sec.trips.filter((t) => t.id !== featured) }))
    .filter((sec) => sec.trips.length);
  for (const sec of rest) {
    if (sec.title && rest.length > 1) page.append(h('h2', { class: 'sec-title' }, sec.title));
    for (const t of sec.trips) {
      const g = info.get(t.id);
      const when = g.onTrip
        ? 'On this trip now'
        : g.daysToGo != null
          ? g.daysToGo === 0
            ? 'Starts today'
            : `Starts in ${g.daysToGo} day${g.daysToGo === 1 ? '' : 's'}`
          : '';
      const tile = g.range
        ? h(
            'div',
            { class: 'datetile', 'aria-hidden': 'true' },
            h('small', {}, MONTHS[+g.range.start.slice(5, 7) - 1].slice(0, 3)),
            h('b', {}, +g.range.start.slice(8)),
          )
        : h('div', { class: 'datetile none', 'aria-hidden': 'true' }, h('small', {}, 'Trip'), h('b', {}, '–'));
      page.append(
        h(
          'a',
          { class: 'card trip-card', href: `#/trip/${t.id}` },
          tile,
          h(
            'div',
            {},
            h('h2', {}, t.name || 'Untitled trip'),
            h('div', { class: 'muted' }, g.range ? rangeLabel(g.range.start, g.range.end) : 'No dates yet'),
            h(
              'div',
              { class: 'meta' },
              when && h('span', { class: `badge${g.onTrip ? ' live' : ''}` }, when),
              h('span', { class: 'chip' }, `${g.stays} stay${g.stays === 1 ? '' : 's'}`),
              h('span', { class: 'chip' }, `${g.legs} journey${g.legs === 1 ? '' : 's'}`),
            ),
          ),
        ),
      );
    }
  }
  page.append(
    h(
      'div',
      { class: 'stack' },
      h('button', { class: 'btn primary', onclick: () => newTripSheet(ctx) }, '＋ New trip'),
      h(
        'button',
        { class: 'btn', onclick: () => openQuickPlan(ctx, { onDone: (id) => ctx.go(`#/trip/${id}`) }) },
        '📋 New trip from a list',
      ),
      h('a', { class: 'btn', href: '#/settings' }, '🔑 Join with a code'),
    ),
    h('div', { class: 'foot' }, '🔒 Saved on this device. End-to-end encrypted when you share.'),
  );
  return page;
}

// Stays and journeys in date order as one route: where you sleep and where you travel from and to.
function routeLink(store, tripId) {
  const ev = [
    ...tripStays(store, tripId).map((s) => ({ at: `${s.startDate || ''}00:00`, pts: [decodeGeo(s.geo)] })),
    ...tripLegs(store, tripId).map((l) => ({
      at: `${l.departDate || ''}${l.departTime || '00:00'}`,
      pts: [decodeGeo(l.fromGeo), decodeGeo(l.toGeo)],
    })),
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const pts = [];
  for (const g of ev.flatMap((e) => e.pts))
    if (
      g &&
      !(
        pts.length &&
        Math.abs(pts[pts.length - 1].lat - g.lat) < 0.05 &&
        Math.abs(pts[pts.length - 1].lon - g.lon) < 0.05
      )
    )
      pts.push(g);
  if (pts.length < 2) return null;
  const shown = pts.slice(0, 11); // Google Maps takes an origin, a destination and up to 9 stops between
  return {
    href: dirLink({ from: shown[0], to: shown[shown.length - 1], via: shown.slice(1, -1) }),
    n: shown.length,
    cut: pts.length > shown.length,
  };
}

// Tag the places in a trip that have no tag yet: offline first, then online for unknown names if that is allowed.
async function tagTrip(ctx, tripId) {
  const { store } = ctx;
  await loadPlaces();
  // untagged names, and names whose saved tag does not fit them (a wrong guess saved by an earlier version)
  const todo = [],
    good = [];
  const check = (type, o, key, name) => {
    if (!name) return;
    if (o[key] && tagFits(name, o[key])) good.push(o[key]);
    else todo.push([type, o, key, name]);
  };
  for (const s of tripStays(store, tripId)) check('stay', s, 'geo', s.place);
  for (const a of tripActs(store, tripId)) check('act', a, 'geo', a.place);
  for (const l of tripLegs(store, tripId)) {
    check('leg', l, 'fromGeo', l.from);
    check('leg', l, 'toGeo', l.to);
  }
  const names = [...new Set(todo.map((t) => t[3]))];
  const known = good.map(decodeGeo).filter(Boolean);
  const first = new Map(names.map((n) => [n, suggest(n)]));
  const sure = [...first.values()]
    .filter((c) => c[0]?.sure && (c.length === 1 || !c[1].sure || c[0].score - c[1].score > 25))
    .map((c) => c[0]);
  const spot = contextOf([...known, ...sure]);
  // only places recognised for sure are tagged without asking; a guess would put a village in the wrong state
  const found = new Map(names.map((n) => [n, bestOf(suggest(n, { ctx: spot }))]));
  if (store.settings().onlinePlaces !== false)
    for (const n of names.filter((x) => !found.get(x) && x.length >= 4).slice(0, 12))
      found.set(n, bestOf(await searchOnline(n, { ctx: spot })));
  let n = 0;
  for (const [type, o, key, name] of todo) {
    const p = found.get(name);
    if (p) {
      const g = encodeGeo(p);
      if (g !== o[key]) store.set(type, o.id, { [key]: g });
      n++;
    } else if (o[key]) store.set(type, o.id, { [key]: '' });
  }
  return { tagged: n, left: todo.length - n };
}

export function newTripSheet(ctx, id) {
  const { store } = ctx;
  const t = id ? store.get(id) : { name: '', startDate: '', endDate: '' };
  const name = h('input', {
    type: 'text',
    value: t.name || '',
    placeholder: 'e.g. Odisha with family',
    autocapitalize: 'words',
  });
  const a = h('input', { type: 'date', value: t.startDate || '' }),
    b = h('input', { type: 'date', value: t.endDate || '' });
  const err = h('div', { class: 'errmsg', role: 'alert' });
  const s = openSheet({
    title: id ? 'Edit trip' : 'New trip',
    content: h(
      'div',
      {},
      h('div', { class: 'field' }, h('label', {}, 'Trip name'), name),
      h(
        'div',
        { class: 'two' },
        h('div', { class: 'field' }, h('label', {}, 'First day'), a),
        h('div', { class: 'field' }, h('label', {}, 'Last day'), b),
      ),
      h(
        'p',
        { class: 'muted small', style: 'margin-top:-6px' },
        'Dates are optional. The trip stretches to cover everything you add.',
      ),
      err,
      h(
        'div',
        { class: 'row end' },
        id &&
          h(
            'button',
            {
              class: 'btn',
              type: 'button',
              onclick: async (e) => {
                e.currentTarget.disabled = true;
                const r = await tagTrip(ctx, id);
                e.currentTarget.disabled = false;
                toast(
                  r.tagged
                    ? `Recognised ${r.tagged} place${r.tagged === 1 ? '' : 's'}${r.left ? `, ${r.left} not found` : ''}`
                    : r.left
                      ? 'No places could be recognised'
                      : 'Every place is already recognised',
                );
              },
            },
            '📍 Recognise places',
          ),
        id &&
          h(
            'button',
            {
              class: 'btn danger',
              onclick: async () => {
                if (
                  !(await confirmSheet({
                    title: 'Delete this trip?',
                    message: 'The trip and everything in it goes to the trash. You can bring it back from Settings.',
                    yes: 'Delete trip',
                    danger: true,
                  }))
                )
                  return;
                store.remove('trip', id);
                s.close();
                ctx.go('#/');
                toast('Trip deleted', { action: 'Undo', onAction: () => store.restore('trip', id) });
              },
            },
            'Delete',
          ),
        h(
          'button',
          {
            class: 'btn primary',
            onclick: () => {
              if (!name.value.trim()) {
                err.textContent = 'Please give the trip a name.';
                name.focus();
                return;
              }
              if (a.value && b.value && b.value < a.value) {
                err.textContent = 'The last day cannot be before the first day.';
                return;
              }
              const f = { name: name.value.trim(), startDate: a.value, endDate: b.value };
              if (id) {
                store.set('trip', id, f);
                s.close();
              } else {
                const nid = store.create('trip', { ...f, notes: '' });
                s.close();
                ctx.go(`#/trip/${nid}`);
              }
            },
          },
          id ? 'Save' : 'Create trip',
        ),
      ),
    ),
  });
}

/* ---------- trip ---------- */
const ui = { tab: {}, cal: {} };

// "9:30 am", "9:30 am → 12:00 pm", "Arrives 4:00 pm". Shows the arrival even when there is no leaving time.
function legTimeText(leg, role) {
  const sameDay = !leg.arriveDate || leg.arriveDate === leg.departDate;
  if (role === 'arrive') return leg.arriveTime ? `Arrives ${time12(leg.arriveTime)}` : '';
  if (leg.departTime) return time12(leg.departTime) + (leg.arriveTime && sameDay ? ` → ${time12(leg.arriveTime)}` : '');
  return leg.arriveTime && sameDay ? `Arrives ${time12(leg.arriveTime)}` : '';
}
const estimateOf = (l) => legEstimate(l.mode, decodeGeo(l.fromGeo), decodeGeo(l.toGeo));
const estLine = (l) => {
  const e = estimateOf(l);
  return e && h('div', { class: 's small' }, e.text, e.flightFaster ? ' · a flight may be faster' : '');
};
const noteLine = (o) => o.notes && h('div', { class: 'note' }, o.notes);

// A card plus, when its place is known, a 📍 button that opens it (or the journey's directions) in Google Maps.
function itemButton(ctx, kind, obj) {
  const card = itemCard(ctx, kind, obj);
  let href = '',
    label = '';
  if (kind === 'stay' || kind === 'act') {
    const o = kind === 'stay' ? obj.stay : obj.act,
      g = decodeGeo(o.geo);
    if (g) {
      href = mapLink(g, o.place || (kind === 'act' ? '' : o.title));
      label = `Open ${o.place || o.title} in Google Maps`;
    }
  } else {
    const l = obj.leg,
      a = decodeGeo(l.fromGeo),
      b = decodeGeo(l.toGeo);
    if ((a || l.from) && (b || l.to)) {
      href = dirLink({ from: placeQuery(l.from, a), to: placeQuery(l.to, b), mode: l.mode });
      label = `Directions from ${l.from} to ${l.to} in Google Maps`;
    }
  }
  return href
    ? h(
        'div',
        { class: 'itemrow' },
        card,
        h(
          'a',
          {
            class: 'navbtn',
            href,
            target: '_blank',
            rel: 'noopener',
            'aria-label': label,
            title: kind === 'leg' ? 'Directions' : 'Open in Google Maps',
          },
          kind === 'leg' ? '🧭' : '📍',
        ),
      )
    : card;
}
const placeLine = (o, name) => {
  const r = regionOf(o.geo, name || '');
  return r && h('div', { class: 's small' }, `📍 ${r}`);
};

function itemCard(ctx, kind, obj) {
  if (kind === 'stay') {
    const { stay, first, last } = obj;
    return h(
      'button',
      { class: 'item stay', onclick: () => openItem(ctx, 'stay', stay), 'aria-label': `Edit stay in ${stay.place}` },
      h('span', { class: 'ic', 'aria-hidden': 'true' }, '🏨'),
      h(
        'div',
        {},
        h('div', { class: 't' }, stay.place || 'Stay'),
        placeLine(stay, stay.place),
        h(
          'div',
          { class: 's' },
          first ? 'Check in' : last ? 'Check out' : 'Staying here',
          stay.address ? ` · ${stay.address}` : '',
        ),
        noteLine(stay),
        stay.status &&
          stay.status !== 'planned' &&
          h('span', { class: `chip ${stay.status}` }, stay.status === 'booked' ? 'Booked' : 'Idea'),
      ),
      first &&
        h(
          'span',
          { class: 'chip planned until' },
          shortDate(stay.endDate) !== shortDate(stay.startDate) ? `until ${shortDate(stay.endDate)}` : 'day visit',
        ),
    );
  }
  if (kind === 'act') {
    const a = obj.act;
    return h(
      'button',
      { class: 'item act', onclick: () => openItem(ctx, 'act', a), 'aria-label': `Edit ${a.title}` },
      h('span', { class: 'ic', 'aria-hidden': 'true' }, '📍'),
      h(
        'div',
        {},
        a.time && h('span', { class: 'time' }, time12(a.time) + (a.endTime ? ` → ${time12(a.endTime)}` : '')),
        h('div', { class: 't' }, a.title || 'Activity'),
        a.place && !(a.title || '').includes(a.place) && h('div', { class: 's' }, a.place),
        placeLine(a, a.place),
        noteLine(a),
        a.status &&
          a.status !== 'planned' &&
          h('span', { class: `chip ${a.status}` }, a.status === 'booked' ? 'Booked' : 'Idea'),
      ),
    );
  }
  const { leg, role } = obj;
  const m = modeOf(leg.mode);
  const timeText = legTimeText(leg, role);
  return h(
    'button',
    {
      class: `item ${leg.mode || 'other'}`,
      onclick: () => openItem(ctx, 'leg', leg),
      'aria-label': `Edit ${m.label} ${legRoute(leg)}`,
    },
    h('span', { class: 'ic', 'aria-hidden': 'true' }, m.icon),
    h(
      'div',
      {},
      timeText && h('span', { class: 'time' }, timeText),
      h('div', { class: 't' }, legTitle(leg)),
      h('div', { class: 's' }, legRoute(leg), role === 'arrive' ? ' (arrives today)' : ''),
      estLine(leg),
      noteLine(leg),
      (leg.bookingRef || leg.seat || (leg.status && leg.status !== 'planned')) &&
        h(
          'div',
          { class: 's small' },
          [leg.bookingRef && `Ref ${leg.bookingRef}`, leg.seat && `Seat ${leg.seat}`].filter(Boolean).join(' · '),
          ' ',
          leg.status &&
            leg.status !== 'planned' &&
            h('span', { class: `chip ${leg.status}` }, leg.status === 'booked' ? 'Booked' : 'Idea'),
        ),
    ),
  );
}

// Drag the grip (or press the up and down arrows on it) to re-order a day's journeys and activities.
// The new order is saved as an order number on each, which the day then follows instead of the clock.
const entryOf = (x) => (x.kind === 'act' ? { type: 'act', id: x.act.id } : { type: 'leg', id: x.leg.id });
function saveOrder(ctx, keys) {
  keys.forEach((k, n) => {
    const [type, id] = k.split(':');
    ctx.store.set(type, id, { seq: n + 1 });
  });
}
function movableRow(ctx, x, day) {
  const e = entryOf(x),
    key = `${e.type}:${e.id}`;
  const keys = () => [...day.querySelectorAll('.dr')].map((r) => r.dataset.key);
  const grip = h(
    'button',
    {
      class: 'grip',
      type: 'button',
      title: 'Drag to move',
      'aria-label': 'Move within the day. Drag, or use the up and down arrow keys.',
      onkeydown: (ev) => {
        if (ev.key !== 'ArrowUp' && ev.key !== 'ArrowDown') return;
        ev.preventDefault();
        const ks = keys(),
          i = ks.indexOf(key),
          j = i + (ev.key === 'ArrowUp' ? -1 : 1);
        if (j < 0 || j >= ks.length) return;
        ks.splice(i, 1);
        ks.splice(j, 0, key);
        saveOrder(ctx, ks);
        setTimeout(() => document.querySelector(`[data-key="${key}"] .grip`)?.focus(), 0);
      },
      onpointerdown: (ev) => {
        ev.preventDefault();
        const row = grip.closest('.dr');
        grip.setPointerCapture(ev.pointerId);
        row.classList.add('dragging');
        const move = (m) => {
          const others = [...day.querySelectorAll('.dr')].filter((r) => r !== row);
          const after = others.find((r) => {
            const b = r.getBoundingClientRect();
            return m.clientY < b.top + b.height / 2;
          });
          if (after) {
            if (row.nextElementSibling !== after) after.before(row);
          } else if (others.length) others[others.length - 1].after(row);
        };
        const up = () => {
          grip.removeEventListener('pointermove', move);
          grip.removeEventListener('pointerup', up);
          grip.removeEventListener('pointercancel', up);
          row.classList.remove('dragging');
          const ks = keys();
          if (ks.length > 1) saveOrder(ctx, ks);
        };
        grip.addEventListener('pointermove', move);
        grip.addEventListener('pointerup', up);
        grip.addEventListener('pointercancel', up);
      },
    },
    '⠿',
  );
  return h('div', { class: 'dr', 'data-key': key }, grip, itemButton(ctx, x.kind, x));
}

function daysTab(ctx, tripId, days, today) {
  const wrap = h('div', { class: 'days' });
  if (!days.length)
    return h(
      'div',
      { class: 'card empty' },
      h('div', { class: 'emoji' }, '🗓️'),
      h('h2', {}, 'Nothing here yet'),
      h('p', { class: 'muted big' }, 'Tap Add to put in your first place to stay or journey.'),
    );
  for (const d of days) {
    const day = h(
      'section',
      {
        class: `day${d.date === today ? ' today' : d.date < today ? ' past' : ''}`,
        id: `day-${d.date}`,
        'aria-label': longDate(d.date),
      },
      h(
        'div',
        { class: 'day-head' },
        h(
          'div',
          { class: 'dnum', 'aria-hidden': 'true' },
          h('small', {}, WEEKDAYS[weekday(d.date)].slice(0, 3)),
          h('b', {}, +d.date.slice(8)),
        ),
        h(
          'div',
          { class: 'dtxt' },
          h('h3', {}, longDate(d.date), d.date === today && h('span', { class: 'today-tag' }, 'TODAY')),
        ),
        h('span', { class: 'dn' }, `Day ${d.n}`),
      ),
    );
    const travel = d.legs
      .filter((x) => x.role === 'depart')
      .reduce((n, x) => n + (['car', 'bus', 'train'].includes(x.leg.mode) ? estimateOf(x.leg)?.hours || 0 : 0), 0);
    if (travel >= 8)
      day.append(
        h(
          'div',
          { class: 'warn small', style: 'margin:8px 12px' },
          `Long day: about ${Math.round(travel)} h of travel. Leave time for the sights.`,
        ),
      );
    d.stays.forEach((s) => day.append(itemButton(ctx, 'stay', s)));
    // items that arrive today from an earlier day stay on top; the rest can be re-ordered when there is more than one
    const movable = d.timeline.filter((x) => x.role !== 'arrive').length > 1;
    d.timeline.forEach((x) =>
      day.append(movable && x.role !== 'arrive' ? movableRow(ctx, x, day) : itemButton(ctx, x.kind, x)),
    );
    if (d.empty)
      day.append(
        h(
          'div',
          { class: 'day-empty' },
          h('span', {}, 'Nothing planned'),
          h(
            'button',
            {
              class: 'btn small',
              onclick: () =>
                openAddChooser(ctx, { tripId, date: d.date, onQuickPlan: () => openQuickPlan(ctx, { tripId }) }),
            },
            '＋ Add',
          ),
        ),
      );
    wrap.append(day);
  }
  return wrap;
}

function calendarTab(ctx, tripId, days, today) {
  const g0 = days.length ? days[0].date : today;
  const st = (ui.cal[tripId] ||= { y: +g0.slice(0, 4), m: +g0.slice(5, 7) });
  const map = new Map(days.map((d) => [d.date, d]));
  const first = mkISO(st.y, st.m, 1);
  const lead = weekday(first);
  const total = new Date(Date.UTC(st.y, st.m, 0)).getUTCDate();
  const shift = (n) => {
    let m = st.m + n,
      y = st.y;
    if (m < 1) {
      m = 12;
      y--;
    }
    if (m > 12) {
      m = 1;
      y++;
    }
    st.m = m;
    st.y = y;
    ctx.rerender();
  };
  const grid = h(
    'div',
    { class: 'cal', role: 'grid', 'aria-label': `${MONTHS[st.m - 1]} ${st.y}` },
    ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((x, i) =>
      h('div', { class: 'dow', 'aria-hidden': 'true', title: WEEKDAYS[i] }, x),
    ),
  );
  for (let i = 0; i < lead; i++) grid.append(h('div'));
  for (let n = 1; n <= total; n++) {
    const date = mkISO(st.y, st.m, n);
    const d = map.get(date);
    const icons = d
      ? [...d.stays.map(() => '🏨'), ...d.legs.map((l) => modeOf(l.leg.mode).icon), ...d.acts.map(() => '📍')]
      : [];
    const label = `${longDate(date)}${icons.length ? `, ${icons.length} planned` : ', nothing planned'}`;
    grid.append(
      h(
        'button',
        {
          class: `cell${d ? ' intrip' : ''}${date === today ? ' today' : ''}`,
          'aria-label': label,
          onclick: () => daySheet(ctx, tripId, date, d),
        },
        h('span', { class: 'n' }, n),
        icons.length > 0 && h('span', { class: 'ic', 'aria-hidden': 'true' }, [...new Set(icons)].slice(0, 3).join('')),
        icons.length > 3 && h('span', { class: 'more' }, `+${icons.length - 3}`),
      ),
    );
  }
  return h(
    'div',
    {},
    h(
      'div',
      { class: 'cal-head' },
      h('button', { class: 'btn small', 'aria-label': 'Previous month', onclick: () => shift(-1) }, '◀'),
      h('h3', {}, `${MONTHS[st.m - 1]} ${st.y}`),
      h('button', { class: 'btn small', 'aria-label': 'Next month', onclick: () => shift(1) }, '▶'),
    ),
    grid,
    h('p', { class: 'muted small' }, 'Tap a day to see what is planned or to add something.'),
  );
}
function daySheet(ctx, tripId, date, d) {
  const s = openSheet({
    title: longDate(date),
    content: h(
      'div',
      {},
      d && !d.empty
        ? h(
            'div',
            { class: 'day', style: 'margin:0 0 12px' },
            d.stays.map((x) => itemButton(ctx, 'stay', x)),
            d.timeline.map((x) => itemButton(ctx, x.kind, x)),
          )
        : h('p', { class: 'muted big' }, 'Nothing planned on this day.'),
      h(
        'button',
        {
          class: 'btn primary block',
          onclick: () => {
            s.close();
            openAddChooser(ctx, { tripId, date, onQuickPlan: () => openQuickPlan(ctx, { tripId }) });
          },
        },
        '＋ Add on this day',
      ),
    ),
  });
  s.el.addEventListener('click', (e) => {
    if (e.target.closest('.item')) setTimeout(() => s.close(), 0);
  });
}

function listTab(ctx, tripId) {
  const { store } = ctx;
  const stays = tripStays(store, tripId),
    legs = tripLegs(store, tripId),
    acts = tripActs(store, tripId);
  const row = (kind, o, title, sub, when) =>
    h(
      'button',
      { class: `item boxed ${kind === 'leg' ? o.mode || 'other' : kind}`, onclick: () => openItem(ctx, kind, o) },
      h('span', { class: 'ic' }, kind === 'stay' ? '🏨' : kind === 'act' ? '📍' : modeOf(o.mode).icon),
      h('div', {}, h('div', { class: 't' }, title), h('div', { class: 's' }, sub), noteLine(o)),
      h('span', { class: 'time small' }, when),
    );
  return h(
    'div',
    { class: 'list-sec' },
    h('h3', {}, `Places to stay (${stays.length})`),
    stays.length
      ? stays.map((s) =>
          row('stay', s, s.place || 'Stay', rangeLabel(s.startDate, s.endDate), s.status === 'booked' ? 'Booked' : ''),
        )
      : h('p', { class: 'muted' }, 'None yet.'),
    h('h3', {}, `Journeys (${legs.length})`),
    legs.length
      ? legs.map((l) =>
          row(
            'leg',
            l,
            `${legTitle(l)}`,
            legRoute(l),
            l.departDate
              ? `${shortDate(l.departDate)}${legTimeText(l, 'depart') ? ' ' + legTimeText(l, 'depart') : ''}`
              : 'No date',
          ),
        )
      : h('p', { class: 'muted' }, 'None yet.'),
    h('h3', {}, `Things to do (${acts.length})`),
    acts.length
      ? acts.map((a) =>
          row(
            'act',
            a,
            a.title || 'Activity',
            a.place || '',
            a.date ? `${shortDate(a.date)}${a.time ? ' ' + time12(a.time) : ''}` : 'No date',
          ),
        )
      : h('p', { class: 'muted' }, 'None yet.'),
  );
}

function shareTab(ctx, tripId) {
  const { store } = ctx;
  const trip = store.get(tripId);
  let alarm = 0;
  const sel = h(
    'select',
    {
      'aria-label': 'Reminder',
      onchange: (e) => {
        alarm = +e.target.value;
      },
    },
    [
      [0, 'No reminders'],
      [60, '1 hour before journeys'],
      [180, '3 hours before journeys'],
      [1440, '1 day before journeys'],
    ].map(([v, t]) => h('option', { value: v }, t)),
  );
  const s = store.settings();
  const link = s.groupCode
    ? `${location.origin}${location.pathname}#/join/${s.groupCode}?s=${encodeURIComponent(s.syncUrl)}`
    : '';
  const text = () => readableText(store, tripId);
  return h(
    'div',
    {},
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '📅 Add to your calendar'),
      h(
        'p',
        { class: 'muted' },
        'Downloads a calendar file with every stay and journey. Open it on your phone or computer. Download again after changes: events update instead of doubling.',
      ),
      h('div', { class: 'field' }, sel),
      h(
        'button',
        {
          class: 'btn primary',
          onclick: () => {
            download(
              `${safeName(trip.name)}.ics`,
              buildICS({
                name: trip.name,
                stays: tripStays(store, tripId),
                legs: tripLegs(store, tripId),
                acts: tripActs(store, tripId),
                alarmMinutes: alarm,
              }),
              'text/calendar',
            );
            toast('Calendar file ready');
          },
        },
        'Download calendar file',
      ),
    ),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '💬 Send the plan'),
      h('p', { class: 'muted' }, 'A clear day-by-day message for WhatsApp, SMS or email.'),
      h(
        'div',
        { class: 'row' },
        navigator.share &&
          h(
            'button',
            {
              class: 'btn primary',
              onclick: () => navigator.share({ title: trip.name, text: text() }).catch(() => {}),
            },
            'Share',
          ),
        h(
          'button',
          {
            class: navigator.share ? 'btn' : 'btn primary',
            onclick: async () => toast((await copyText(text())) ? 'Copied. Paste it into any chat.' : 'Could not copy'),
          },
          'Copy as text',
        ),
        h('button', { class: 'btn', onclick: () => window.print() }, '🖨 Print or save as PDF'),
      ),
    ),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '📋 Plan as a list'),
      h(
        'p',
        { class: 'muted' },
        'The same plan in the list format that “Paste a list” understands. Handy for backups or moving a trip.',
      ),
      h(
        'button',
        {
          class: 'btn',
          onclick: async () => toast((await copyText(planText(store, tripId))) ? 'List copied' : 'Could not copy'),
        },
        'Copy plan list',
      ),
    ),
    h(
      'div',
      { class: 'card' },
      h('h3', {}, '👨‍👩‍👧 Share with family'),
      s.groupCode
        ? h(
            'div',
            {},
            h('p', { class: 'muted' }, 'Everyone with the group code sees and edits all your trips.'),
            h(
              'button',
              {
                class: 'btn',
                onclick: async () => toast((await copyText(link)) ? 'Invite link copied' : 'Could not copy'),
              },
              'Copy invite link',
            ),
            h('a', { class: 'btn ghost', href: '#/settings' }, ' Show group code'),
          )
        : h(
            'div',
            {},
            h('p', { class: 'muted' }, 'Create a group so every phone sees the same plan.'),
            h('a', { class: 'btn primary', href: '#/settings' }, 'Set up sharing'),
          ),
    ),
  );
}

export function tripView(ctx, tripId) {
  const { store } = ctx;
  const trip = store.get(tripId);
  if (!trip || trip.deleted)
    return h(
      'div',
      { class: 'page' },
      topbar(ctx, { title: 'Trip not found', back: '#/' }),
      h(
        'div',
        { class: 'card empty' },
        h('p', { class: 'big' }, 'This trip is not here. It may have been deleted.'),
        h('a', { class: 'btn primary', href: '#/' }, 'Back to my trips'),
      ),
    );
  const today = todayISO();
  const days = tripDays(store, tripId);
  const g = glance(store, tripId, today);
  const tab = ui.tab[tripId] || 'days';
  const page = h(
    'div',
    { class: 'page' },
    topbar(ctx, {
      title: trip.name || 'Trip',
      back: '#/',
      extra: h(
        'button',
        { class: 'icon-btn', 'aria-label': 'Edit trip', onclick: () => newTripSheet(ctx, tripId) },
        '✏️',
      ),
    }),
  );

  // at a glance
  const ci = countInfo(g, today);
  page.append(
    h(
      'div',
      { class: 'trip-hero' },
      h('div', { class: 'eyebrow' }, ci.eyebrow),
      h(
        'div',
        { class: 'hero-main' },
        h(
          'div',
          {},
          h('div', { class: 'th-dates' }, g.range ? rangeLabel(g.range.start, g.range.end) : 'No dates yet'),
        ),
        countBlock(ctx, ci),
      ),
      bar(ci.pct),
      g.upcoming && h('div', { class: 'hero-next' }, `Next: ${nextText(g)}`),
    ),
  );
  const cu = (n) => countNum(ctx, n);
  const total = g.stays + g.legs;
  page.append(
    h(
      'div',
      { class: 'glance' },
      h('div', { class: 'stat' }, h('b', {}, cu(g.dayCount)), 'days'),
      h('div', { class: 'stat' }, h('b', {}, cu(g.stays)), 'stays'),
      h('div', { class: 'stat' }, h('b', {}, cu(g.legs)), 'journeys'),
      h(
        'div',
        { class: 'stat' },
        h('b', {}, cu(g.booked), h('small', {}, `/${total}`)),
        'booked',
        h('i', {}, h('u', { style: `--w:${total ? Math.min(100, Math.round((g.booked / total) * 100)) : 0}%` })),
      ),
    ),
  );
  if (g.dayCount && g.gaps)
    page.append(h('div', { class: 'warn' }, `${g.gaps} day${g.gaps === 1 ? ' has' : 's have'} no place to stay yet.`));
  const route = routeLink(store, tripId);
  const hasToday = tab === 'days' && days.some((d) => d.date === today);
  if (route || hasToday)
    page.append(
      h(
        'div',
        { class: 'toolbar no-print' },
        route &&
          h(
            'a',
            { class: 'btn small', href: route.href, target: '_blank', rel: 'noopener' },
            `🗺 Route on Google Maps (${route.n} stops)`,
          ),
        route?.cut && h('span', { class: 'muted small' }, 'Google Maps shows the first 11'),
        hasToday &&
          h(
            'button',
            {
              class: 'btn small',
              onclick: () =>
                document.getElementById(`day-${today}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
            },
            '🎯 Jump to today',
          ),
      ),
    );
  if (g.legs && g.needsTimes)
    page.append(
      h(
        'div',
        { class: 'info' },
        `${g.needsTimes} journey${g.needsTimes === 1 ? ' has' : 's have'} no leaving time yet.`,
      ),
    );

  const tabs = [
    ['days', '🗓️', 'Days'],
    ['calendar', '📆', 'Calendar'],
    ['list', '☰', 'List'],
    ['share', '📤', 'Share'],
  ];
  page.append(
    h(
      'div',
      { class: 'tabs', role: 'tablist' },
      tabs.map(([k, e, label]) =>
        h(
          'button',
          {
            class: 'tab',
            role: 'tab',
            'aria-selected': String(tab === k),
            onclick: () => {
              ui.tab[tripId] = k;
              ctx.rerender({ animate: true });
            },
          },
          h('span', { class: 'te', 'aria-hidden': 'true' }, e),
          label,
        ),
      ),
    ),
  );
  page.append(
    tab === 'days'
      ? daysTab(ctx, tripId, days, today)
      : tab === 'calendar'
        ? calendarTab(ctx, tripId, days, today)
        : tab === 'list'
          ? listTab(ctx, tripId)
          : shareTab(ctx, tripId),
  );
  page.append(
    h(
      'button',
      {
        class: 'fab no-print',
        onclick: () => openAddChooser(ctx, { tripId, onQuickPlan: () => openQuickPlan(ctx, { tripId }) }),
      },
      '＋ Add',
    ),
  );
  if (tab === 'days' && !ui.scrolled?.[tripId] && g.onTrip) {
    (ui.scrolled ||= {})[tripId] = true;
    setTimeout(() => document.getElementById(`day-${today}`)?.scrollIntoView({ block: 'start' }), 50);
  }
  return page;
}
