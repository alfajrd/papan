/* Papan dark/light switch. Load in <head> (not deferred) so the theme is set before the page paints.
   No choice saved → follows the computer's setting; a click saves the choice for every Papan page on this device. */
(function () {
  var KEY = 'papan-theme', root = document.documentElement;
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function saved() { try { var v = localStorage.getItem(KEY); return v === 'dark' || v === 'light' ? v : null; } catch (e) { return null; } }
  function current() { return saved() || (mq && mq.matches ? 'dark' : 'light'); }
  var SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6l1.4 1.4M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4L6 18M18 6l1.4-1.4"/></svg>';
  var MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg>';
  var btn = null;
  function paint() {
    var t = current();
    root.setAttribute('data-theme', t);
    if (btn) {
      btn.innerHTML = t === 'dark' ? SUN : MOON;
      btn.title = t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
      btn.setAttribute('aria-label', btn.title);
      btn.setAttribute('aria-pressed', t === 'dark' ? 'true' : 'false');
    }
  }
  paint();
  if (mq) { var on = function () { if (!saved()) paint(); }; if (mq.addEventListener) mq.addEventListener('change', on); else if (mq.addListener) mq.addListener(on); }
  window.addEventListener('storage', function (e) { if (e.key === KEY) paint(); });  // other Papan tabs follow

  function mount() {
    if (btn || !document.body) return;
    btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'theme-toggle'; btn.id = 'theme-toggle';
    btn.addEventListener('click', function () {
      try { localStorage.setItem(KEY, current() === 'dark' ? 'light' : 'dark'); } catch (e) {}
      paint();
    });
    var own = document.querySelector('[data-theme-slot]');  // a page can say where the switch goes
    if (own) { own.insertBefore(btn, own.firstChild); paint(); return; }
    var bar = document.querySelector('.topbar');
    var slot = bar && (bar.querySelector('.topbar-actions') || bar.querySelector('.top-right') || bar.lastElementChild);
    if (slot && slot !== bar.firstElementChild) slot.insertBefore(btn, slot.firstChild);
    else if (bar) bar.appendChild(btn);
    else { btn.classList.add('floating'); document.body.appendChild(btn); }
    paint();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  window.PapanTheme = { current: current };
})();
