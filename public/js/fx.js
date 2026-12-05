// Small visual touches: light and dark theme, count-up numbers, a time-of-day greeting.
const KEY = 'routeplot.theme';
export const THEMES = [
  ['auto', 'Auto', '🌗'],
  ['light', 'Light', '☀️'],
  ['dark', 'Dark', '🌙'],
];
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function getTheme() {
  try {
    const t = localStorage.getItem(KEY);
    return t === 'light' || t === 'dark' ? t : 'auto';
  } catch {
    return 'auto';
  }
}
export function setTheme(t) {
  const root = document.documentElement;
  try {
    if (t === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, t);
  } catch {
    /* ignore */
  }
  if (t === 'auto') delete root.dataset.theme;
  else root.dataset.theme = t;
  const dark = t === 'dark' || (t === 'auto' && matchMedia('(prefers-color-scheme: dark)').matches);
  const m = document.querySelector('meta[name=theme-color]');
  if (m) m.content = dark ? '#0b1215' : '#0f766e';
}
export const nextTheme = () => THEMES[(THEMES.findIndex((x) => x[0] === getTheme()) + 1) % THEMES.length];

// Counts a number up from zero (skipped when the person prefers less motion).
export function countUp(el, to, ms = 700) {
  if (reducedMotion() || !(to > 0)) {
    el.textContent = String(to);
    return;
  }
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / ms);
    el.textContent = String(Math.round(to * (1 - Math.pow(1 - k, 3))));
    if (k < 1) requestAnimationFrame(step);
  };
  el.textContent = '0';
  requestAnimationFrame(step);
}

export function greeting(d = new Date()) {
  const h = d.getHours();
  return h < 5
    ? 'Late night planning'
    : h < 12
      ? 'Good morning'
      : h < 17
        ? 'Good afternoon'
        : h < 21
          ? 'Good evening'
          : 'Good night';
}
