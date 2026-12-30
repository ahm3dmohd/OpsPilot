// Small progressive enhancements. Every page works without this file.
(function () {
  // Theme toggle (light/dark), remembered per browser.
  var toggle = document.getElementById('themeToggle');
  function syncLabel() {
    if (!toggle) return;
    var dark = document.documentElement.classList.contains('dark');
    toggle.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  }
  if (toggle) {
    syncLabel();
    toggle.addEventListener('click', function () {
      // Cross-fade the colours instead of snapping (see .theme-switching).
      var root = document.documentElement;
      root.classList.add('theme-switching');
      setTimeout(function () { root.classList.remove('theme-switching'); }, 300);
      var dark = root.classList.toggle('dark');
      try { localStorage.setItem('opspilot-theme', dark ? 'dark' : 'light'); } catch (e) {}
      syncLabel();
    });
  }

  // Mobile sidebar.
  var sidebar = document.getElementById('sidebar');
  var scrim = document.getElementById('sidebarScrim');
  var menu = document.getElementById('menuButton');
  function setMenu(open) {
    if (!sidebar) return;
    sidebar.dataset.open = String(open);
    scrim.classList.toggle('hidden', !open);
    menu.setAttribute('aria-expanded', String(open));
  }
  if (menu) menu.addEventListener('click', function () { setMenu(sidebar.dataset.open !== 'true'); });
  if (scrim) scrim.addEventListener('click', function () { setMenu(false); });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') setMenu(false);
    // "/" focuses search, unless you're already typing somewhere.
    var typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) || document.activeElement.isContentEditable;
    if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey) {
      var search = document.getElementById('globalSearch');
      if (search) { e.preventDefault(); search.focus(); }
    }
  });

  // Make whole strip rows/linked rows keyboard-free clickable without
  // nesting links: rows with data-href navigate on click.
  document.addEventListener('click', function (e) {
    var row = e.target.closest('[data-href]');
    if (row && !e.target.closest('a, button, input, select, textarea, form')) window.location = row.dataset.href;
  });

  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ?done= only exists to show a confirmation once; drop it from the
  // address bar so a refresh or a copied link doesn't show it again.
  if (/[?&]done=/.test(location.search) && history.replaceState) {
    var params = new URLSearchParams(location.search);
    params.delete('done');
    var qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  }

  // Busy buttons: once a form submits, its button shows a spinner (and an
  // optional data-busy-label) so a slow POST doesn't feel dead, and a second
  // click can't submit it twice. The button isn't disabled, because a
  // disabled submitter drops its name/value from the form data.
  function textNode(el) {
    for (var n = el.lastChild; n; n = n.previousSibling) if (n.nodeType === 3 && n.nodeValue.trim()) return n;
    return null;
  }
  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (form.dataset.submitting) { e.preventDefault(); return; }
    form.dataset.submitting = 'true';
    var btn = e.submitter || form.querySelector('[type="submit"]');
    if (!btn) return;
    btn.setAttribute('data-busy', '');
    btn.setAttribute('aria-busy', 'true');
    var label = btn.dataset.busyLabel && textNode(btn);
    if (label) { btn.dataset.idleLabel = label.nodeValue; label.nodeValue = ' ' + btn.dataset.busyLabel; }
  });
  // Coming back with the Back button restores the page from cache, busy
  // state and all, so reset it.
  window.addEventListener('pageshow', function () {
    document.querySelectorAll('form[data-submitting]').forEach(function (f) { delete f.dataset.submitting; });
    document.querySelectorAll('[data-busy]').forEach(function (b) {
      b.removeAttribute('data-busy');
      b.removeAttribute('aria-busy');
      var label = b.dataset.idleLabel && textNode(b);
      if (label) label.nodeValue = b.dataset.idleLabel;
    });
  });

  // Staggered lists: number the children so CSS can delay each one.
  // Capped, so a long list doesn't take seconds to appear.
  document.querySelectorAll('.stagger').forEach(function (list) {
    Array.prototype.forEach.call(list.children, function (child, i) {
      child.style.setProperty('--i', Math.min(i, 10));
    });
  });

  // Dashboard numbers count up from zero.
  if (!reduceMotion) {
    document.querySelectorAll('.gauge-value').forEach(function (el) {
      var target = parseInt(el.textContent, 10);
      if (!(target > 0) || String(target) !== el.textContent.trim()) return;
      var start = null, ms = Math.min(900, 400 + target * 20);
      el.textContent = '0';
      requestAnimationFrame(function step(now) {
        if (start === null) start = now;
        var t = Math.min(1, (now - start) / ms);
        el.textContent = Math.round(target * (1 - Math.pow(1 - t, 3)));
        if (t < 1) requestAnimationFrame(step);
      });
    });
  }

  // Toasts: the close button dismisses early; once the exit animation
  // ends the toast is removed so it can't sit invisibly over the page.
  document.querySelectorAll('.toast').forEach(function (toast) {
    function remove() { toast.remove(); }
    toast.addEventListener('animationend', function (e) { if (e.animationName === 'toast-out') remove(); });
    var close = toast.querySelector('[data-dismiss]');
    if (close) { close.hidden = false; close.addEventListener('click', remove); }
  });
})();
