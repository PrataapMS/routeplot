import { h, openSheet, toast } from './ui.js';
import { parse, connectStays } from './quickplan.js';
import { MODES, MODE_KEYS, modeOf, legRoute, predictArriveDate } from './transport.js';
import { todayISO, rangeLabel, shortDate, time12, isISO, addDays } from './dates.js';
import { tripStays, tripLegs, tripActs } from './selectors.js';
import { loadPlaces, suggest, searchOnline, contextOf, encodeGeo, decodeGeo, isSure, mergeResults } from './places.js';

const EXAMPLE = `Trip: Odisha with family
- Flight BLR to BBI 25 Dec 6:30am
- Puri 25-28 Dec
- Konark 28 Dec - 30 Dec
- Train 12864: Bhubaneswar to Bangalore, 30 Dec 9pm`;
const ITINERARY = `Rajasthan highlights
Day 1 – 10-Jan-2027
Pickup from Jaipur airport at 10am, Travel to Jaipur, Hawa Mahal, City Palace, Jantar Mantar
Day 2 – 11-Jan-2027
Amber Fort at 9am, Jal Mahal, Nahargarh Fort sunset, Bapu Bazaar shopping
Day 3 – 12-Jan-2027
Drive from Jaipur to Jodhpur
Drive distance: 335 km | Drive duration: 6 hr | Pick up Time: 8.30 am
Mehrangarh Fort, Clock Tower market
Day 4 – 13-Jan-2027
Jaswant Thada
Drive from Jodhpur to Udaipur
Drive distance: 255 km | Drive duration: 5 hr | Drop off Time: 5 pm
Day 5 – 14-Jan-2027
City Palace Udaipur, Lake Pichola boat ride at 4pm, Drop to Udaipur airport at 7pm`;

export function openQuickPlan(ctx, { tripId = null, onDone } = {}) {
  const { store } = ctx;
  const ref = todayISO();
  let result = { name: '', items: [], warnings: [] };
  let connect = false,
    connectMode = 'car',
    tripName = '',
    day1 = '';
  const ta = h('textarea', {
    rows: 7,
    placeholder: 'One place or journey per line…',
    'aria-label': 'Your list',
    style: 'min-height:150px',
  });
  const preview = h('div', { 'aria-live': 'polite' });
  const nameInput = h('input', { type: 'text', placeholder: 'Trip name', 'aria-label': 'Trip name' });
  const nameField = h('div', { class: 'field', hidden: tripId != null }, h('label', {}, 'Trip name'), nameInput);
  nameInput.addEventListener('input', () => {
    tripName = nameInput.value;
  });
  const go = h('button', { class: 'btn primary', type: 'button', disabled: true }, 'Add to trip');
  let timer;
  // Recognise the places in the list. Offline first; unknown ones are looked up online if that is switched on.
  let tagRun = 0;
  const geoOf = (i, k) => {
    const t = i.tag?.[k];
    return t ? encodeGeo(t.cands[t.pick]) : '';
  };
  async function tagAll() {
    const mine = ++tagRun;
    await loadPlaces();
    if (mine !== tagRun) return;
    const targets = [];
    for (const i of result.items) {
      if (i.kind === 'stay') targets.push([i, 'place']);
      else if (i.kind === 'act') {
        if (i.place) targets.push([i, 'place']);
      } else {
        if (i.from) targets.push([i, 'from']);
        if (i.to) targets.push([i, 'to']);
      }
    }
    const names = [...new Set(targets.map(([i, k]) => i[k]))];
    let found = new Map(names.map((n) => [n, suggest(n)]));
    // places that clearly mean one thing tell us where this trip is, which settles the ambiguous ones
    const sure = [...found.values()]
      .filter((c) => c[0]?.sure && (c.length === 1 || !c[1].sure || c[0].score - c[1].score > 25))
      .map((c) => c[0]);
    const known = tripId
      ? [
          ...tripStays(store, tripId).map((s) => s.geo),
          ...tripActs(store, tripId).map((a) => a.geo),
          ...tripLegs(store, tripId).flatMap((l) => [l.fromGeo, l.toGeo]),
        ]
          .map(decodeGeo)
          .filter(Boolean)
      : [];
    const ctx = contextOf([...sure, ...known]);
    if (ctx) found = new Map(names.map((n) => [n, suggest(n, { ctx })]));
    // tag only what was recognised for sure; a guess stays untagged (the plain name is kept) rather than pointing at the wrong place
    const apply = () => {
      for (const [i, k] of targets) {
        const c = found.get(i[k]) || [];
        if (isSure(c[0])) (i.tag ||= {})[k] = { cands: c.slice(0, 4), pick: i.tag?.[k]?.pick || 0 };
        else if (i.tag) delete i.tag[k];
      }
      draw();
    };
    apply();
    if (store.settings().onlinePlaces === false) return;
    for (const n of names.filter((x) => !isSure(found.get(x)[0]) && x.length >= 4).slice(0, 10)) {
      const c = await searchOnline(n, { ctx });
      if (mine !== tagRun) return;
      if (c.length) {
        found.set(n, mergeResults(found.get(n), c));
        apply();
      }
    }
  }
  // a journey between two time zones gets both, so calendar times are exact
  const zonesFor = (i) => {
    const a = decodeGeo(geoOf(i, 'from')),
      b = decodeGeo(geoOf(i, 'to'));
    return a?.tz && b?.tz && a.tz !== b.tz ? { depTz: a.tz, arrTz: b.tz } : {};
  };
  const recompute = () => {
    result = parse(ta.value, ref, { day1 });
    tagAll();
    if (!tripId && !tripName && result.name) {
      tripName = result.name;
      nameInput.value = tripName;
    }
    draw();
  };
  const valid = () => result.items.filter((i) => !i.problems.length);
  const problemsOf = (i) => {
    const p = [];
    if (i.kind === 'stay') {
      if (!i.place) p.push('Add a place name.');
      if (!isISO(i.startDate)) p.push('No date found. Pick one.');
    } else if (i.kind === 'act') {
      if (!i.title) p.push('Add a name.');
      if (!isISO(i.date)) p.push('No date found. Pick one.');
    } else if (!isISO(i.departDate)) p.push('No date found. Pick one.');
    return p;
  };
  function row(i) {
    const m = i.kind === 'leg' ? modeOf(i.mode) : null;
    const title =
      i.kind === 'act'
        ? `📍 ${i.title || '(no name)'}`
        : i.kind === 'stay'
          ? `🏨 ${i.place || '(no name)'}`
          : `${m.icon} ${m.label}${i.number ? ' ' + i.number : ''}: ${legRoute(i)}`;
    const when =
      i.kind === 'act'
        ? isISO(i.date)
          ? `${shortDate(i.date)}${i.time ? ' at ' + time12(i.time) : ''}${i.place ? ' · ' + i.place : ''}`
          : ''
        : i.kind === 'stay'
          ? isISO(i.startDate)
            ? rangeLabel(i.startDate, i.endDate)
            : ''
          : isISO(i.departDate)
            ? `${shortDate(i.departDate)}${i.departTime ? ' at ' + time12(i.departTime) : ''}${i.arriveTime ? (i.departTime ? ' → ' : ', arrive ') + time12(i.arriveTime) : ''}${isISO(i.arriveDate) && i.arriveDate !== i.departDate ? ` (next day, ${shortDate(i.arriveDate)})` : ''}`
            : '';
    const dateKey = i.kind === 'stay' ? 'startDate' : i.kind === 'act' ? 'date' : 'departDate';
    const fix =
      !result.needsDay1 &&
      !isISO(i[dateKey]) &&
      h('input', {
        type: 'date',
        'aria-label': 'Pick a date',
        style: 'margin-top:6px',
        onchange: (e) => {
          i[dateKey] = e.target.value;
          if (i.kind === 'stay') i.endDate = i.endDate || addDays(e.target.value, 1);
          i.problems = problemsOf(i);
          draw();
        },
      });
    const handle = h(
      'button',
      {
        class: 'grip',
        type: 'button',
        'aria-label': 'Move. Drag, or use the up and down arrow keys.',
        title: 'Drag to move',
        onpointerdown: (e) => startDrag(e, handle.closest('.prev-row'), i),
        onkeydown: (e) => {
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            nudge(i, e.key === 'ArrowUp' ? -1 : 1);
          }
        },
      },
      '⠿',
    );
    const tags = Object.entries(i.tag || {}).map(([k, t]) =>
      t.cands.length > 1
        ? h(
            'select',
            {
              class: 'tagsel',
              'aria-label': `Which ${k === 'to' ? 'destination' : k === 'from' ? 'starting point' : 'place'}?`,
              onchange: (e) => {
                t.pick = +e.target.value;
                draw();
              },
            },
            t.cands.map((c, n) => h('option', { value: String(n), selected: n === t.pick }, `${c.label}`)),
          )
        : h('div', { class: 'muted small' }, `📍 ${t.cands[0].label}`),
    );
    return h(
      'div',
      { class: 'prev-row', 'data-id': String(i.id) },
      handle,
      h(
        'div',
        { style: 'flex:1;min-width:0' },
        h('div', { style: 'font-weight:800' }, title),
        h('div', { class: 'muted' }, when || 'No date yet'),
        tags,
        i.memo &&
          h('div', { class: 'muted small', style: 'white-space:pre-line;max-height:4.5em;overflow:hidden' }, i.memo),
        (i.problems || []).map((p) => h('div', { class: 'errmsg' }, p)),
        fix,
      ),
    );
  }
  const dateOf = (i) => (i.kind === 'stay' ? i.startDate : i.kind === 'act' ? i.date : i.departDate);
  function dayRows() {
    if (!result.itinerary) return result.items.map(row);
    const out = [];
    let last = null;
    for (const i of result.items) {
      const d = dateOf(i);
      if (d !== last && i.kind !== 'stay') {
        out.push(h('div', { class: 'day-hd' }, isISO(d) ? shortDate(d) : 'No date'));
        last = d;
      }
      out.push(row(i));
    }
    return out;
  }
  // Put `item` at its new place. In an itinerary it also joins the day it was dropped into.
  function place(arr, item) {
    if (result.itinerary && item.kind !== 'stay') {
      const k = arr.indexOf(item);
      const near = [...arr.slice(0, k).reverse(), ...arr.slice(k + 1)].find(
        (x) => x.kind !== 'stay' && isISO(dateOf(x)),
      );
      if (near && dateOf(near) !== dateOf(item)) {
        if (item.kind === 'act') item.date = dateOf(near);
        else {
          item.departDate = dateOf(near);
          item.arriveDate = predictArriveDate(item);
        }
        item.problems = problemsOf(item);
      }
    }
    let n = 0;
    arr.forEach((x, idx) => {
      x.id = idx;
      if (x.kind !== 'stay') x.seq = ++n;
    });
    result.items = arr;
    draw();
  }
  function nudge(item, by) {
    const arr = result.items.slice(),
      k = arr.indexOf(item),
      j = k + by;
    if (j < 0 || j >= arr.length) return;
    arr.splice(k, 1);
    arr.splice(j, 0, item);
    place(arr, item);
    preview.querySelector(`[data-id="${item.id}"] .grip`)?.focus();
  }
  function startDrag(e, rowEl, item) {
    e.preventDefault();
    const grip = e.currentTarget,
      list = rowEl.parentNode;
    grip.setPointerCapture(e.pointerId);
    rowEl.classList.add('dragging');
    const move = (ev) => {
      const others = [...list.querySelectorAll('.prev-row')].filter((r) => r !== rowEl);
      const after = others.find((r) => {
        const b = r.getBoundingClientRect();
        return ev.clientY < b.top + b.height / 2;
      });
      if (after) {
        if (rowEl.nextElementSibling !== after) list.insertBefore(rowEl, after);
      } else if (list.lastElementChild !== rowEl) list.append(rowEl);
      const b = rowEl.getBoundingClientRect(),
        vh = window.innerHeight;
      if (b.top < 60 || b.bottom > vh - 60) rowEl.scrollIntoView({ block: 'nearest' });
    };
    const up = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      grip.removeEventListener('pointercancel', up);
      const byId = new Map(result.items.map((x) => [String(x.id), x]));
      const arr = [...list.querySelectorAll('.prev-row')].map((r) => byId.get(r.dataset.id));
      place(arr, item);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
    grip.addEventListener('pointercancel', up);
  }
  function draw() {
    preview.replaceChildren();
    if (!ta.value.trim()) {
      go.disabled = true;
      return;
    }
    const ok = valid();
    if (result.itinerary && (result.needsDay1 || day1)) {
      const pick = h('input', {
        type: 'date',
        value: day1,
        'aria-label': 'Date of Day 1',
        onchange: (e) => {
          day1 = e.target.value;
          recompute();
        },
      });
      preview.append(
        h(
          'div',
          { class: 'field', style: 'margin-top:12px' },
          h('label', {}, 'When is Day 1?'),
          pick,
          h(
            'div',
            { class: 'hint' },
            'This itinerary has no dates. Pick the first day and the rest are counted from it.',
          ),
        ),
      );
    }
    preview.append(
      h(
        'h3',
        { style: 'margin:16px 0 4px' },
        result.items.length ? `Here is what I understood (${result.items.length})` : 'I could not find anything yet',
      ),
      result.items.length > 1 &&
        h(
          'p',
          { class: 'muted small', style: 'margin:0 0 6px' },
          'Drag ⠿ to put things in the right order. Moving an item under another day moves it to that day.',
        ),
      h('div', { class: 'card', id: 'prev-list' }, dayRows()),
    );
    result.warnings.forEach((w) =>
      preview.append(
        h(
          'div',
          { class: w.level === 'warn' ? 'warn' : 'info' },
          h('b', {}, w.line.length > 40 ? w.line.slice(0, 40) + '…' : w.line),
          ': ',
          w.text,
        ),
      ),
    );
    if (!result.itinerary && result.items.some((i) => i.kind === 'stay')) {
      preview.append(
        h(
          'div',
          { class: 'card', style: 'margin-top:10px' },
          h(
            'label',
            { class: 'switch' },
            h('input', {
              type: 'checkbox',
              checked: connect,
              onchange: (e) => {
                connect = e.target.checked;
                draw();
              },
            }),
            h('span', {}, 'Also add the journey between places'),
          ),
          connect &&
            h(
              'div',
              { class: 'seg', role: 'group', 'aria-label': 'Travel by' },
              MODE_KEYS.map((k) =>
                h(
                  'button',
                  {
                    type: 'button',
                    'aria-pressed': String(connectMode === k),
                    onclick: () => {
                      connectMode = k;
                      draw();
                    },
                  },
                  `${MODES[k].icon} ${MODES[k].label}`,
                ),
              ),
            ),
          connect &&
            h(
              'div',
              { class: 'muted small', style: 'margin-top:6px' },
              'Added on the day you move from one place to the next. You can set times later.',
            ),
        ),
      );
    }
    go.disabled = !ok.length;
    go.textContent = tripId ? `Add ${ok.length} to trip` : `Create trip with ${ok.length}`;
  }
  ta.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(recompute, 250);
  });

  go.addEventListener('click', () => {
    const ok = valid();
    if (!ok.length) return;
    let id = tripId;
    if (!id)
      id = store.create('trip', {
        name: (tripName || result.name || 'My trip').trim(),
        startDate: '',
        endDate: '',
        notes: '',
      });
    const haveStay = new Set(tripStays(store, id).map((s) => `${(s.place || '').toLowerCase()}|${s.startDate}`));
    const haveAct = new Set(tripActs(store, id).map((a) => `${(a.title || '').toLowerCase()}|${a.date}`));
    const haveLeg = new Set(
      tripLegs(store, id).map(
        (l) => `${l.mode}|${(l.from || '').toLowerCase()}|${(l.to || '').toLowerCase()}|${l.departDate}`,
      ),
    );
    const extra = connect && !result.itinerary ? connectStays(ok, connectMode) : [];
    let added = 0,
      skipped = 0;
    for (const i of [...ok, ...extra]) {
      if (i.kind === 'stay') {
        const k = `${i.place.toLowerCase()}|${i.startDate}`;
        if (haveStay.has(k)) {
          skipped++;
          continue;
        }
        haveStay.add(k);
        store.create('stay', {
          tripId: id,
          geo: geoOf(i, 'place'),
          place: i.place,
          startDate: i.startDate,
          endDate: i.endDate || i.startDate,
          address: '',
          status: 'planned',
          notes: i.memo || '',
        });
      } else if (i.kind === 'act') {
        const k = `${i.title.toLowerCase()}|${i.date}`;
        if (haveAct.has(k)) {
          skipped++;
          continue;
        }
        haveAct.add(k);
        store.create('act', {
          tripId: id,
          geo: geoOf(i, 'place'),
          title: i.title,
          date: i.date,
          time: i.time || '',
          endTime: i.endTime || '',
          place: i.place || '',
          status: 'planned',
          notes: i.memo || '',
          seq: i.seq || '',
        });
      } else {
        const k = `${i.mode}|${(i.from || '').toLowerCase()}|${(i.to || '').toLowerCase()}|${i.departDate}`;
        if (haveLeg.has(k)) {
          skipped++;
          continue;
        }
        haveLeg.add(k);
        store.create('leg', {
          tripId: id,
          fromGeo: geoOf(i, 'from'),
          toGeo: geoOf(i, 'to'),
          seq: i.seq || '',
          mode: i.mode,
          from: i.from,
          to: i.to,
          number: i.number || '',
          departDate: i.departDate,
          departTime: i.departTime || '',
          arriveDate: i.arriveDate || '',
          arriveTime: i.arriveTime || '',
          status: 'planned',
          notes: i.memo || '',
          carrier: '',
          bookingRef: '',
          seat: '',
          depTz: zonesFor(i).depTz || '',
          arrTz: zonesFor(i).arrTz || '',
        });
      }
      added++;
    }
    s.close();
    const left = result.items.length - ok.length;
    toast(
      `Added ${added}${skipped ? `, ${skipped} already there` : ''}${left ? `, ${left} left out because they need a date` : ''}`,
    );
    onDone?.(id);
  });

  const s = openSheet({
    title: '📋 Paste a list',
    size: 'tall',
    content: h(
      'div',
      {},
      h(
        'p',
        { class: 'muted', style: 'margin-top:0' },
        'Type or paste one place or journey per line, or paste a day-by-day itinerary (Day 1, Day 2, …). Write dates the way you would say them. Years are worked out for you.',
      ),
      nameField,
      ta,
      h(
        'div',
        { class: 'row', style: 'margin-top:8px' },
        h(
          'button',
          {
            class: 'btn small',
            type: 'button',
            onclick: () => {
              ta.value = EXAMPLE;
              recompute();
            },
          },
          'Show an example',
        ),
        h(
          'button',
          {
            class: 'btn small',
            type: 'button',
            onclick: () => {
              ta.value = ITINERARY;
              recompute();
            },
          },
          'Itinerary example',
        ),
      ),
      preview,
      h('div', { class: 'row end' }, go),
    ),
  });
}
