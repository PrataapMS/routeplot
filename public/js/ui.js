// Tiny DOM helpers. Text is always added as text nodes, never as HTML, so nothing typed in a trip can run as code.
export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'style')
      el.style.cssText = v; // CSSOM, not an attribute, so a strict Content-Security-Policy allows it
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'hidden') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = (c) => {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c.nodeType ? c : document.createTextNode(String(c)));
  };
  kids.forEach(add);
  return el;
}

export function toast(msg, { action, onAction, ms = action ? 6000 : 3500 } = {}) {
  const root = document.getElementById('toast-root');
  root.replaceChildren(); // one message at a time
  const t = h(
    'div',
    { class: 'toast', role: 'status' },
    h('span', {}, msg),
    action &&
      h(
        'button',
        {
          class: 'toast-act',
          onclick: () => {
            onAction?.();
            t.remove();
          },
        },
        action,
      ),
  );
  root.append(t);
  setTimeout(() => t.remove(), ms);
}

let sheetDepth = 0;
export function openSheet({ title, content, onClose, size = '' }) {
  const root = document.getElementById('sheet-root');
  const prevFocus = document.activeElement;
  const close = () => {
    overlay.remove();
    sheetDepth = Math.max(0, sheetDepth - 1);
    if (!sheetDepth) document.body.classList.remove('noscroll');
    document.removeEventListener('keydown', onKey);
    prevFocus?.focus?.();
    onClose?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && overlay === [...root.children].pop()) close();
  };
  const body = h('div', { class: 'sheet-body' }, content);
  const sheet = h(
    'div',
    { class: `sheet ${size}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title || 'Dialog' },
    h(
      'div',
      { class: 'sheet-head' },
      h('h2', {}, title || ''),
      h('button', { class: 'icon-btn', 'aria-label': 'Close', onclick: close }, '✕'),
    ),
    body,
  );
  const overlay = h(
    'div',
    {
      class: 'overlay',
      onclick: (e) => {
        if (e.target === overlay) close();
      },
    },
    sheet,
  );
  root.append(overlay);
  sheetDepth += 1;
  document.body.classList.add('noscroll');
  document.addEventListener('keydown', onKey);
  setTimeout(() => (sheet.querySelector('[autofocus], input, textarea, button.primary') || sheet).focus?.(), 30);
  return { close, el: sheet, body };
}
export function confirmSheet({ title, message, yes = 'Yes', no = 'Cancel', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const s = openSheet({
      title,
      onClose: () => {
        if (!done) resolve(false);
      },
      content: h(
        'div',
        {},
        h('p', { class: 'big' }, message),
        h(
          'div',
          { class: 'row end' },
          h(
            'button',
            {
              class: 'btn',
              onclick: () => {
                done = true;
                s.close();
                resolve(false);
              },
            },
            no,
          ),
          h(
            'button',
            {
              class: `btn ${danger ? 'danger' : 'primary'}`,
              onclick: () => {
                done = true;
                s.close();
                resolve(true);
              },
            },
            yes,
          ),
        ),
      ),
    });
  });
}
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: 'position:fixed;opacity:0' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      /* ignore */
    }
    ta.remove();
    return ok;
  }
}
export function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export const safeName = (s) =>
  String(s || 'trip')
    .replace(/[^\p{L}\p{N} ._-]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60) || 'trip';
