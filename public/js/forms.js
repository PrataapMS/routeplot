// Add and edit screens. Simple mode: one question group at a time (big, calm, hard to get lost).
// Full mode: everything on one page for people who want speed.
import { h, openSheet, confirmSheet, toast, download, safeName } from './ui.js';
import { MODES, MODE_KEYS, STATUSES, modeOf, predictArriveDate } from './transport.js';
import { isISO, addDays, validTZ, longDate, todayISO } from './dates.js';
import { buildICS, eventFor, googleLink } from './ics.js';
import { tripStays, tripLegs, tripActs, tripRange } from './selectors.js';
import {
  loadPlaces,
  suggest,
  searchOnline,
  contextOf,
  encodeGeo,
  decodeGeo,
  mapLink,
  bestOf,
  mergeResults,
} from './places.js';

const trim = (s) => (typeof s === 'string' ? s.trim() : s);

export function defaultsFor(store, tripId, kind, date) {
  const trip = store.get(tripId) || {};
  const stays = tripStays(store, tripId);
  if (kind === 'stay') {
    const lastEnd = stays
      .map((s) => s.endDate)
      .filter(isISO)
      .sort()
      .pop();
    const range = tripRange(trip, stays, tripLegs(store, tripId));
    const start = date || lastEnd || (range ? range.start : todayISO());
    return { place: '', startDate: start, endDate: addDays(start, 1), address: '', status: 'planned', notes: '' };
  }
  if (kind === 'act') {
    const r = tripRange(trip, stays, tripLegs(store, tripId), tripActs(store, tripId));
    const here = date && stays.find((s) => s.startDate <= date && date <= s.endDate);
    return {
      title: '',
      date: date || (r ? r.start : todayISO()),
      time: '',
      endTime: '',
      place: here?.place || '',
      geo: here?.geo || '',
      status: 'planned',
      notes: '',
    };
  }
  const range = tripRange(trip, stays, tripLegs(store, tripId));
  const depart = date || (range ? range.start : todayISO());
  const leaving = stays.find((s) => s.endDate === depart);
  const arriving = stays.find((s) => s.startDate === depart && s !== leaving);
  return {
    from: leaving?.place || '',
    fromGeo: leaving?.geo || '',
    to: arriving?.place || '',
    toGeo: arriving?.geo || '',
    departDate: depart,
    departTime: '',
    arriveDate: '',
    arriveTime: '',
    depTz: '',
    arrTz: '',
    carrier: '',
    number: '',
    bookingRef: '',
    seat: '',
    status: 'planned',
    notes: '',
  };
}

const stayFields = () => [
  {
    title: 'Where',
    fields: [
      {
        key: 'place',
        geo: 'geo',
        label: 'Where are you staying?',
        type: 'text',
        hint: 'A city, a hotel, or any name you like',
        required: true,
        ph: 'e.g. Puri',
      },
    ],
  },
  {
    title: 'When',
    fields: [
      { key: 'startDate', label: 'Check in', type: 'date', required: true },
      { key: 'endDate', label: 'Check out', type: 'date', required: true, hint: 'The day you leave' },
    ],
  },
  {
    title: 'Details (optional)',
    fields: [
      { key: 'status', label: 'Is it booked?', type: 'status' },
      { key: 'address', label: 'Address or map link', type: 'text' },
      { key: 'notes', label: 'Notes', type: 'textarea', ph: 'Anything to remember' },
    ],
  },
];
const actFields = () => [
  {
    title: 'What',
    fields: [
      { key: 'title', label: 'What are you doing?', type: 'text', required: true, ph: 'e.g. Jagannath Temple tour' },
      {
        key: 'place',
        geo: 'geo',
        label: 'Where?',
        type: 'text',
        hint: 'Optional. A place or address',
        ph: 'e.g. Puri',
      },
    ],
  },
  {
    title: 'When',
    fields: [
      { key: 'date', label: 'Day', type: 'date', required: true },
      { key: 'time', label: 'Starts at', type: 'time', hint: 'Optional' },
      { key: 'endTime', label: 'Ends at', type: 'time', hint: 'Optional' },
    ],
  },
  {
    title: 'Details (optional)',
    fields: [
      { key: 'status', label: 'Is it booked?', type: 'status' },
      { key: 'notes', label: 'Notes', type: 'textarea', ph: 'Tickets, timings, anything to remember' },
    ],
  },
];
const legFields = (mode) => {
  const m = modeOf(mode);
  return [
    {
      title: 'How and where',
      fields: [
        { key: 'mode', label: 'How are you travelling?', type: 'mode' },
        { key: 'from', geo: 'fromGeo', label: 'From', type: 'text', ph: m.fromHint },
        { key: 'to', geo: 'toGeo', label: 'To', type: 'text', ph: m.toHint },
      ],
    },
    {
      title: 'When',
      fields: [
        { key: 'departDate', label: 'Leaving on', type: 'date', required: true },
        { key: 'departTime', label: 'Leaving at', type: 'time', hint: 'Optional' },
        { key: 'arriveTime', label: 'Arriving at', type: 'time', hint: 'Optional' },
        {
          key: 'arriveDate',
          label: 'Arrival date',
          type: 'date',
          hint: 'Filled in for you from the date and times. Change it if it is wrong.',
        },
        {
          key: 'depTz',
          label: 'Departure time zone',
          type: 'text',
          full: true,
          ph: 'e.g. Asia/Kolkata',
          hint: 'Optional. Makes calendar times exact across countries.',
        },
        { key: 'arrTz', label: 'Arrival time zone', type: 'text', full: true, ph: 'e.g. Europe/London' },
      ],
    },
    {
      title: 'Details (optional)',
      fields: [
        { key: 'status', label: 'Is it booked?', type: 'status' },
        m.carrier && { key: 'carrier', label: m.carrier, type: 'text' },
        m.number && { key: 'number', label: m.number, type: 'text', ph: m.numberHint },
        m.hasRef && { key: 'bookingRef', label: 'Booking reference', type: 'text' },
        m.hasSeat && { key: 'seat', label: 'Seat or coach', type: 'text' },
        { key: 'notes', label: 'Notes', type: 'textarea' },
      ].filter(Boolean),
    },
  ];
};

function validate(kind, v, simple) {
  const e = {};
  if (kind === 'act') {
    if (!trim(v.title)) e.title = 'Please say what you are doing.';
    if (!isISO(v.date)) e.date = 'Please pick the day.';
    if (v.time && v.endTime && v.endTime < v.time) e.endTime = 'It cannot end before it starts.';
  } else if (kind === 'stay') {
    if (!trim(v.place)) e.place = 'Please type a place name.';
    if (!isISO(v.startDate)) e.startDate = 'Please pick the check in date.';
    if (!isISO(v.endDate)) e.endDate = 'Please pick the check out date.';
    else if (isISO(v.startDate) && v.endDate < v.startDate) e.endDate = 'Check out cannot be before check in.';
  } else {
    if (!trim(v.from) && !trim(v.to)) e.from = 'Please say where you are going from or to.';
    if (!isISO(v.departDate)) e.departDate = 'Please pick the date you leave.';
    if (v.arriveDate && !isISO(v.arriveDate)) e.arriveDate = 'That date does not look right.';
    else if (v.arriveDate && isISO(v.departDate) && v.arriveDate < v.departDate)
      e.arriveDate = 'Arrival cannot be before you leave.';
    if (
      !v.depTz &&
      !v.arrTz &&
      v.departTime &&
      v.arriveTime &&
      (!v.arriveDate || v.arriveDate === v.departDate) &&
      v.arriveTime < v.departTime
    )
      e.arriveTime = 'Arrival is earlier than departure. If you arrive the next day, set the arrival date.';
    for (const k of ['depTz', 'arrTz'])
      if (v[k] && !validTZ(v[k])) e[k] = 'Use a name like Asia/Kolkata, or leave it empty.';
  }
  return e;
}

// Suggestions under a place field, and a small tag once one is chosen: 📍 Puri, Odisha, India · Map · ✕
function placeTag(wrap, input, f, v, env) {
  const list = h('div', { class: 'suggest', role: 'listbox', hidden: true });
  const tag = h('div', { class: 'geo-tag', hidden: true });
  wrap.append(list, tag);
  let timer,
    ticket = 0;
  const showTag = () => {
    const g = decodeGeo(v[f.geo]);
    tag.hidden = !g;
    tag.replaceChildren();
    if (g)
      tag.append(
        h('span', {}, `📍 ${g.label}`),
        ' ',
        h('a', { href: mapLink(g), target: '_blank', rel: 'noopener' }, 'Map'),
        ' ',
        h(
          'button',
          {
            type: 'button',
            class: 'x',
            'aria-label': 'Remove the place tag',
            onclick: () => {
              v[f.geo] = '';
              showTag();
            },
          },
          '✕',
        ),
      );
  };
  const close = () => {
    list.hidden = true;
    list.replaceChildren();
  };
  const render = (items, note) => {
    list.replaceChildren();
    items.forEach((p) =>
      list.append(
        h(
          'button',
          {
            type: 'button',
            role: 'option',
            class: 'sg',
            onpointerdown: (e) => e.preventDefault(),
            onclick: () => pick(p),
          },
          h('b', {}, `${p.kind === 'airport' ? '✈️' : p.kind === 'station' ? '🚆' : '📍'} ${p.name}`),
          h(
            'span',
            { class: 'muted small' },
            ` ${p.label === p.name ? '' : p.label.replace(p.name + ', ', '')}${p.online ? ' · online' : ''}`,
          ),
        ),
      ),
    );
    if (note) list.append(h('div', { class: 'muted small sg-note' }, note));
    list.hidden = !items.length && !note;
  };
  function pick(p) {
    if (!p.sure) {
      input.value = p.name;
      v[f.key] = p.name;
    } // keep the spelling typed only when it was recognised as typed
    v[f.geo] = encodeGeo(p);
    showTag();
    close();
    env.onPick?.(f.key, p);
  }
  input.addEventListener('input', () => {
    if (v[f.geo]) {
      v[f.geo] = '';
      showTag();
    } // the text changed, so the old tag no longer applies
    clearTimeout(timer);
    const mine = ++ticket,
      q = input.value.trim();
    if (q.length < 2) return close();
    timer = setTimeout(async () => {
      await loadPlaces();
      if (mine !== ticket) return;
      const ctx = env.ctx();
      const found = suggest(q, { ctx });
      render(found);
      if (!bestOf(found) && env.online() && q.length >= 4) {
        // only guesses offline: ask online too
        if (!found.length) render([], 'Looking online…');
        const more = mergeResults(found, await searchOnline(q, { ctx }));
        if (mine === ticket) render(more, more.length ? '' : 'No match. Your text is kept as typed.');
      }
    }, 150);
  });
  input.addEventListener('blur', () => setTimeout(close, 250));
  showTag();
}

function fieldEl(f, v, errs, inputs, onChange, rerender, env) {
  const wrap = h('div', { class: `field${errs[f.key] ? ' err' : ''}` });
  const id = `f-${f.key}`;
  wrap.append(h('label', { for: id }, f.label));
  let input;
  if (f.type === 'status') {
    wrap.querySelector('label').removeAttribute('for');
    input = h(
      'div',
      { class: 'seg', role: 'group', 'aria-label': f.label },
      Object.entries(STATUSES).map(([k, label]) =>
        h(
          'button',
          {
            type: 'button',
            'aria-pressed': String((v.status || 'planned') === k),
            onclick: (e) => {
              v.status = k;
              [...e.currentTarget.parentNode.children].forEach((b) =>
                b.setAttribute('aria-pressed', String(b === e.currentTarget)),
              );
            },
          },
          label,
        ),
      ),
    );
  } else if (f.type === 'mode') {
    wrap.querySelector('label').removeAttribute('for');
    input = h(
      'div',
      { class: 'seg', role: 'group', 'aria-label': f.label },
      MODE_KEYS.map((k) =>
        h(
          'button',
          {
            type: 'button',
            'aria-pressed': String(v.mode === k),
            onclick: () => {
              v.mode = k;
              onChange('mode');
              rerender();
            },
          },
          `${MODES[k].icon} ${MODES[k].label}`,
        ),
      ),
    );
  } else if (f.type === 'textarea') {
    input = h('textarea', { id, placeholder: f.ph || '' });
    input.value = v[f.key] || '';
  } else {
    input = h('input', {
      id,
      type: f.type,
      placeholder: f.ph || '',
      autocomplete: 'off',
      autocapitalize: f.type === 'text' ? 'words' : 'off',
    });
    input.value = v[f.key] || '';
  }
  if (f.type !== 'status' && f.type !== 'mode') {
    input.addEventListener('input', () => {
      v[f.key] = input.value;
      onChange(f.key);
    });
    inputs[f.key] = input;
  }
  wrap.append(input);
  if (f.geo && env) placeTag(wrap, input, f, v, env);
  if (f.hint) wrap.append(h('div', { class: 'hint' }, f.hint));
  if (errs[f.key]) wrap.append(h('div', { class: 'errmsg', role: 'alert' }, errs[f.key]));
  return wrap;
}

function openEditor({ ctx, kind, tripId, id, initial }) {
  const { store } = ctx;
  const isNew = !id;
  const v = { ...initial };
  let step = 0,
    errs = {},
    sheet;
  const inputs = {};
  const simple = () => store.settings().mode === 'simple';
  const stepsOf = () =>
    (kind === 'stay' ? stayFields() : kind === 'act' ? actFields() : legFields(v.mode)).map((s) => ({
      ...s,
      fields: s.fields.filter((f) => !f.full || !simple()),
    }));
  const root = h('div');
  const geosInTrip = () =>
    [
      ...store.list('stay', (o) => o.tripId === tripId && !o.deleted).map((o) => o.geo),
      ...store.list('act', (o) => o.tripId === tripId && !o.deleted).map((o) => o.geo),
      ...store.list('leg', (o) => o.tripId === tripId && !o.deleted).flatMap((o) => [o.fromGeo, o.toGeo]),
      v.geo,
      v.fromGeo,
      v.toGeo,
    ]
      .map(decodeGeo)
      .filter(Boolean);
  const env = {
    ctx: () => contextOf(geosInTrip()),
    online: () => store.settings().onlinePlaces !== false,
    // A journey that crosses time zones gets both zones filled in, so calendar times are exact.
    onPick: () => {
      if (kind !== 'leg') return;
      const a = decodeGeo(v.fromGeo),
        b = decodeGeo(v.toGeo);
      if (a?.tz && b?.tz && a.tz !== b.tz) {
        if (!v.depTz) v.depTz = a.tz;
        if (!v.arrTz) v.arrTz = b.tz;
        onChange('tz');
      }
    },
  };
  // Keep guessing the arrival date until the person picks one themselves.
  let autoArrive = kind === 'leg' && (!v.arriveDate || v.arriveDate === predictArriveDate(v));
  if (autoArrive && isNew) v.arriveDate = predictArriveDate(v);

  const onChange = (key) => {
    if (kind === 'leg') {
      if (key === 'arriveDate') autoArrive = !v.arriveDate;
      else if (autoArrive && ['departDate', 'departTime', 'arriveTime', 'mode'].includes(key))
        v.arriveDate = predictArriveDate(v);
    }
    if (kind === 'stay' && key === 'startDate' && isISO(v.startDate) && (!isISO(v.endDate) || v.endDate < v.startDate))
      v.endDate = addDays(v.startDate, 1);
    for (const [k, el] of Object.entries(inputs)) if (el.value !== (v[k] || '')) el.value = v[k] || '';
  };
  function save() {
    errs = validate(kind, v, simple());
    if (Object.keys(errs).length) {
      const steps = stepsOf();
      const idx = steps.findIndex((s) => s.fields.some((f) => errs[f.key]));
      if (simple() && idx > -1) step = idx;
      render();
      return;
    }
    const out = { tripId };
    for (const s of stepsOf()) for (const f of s.fields) if (f.type !== 'mode') out[f.key] = trim(v[f.key]) ?? '';
    if (kind === 'leg') {
      out.mode = v.mode;
      out.status = v.status || 'planned';
      for (const k of ['carrier', 'number', 'bookingRef', 'seat']) if (!(k in out)) out[k] = '';
    }
    if (kind === 'stay' || kind === 'act') out.status = v.status || 'planned';
    if (kind === 'leg') for (const k of ['fromGeo', 'toGeo', 'depTz', 'arrTz']) out[k] = v[k] || '';
    else out.geo = v.geo || '';
    if (kind === 'act' && v.seq) out.seq = v.seq;
    if (id) store.set(kind, id, out);
    else store.create(kind, out);
    sheet.close();
    toast(isNew ? 'Added' : 'Saved');
  }
  function nextStep() {
    const steps = stepsOf();
    const e = validate(kind, v, simple());
    errs = Object.fromEntries(Object.entries(e).filter(([k]) => steps[step].fields.some((f) => f.key === k)));
    if (Object.keys(errs).length) return render();
    step += 1;
    render();
    sheet.body.scrollTop = 0;
  }
  function render() {
    const steps = stepsOf();
    if (step >= steps.length) step = steps.length - 1;
    for (const k of Object.keys(inputs)) delete inputs[k];
    root.replaceChildren();
    const sm = simple();
    if (sm) {
      root.append(
        h(
          'div',
          { class: 'progress', 'aria-hidden': 'true' },
          steps.map((_, i) => h('i', { class: i <= step ? 'on' : '' })),
        ),
      );
      root.append(
        h(
          'p',
          { class: 'muted', style: 'margin:0 0 10px' },
          `Step ${step + 1} of ${steps.length}: ${steps[step].title}`,
        ),
      );
    }
    (sm ? [steps[step]] : steps).forEach((s) => {
      if (!sm) root.append(h('h3', { style: 'margin:16px 0 10px' }, s.title));
      s.fields.forEach((f) => root.append(fieldEl(f, v, errs, inputs, onChange, render, env)));
    });
    const last = !sm || step === steps.length - 1;
    root.append(
      h(
        'div',
        { class: 'row end' },
        sm &&
          step > 0 &&
          h(
            'button',
            {
              class: 'btn',
              type: 'button',
              onclick: () => {
                step -= 1;
                errs = {};
                render();
              },
            },
            'Back',
          ),
        last
          ? h('button', { class: 'btn primary', type: 'button', onclick: save }, isNew ? 'Add to trip' : 'Save changes')
          : h('button', { class: 'btn primary', type: 'button', onclick: nextStep }, 'Next'),
      ),
    );
    if (!isNew) {
      const item = { id, ...v, tripId };
      const ev = eventFor(kind, item);
      root.append(
        h('hr', { style: 'border:0;border-top:1px solid var(--line);margin:20px 0 12px' }),
        h(
          'div',
          { class: 'row' },
          ev &&
            h(
              'button',
              {
                class: 'btn small',
                type: 'button',
                onclick: () =>
                  download(
                    `${safeName(ev.summary)}.ics`,
                    buildICS({
                      name: ev.summary,
                      stays: kind === 'stay' ? [item] : [],
                      legs: kind === 'leg' ? [item] : [],
                      acts: kind === 'act' ? [item] : [],
                    }),
                    'text/calendar',
                  ),
              },
              '📅 Add to my calendar',
            ),
          ev &&
            h(
              'a',
              {
                class: 'btn small',
                style: 'display:inline-flex;align-items:center;text-decoration:none',
                href: googleLink(ev),
                target: '_blank',
                rel: 'noopener',
              },
              'Google Calendar',
            ),
          kind === 'leg' &&
            h(
              'button',
              {
                class: 'btn small',
                type: 'button',
                onclick: () => {
                  sheet.close();
                  openLegForm(ctx, {
                    tripId,
                    mode: v.mode,
                    initial: {
                      ...defaultsFor(store, tripId, 'leg', isISO(v.arriveDate) ? v.arriveDate : v.departDate),
                      from: v.to,
                      to: v.from,
                      fromGeo: v.toGeo || '',
                      toGeo: v.fromGeo || '',
                      departDate: '',
                      status: 'planned',
                    },
                  });
                },
              },
              '↩ Add return journey',
            ),
          h(
            'button',
            {
              class: 'btn small danger',
              type: 'button',
              onclick: async () => {
                if (
                  !(await confirmSheet({
                    title: 'Delete this?',
                    message: 'It will move to the trash, where you can bring it back.',
                    yes: 'Delete',
                    danger: true,
                  }))
                )
                  return;
                store.remove(kind, id);
                sheet.close();
                toast('Deleted', { action: 'Undo', onAction: () => store.restore(kind, id) });
              },
            },
            '🗑 Delete',
          ),
        ),
      );
    }
  }
  const title =
    kind === 'stay'
      ? isNew
        ? 'Add a place to stay'
        : 'Edit stay'
      : kind === 'act'
        ? isNew
          ? 'Add an activity'
          : 'Edit activity'
        : `${isNew ? 'Add' : 'Edit'} ${modeOf(v.mode).label.toLowerCase()}`;
  sheet = openSheet({
    title: `${kind === 'stay' ? '🏨' : kind === 'act' ? '📍' : modeOf(v.mode).icon} ${title}`,
    content: root,
  });
  render();
}

export function openStayForm(ctx, { tripId, id, date, initial }) {
  const base = id ? ctx.store.get(id) : { ...defaultsFor(ctx.store, tripId, 'stay', date), ...(initial || {}) };
  openEditor({ ctx, kind: 'stay', tripId, id, initial: base });
}
export function openLegForm(ctx, { tripId, id, mode = 'flight', date, initial }) {
  const base = id ? ctx.store.get(id) : { ...defaultsFor(ctx.store, tripId, 'leg', date), mode, ...(initial || {}) };
  if (!base.mode) base.mode = mode;
  openEditor({ ctx, kind: 'leg', tripId, id, initial: base });
}
export function openActForm(ctx, { tripId, id, date, initial }) {
  const base = id ? ctx.store.get(id) : { ...defaultsFor(ctx.store, tripId, 'act', date), ...(initial || {}) };
  openEditor({ ctx, kind: 'act', tripId, id, initial: base });
}
export function openItem(ctx, kind, item) {
  if (kind === 'act') openActForm(ctx, { tripId: item.tripId, id: item.id });
  else if (kind === 'stay') openStayForm(ctx, { tripId: item.tripId, id: item.id });
  else openLegForm(ctx, { tripId: item.tripId, id: item.id });
}

export function openAddChooser(ctx, { tripId, date, onQuickPlan }) {
  const s = openSheet({
    title: date ? `Add on ${longDate(date)}` : 'What would you like to add?',
    content: h(
      'div',
      {},
      h(
        'div',
        { class: 'tiles' },
        h(
          'button',
          {
            class: 'tile',
            onclick: () => {
              s.close();
              openStayForm(ctx, { tripId, date });
            },
          },
          h('span', { class: 'e' }, '🏨'),
          'Place to stay',
        ),
        MODE_KEYS.map((k) =>
          h(
            'button',
            {
              class: 'tile',
              onclick: () => {
                s.close();
                openLegForm(ctx, { tripId, mode: k, date });
              },
            },
            h('span', { class: 'e' }, MODES[k].icon),
            k === 'other' ? 'Ferry or other' : k === 'trek' ? 'Trek or walk' : MODES[k].label,
          ),
        ),
        h(
          'button',
          {
            class: 'tile',
            onclick: () => {
              s.close();
              openActForm(ctx, { tripId, date });
            },
          },
          h('span', { class: 'e' }, '📍'),
          'Activity or visit',
        ),
        h(
          'button',
          {
            class: 'tile',
            style: 'grid-column:1/-1;min-height:70px',
            onclick: () => {
              s.close();
              onQuickPlan();
            },
          },
          h('span', {}, '📋 Paste a list of places and dates'),
        ),
      ),
    ),
  });
}
