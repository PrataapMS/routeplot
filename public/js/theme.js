// Runs in <head> before first paint so a saved light or dark choice never flashes the wrong colours.
(function () {
  try {
    var t = localStorage.getItem('routeplot.theme');
    if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
    var dark = t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    var m = document.querySelector('meta[name=theme-color]');
    if (m) m.content = dark ? '#0b1215' : '#0f766e';
  } catch (e) {
    /* storage blocked: follow the system */
  }
})();
