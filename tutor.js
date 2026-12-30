/* Papan — the tutor's Board menu (#material-btn) and pasting screenshots. Only the signed-in admin sees or uses it;
   the database refuses these calls from anyone else anyway. Uses window.__papan (board.js) and PapanMaterial (material.js). */
(function () {
  'use strict';
  var S = window.__papan, M = window.PapanMaterial, P = window.Papan;
  var compose = function (dark, pattern) { return dark ? (pattern === 'plain' ? 'black' : 'black-' + pattern) : pattern; };
  var $ = function (s) { return document.querySelector(s); };
  var menu = $('#material-menu'), btn = $('#material-btn'), input = $('#file-input');
  var mode = null, busy = false;
  var WIPE = "Its pages and everyone's marks will be deleted.";

  function here() { var p = S.currentPage && S.currentPage(); return p ? p.dataset.id : null; }
  function hasPages() { return !!(S.material && S.pages.length); }

  function sync() {
    var on = hasPages(), cur = on && S.pages.find(function (p) { return p.id === here(); });
    $('#m-add').textContent = on ? 'Add PDF or image after this page' : 'Start from a PDF or image';
    $('#m-clear').disabled = !S.material;
    var pp = P.paperOf(S.paper);
    $('#m-white').setAttribute('aria-pressed', String(!pp.dark)); $('#m-black').setAttribute('aria-pressed', String(pp.dark));
    $('#m-lines').value = pp.pattern;
    $('#m-normal').setAttribute('aria-pressed', String(!S.wide)); $('#m-wide').setAttribute('aria-pressed', String(!!S.wide));
    ['#m-white', '#m-black', '#m-lines', '#m-normal', '#m-wide'].forEach(function (s) { $(s).disabled = !S.board; });
    $('#m-page-paper').disabled = !cur;
    $('#m-page-paper').value = (cur && (cur.paper || S.paper)) || 'plain';
  }
  function open() {
    sync();
    var r = btn.getBoundingClientRect();
    menu.style.top = (r.bottom + 6) + 'px';
    menu.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
    menu.classList.remove('hidden');
  }
  function close() { menu.classList.add('hidden'); }
  btn.addEventListener('click', function (e) { e.stopPropagation(); if (menu.classList.contains('hidden')) open(); else close(); });
  document.addEventListener('pointerdown', function (e) { if (!menu.contains(e.target) && e.target !== btn && !btn.contains(e.target)) close(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });

  // run one material change at a time, with a notice while it works
  function run(label, fn) {
    if (busy) return Promise.resolve(); busy = true; close();
    S.notice(label);
    return Promise.resolve().then(fn)
      .then(function () { S.hideNotice(label); return S.load(); }, function (e) { S.notice(M.message(e), 6000); if (/gone/.test(e && e.message)) return S.load(); })
      .then(function () { busy = false; }, function () { busy = false; });
  }
  var opts = { send: function (ev, pl) { return S.send(ev, pl); } };
  function add(file, atEnd) {
    if (!hasPages()) return run('Adding ' + (file.name || 'the file') + '…', function () { return M.start(S.net, S.token, file, opts); });
    var after = atEnd ? null : here();
    return run('Adding ' + (file.name || 'the file') + '…', function () { return M.addFile(S.net, S.token, S.material.id, after, file, opts); });
  }
  function replace(file) {
    return run(file ? 'Starting a new board…' : 'Starting a blank board…', function () { return M.start(S.net, S.token, file, opts); });
  }

  $('#m-add').addEventListener('click', function () { mode = 'add'; close(); input.click(); });
  // + Add PDF or image under the last page: adds at the end
  document.querySelector('#pages').addEventListener('click', function (e) { if (e.target.closest('#add-file')) { mode = 'end'; input.click(); } });
  $('#m-new').addEventListener('click', function () {
    if (S.material && !confirm('Start a new board from a file? ' + WIPE)) return;
    mode = 'new'; close(); input.click();
  });
  $('#m-blank').addEventListener('click', function () {
    if (S.material && !confirm('Start a new blank board? ' + WIPE)) return;
    replace(null);
  });
  $('#m-clear').addEventListener('click', function () {
    if (!confirm('Clear this board? ' + WIPE + ' The link keeps working.')) return;
    run('Clearing…', function () { return M.clear(S.net, S.token, opts); });
  });
  input.addEventListener('change', function () {
    var f = input.files[0], m = mode; input.value = ''; mode = null;
    if (!f) return;
    if (m === 'new') replace(f); else add(f, m === 'end');
  });

  function paper(page, value) {
    run('Changing the paper…', function () {
      return S.net.rpc('papan_board_set_paper', { p_token: S.token, p_page: page, p_paper: value })
        .then(function () { return S.send('paper', {}); });
    });
  }
  // whole board: colour and lines are chosen separately; every page follows (a page's own paper is dropped)
  $('#m-white').addEventListener('click', function () { paper(null, compose(false, P.paperOf(S.paper).pattern)); });
  $('#m-black').addEventListener('click', function () { paper(null, compose(true, P.paperOf(S.paper).pattern)); });
  $('#m-lines').addEventListener('change', function (e) { paper(null, compose(P.paperOf(S.paper).dark, e.target.value)); });
  // margin width for the whole board; back to Normal only once nothing is written in the wide part
  function margin(wide) {
    if (!S.board || !!S.wide === wide) { close(); return; }
    var refused = null;
    run(wide ? 'Widening the margin…' : 'Narrowing the margin…', function () {
      return S.net.rpc('papan_board_set_wide', { p_token: S.token, p_wide: wide }).then(function (r) {
        if (r && r.ok === false && r.reason === 'ink') { refused = r.count; return; }
        return S.send('paper', {});
      });
    }).then(function () {
      if (refused) S.notice((refused === 1 ? 'Something is' : refused + ' things are') + ' written in the wide part of the margin. Erase ' + (refused === 1 ? 'it' : 'them') + ' first, then switch to Normal.', 7000);
    });
  }
  $('#m-normal').addEventListener('click', function () { margin(false); });
  $('#m-wide').addEventListener('click', function () { margin(true); });
  $('#m-page-paper').addEventListener('change', function (e) { var id = here(); if (id) paper(id, e.target.value); });

  // Ctrl/⌘+V a screenshot (or a PDF file): after the page in view, or starts the board when it's empty
  document.addEventListener('paste', function (e) {
    if (!S.admin || !S.board) return;
    var t = e.target; if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT')) return;
    var items = (e.clipboardData && e.clipboardData.files) || [];
    var f = Array.prototype.find.call(items, function (x) { return /^(image\/(png|jpeg|webp)|application\/pdf)$/.test(x.type); });
    if (!f) return;
    e.preventDefault(); add(f);
  });
})();
