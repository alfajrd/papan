/* Papan — drawing tools, live sync, saving and undo/redo. Loaded after board.js; works through window.__papan (S). */
(function () {
  'use strict';
  var P = window.Papan, S = window.__papan, net = S.net;
  var $ = function (s) { return document.querySelector(s); };
  var pagesEl = $('#pages');
  var NOT_SAVED = 'Not saved — check your connection.';
  var RETRY = window.__papanRetry || [1000, 3000, 9000];
  var history = new P.History();
  var tool = 'pen';
  var STYLE = { pen: { w: 0.004 }, hl: { w: 0.02 } };
  var rid = function () { var s = ''; for (var i = 0; i < 12; i++) s += '0123456789abcdef'[Math.floor(Math.random() * 16)]; return s; };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  // ── saving: retry, then warn and keep it for later ────────────────
  var pending = [];
  // id → seq of the newest local change not yet confirmed by the server; a refetch keeps those marks as they are here
  var unsaved = new Map(), seq = 0;
  S.unsaved = function (id) { return unsaved.has(id); };
  var idsOf = function (fn, args) { return fn === 'papan_board_put' ? [args.p_mark.id] : fn === 'papan_board_erase' ? args.p_ids : []; };
  function mark(fn, args) { var s = ++seq; idsOf(fn, args).forEach(function (id) { unsaved.set(id, s); }); return s; }
  function confirm(fn, args, s) { idsOf(fn, args).forEach(function (id) { if (unsaved.get(id) === s) unsaved.delete(id); }); }
  var ERR = { 'too_many:marks': 'This board is full (5,000 marks). Ask your tutor to start a new board.',
    'bad:mark': 'That mark could not be saved.', 'too_many:pages': 'This board already has the maximum of 300 pages.',
    'bad:page': 'That page is no longer on the board.' };
  async function save(fn, args, s) {
    if (s == null) s = mark(fn, args);
    for (var i = 0; ; i++) {
      try {
        var r = await net.rpc(fn, args);
        confirm(fn, args, s);
        S.hideNotice(NOT_SAVED);
        if (r && r.ok === false && r.reason === 'gone') { S.load(); return r; }
        flush();
        return r;
      } catch (e) {
        var m = String(e && e.message || e), k = Object.keys(ERR).find(function (x) { return m.indexOf(x) >= 0; });
        if (k) { confirm(fn, args, s); S.notice(ERR[k], 6000); return null; }
        if (i >= RETRY.length) { S.notice(NOT_SAVED); pending.push([fn, args, s]); return null; }
        await sleep(RETRY[i]);
      }
    }
  }
  // re-send queued saves in their original order (an erase must not overtake the put it undoes)
  var flushing = false;
  async function flush() {
    if (flushing || !pending.length) return;
    flushing = true;
    try {
      var list = pending; pending = [];
      for (var i = 0; i < list.length; i++) {
        var x = list[i];
        if (x[1].p_material !== (S.material && S.material.id)) { confirm(x[0], x[1], x[2]); continue; }
        await save(x[0], x[1], x[2]);
      }
    } finally { flushing = false; }
  }
  S.flush = flush;
  window.addEventListener('online', flush);

  // ── applying ops locally + remotely ───────────────────────────────
  function clone(m) { return JSON.parse(JSON.stringify(m)); }
  function putMark(m) {
    m = clone(m); m.deleted = false;
    S.marks.set(m.id, m); S.touch(m.id); S.renderMark(m);
    S.send('mark', { mark: m });
    return save('papan_board_put', { p_token: S.token, p_material: S.material.id,
      p_mark: { id: m.id, page: m.page, author: m.author, name: m.name, kind: m.kind, data: m.data } });
  }
  function eraseMarks(ids, deleted, copies) {
    var restored = [];
    // erasing a mark whose save is still queued: drop that save, or it would bring the mark back later
    if (deleted) pending = pending.filter(function (x) { return !(x[0] === 'papan_board_put' && ids.indexOf(x[1].p_mark.id) >= 0); });
    ids.forEach(function (id) {
      var m = S.marks.get(id);
      if (!m && !deleted && copies) {   // a refetch dropped the erased mark from memory: undo brings it back from the history copy
        var c = copies.find(function (x) { return x.id === id; });
        if (c) { m = clone(c); S.marks.set(id, m); }
      }
      if (!m) return;
      m.deleted = deleted; S.touch(id); S.renderMark(m); if (!deleted) restored.push(m);
    });
    S.send('erase', { ids: ids, deleted: deleted, marks: deleted ? undefined : restored });
    return save('papan_board_erase', { p_token: S.token, p_material: S.material.id, p_ids: ids, p_deleted: deleted });
  }
  function applyOps(ops) {
    if (!ops || !S.material) return;
    ops.forEach(function (o) { if (o.type === 'put') putMark(o.mark); else eraseMarks(o.ids, o.deleted, o.marks); });
    buttons();
  }
  function buttons() { $('#undo').disabled = !history.canUndo(); $('#redo').disabled = !history.canRedo(); }
  $('#undo').onclick = function () { applyOps(history.undo()); };
  $('#redo').onclick = function () { applyOps(history.redo()); };
  window.__papanMaterialChanged = function () { history.clear(); buttons(); pending = []; unsaved.clear(); };

  // ── remote events ─────────────────────────────────────────────────
  var inkTimers = {};
  function inkPath(id) { return pagesEl.querySelector('g.ink-g [data-ink="' + CSS.escape(id) + '"]'); }
  function dropInk(id) { var p = inkPath(id); if (p) p.remove(); clearTimeout(inkTimers[id]); delete inkTimers[id]; }
  function showInk(o) {
    var g = pagesEl.querySelector('.page[data-id="' + o.page + '"] g.ink-g'); if (!g || !Array.isArray(o.pts)) return;
    var p = inkPath(o.id);
    if (!p) { p = S.sv('path', { 'data-ink': o.id, fill: 'none', 'stroke-linejoin': 'round', class: 'ink' }); g.appendChild(p); }
    p.setAttribute('d', P.strokePath(o.pts)); p.setAttribute('stroke', S.inkFor(o.page, o.color, o.pts[0])); p.setAttribute('stroke-width', o.w);
    p.setAttribute('stroke-linecap', o.tool === 'hl' ? 'butt' : 'round');
    if (o.tool === 'hl') p.setAttribute('stroke-opacity', '0.35');
    clearTimeout(inkTimers[o.id]); inkTimers[o.id] = setTimeout(function () { dropInk(o.id); }, 5000);
  }
  S.on('ink', showInk);
  S.on('mark', function (pl) {
    var m = pl && pl.mark; if (!m || !P.validMark(m, S.wide)) return;
    dropInk(m.id); m.deleted = false; S.marks.set(m.id, m); S.touch(m.id); S.renderMark(m);
  });
  S.on('erase', function (pl) {
    if (!pl || !Array.isArray(pl.ids)) return;
    (pl.marks || []).forEach(function (m) { if (P.validMark(m, S.wide)) S.marks.set(m.id, m); });
    pl.ids.forEach(function (id) { var m = S.marks.get(id); if (m) { m.deleted = !!pl.deleted; S.touch(id); S.renderMark(m); } });
  });

  // ── tool selection ────────────────────────────────────────────────
  var TOOLS = { pen: '#t-pen', hl: '#t-hl', text: '#t-text', eraser: '#t-eraser' };
  function setTool(t) {
    commitText();
    tool = t;
    Object.keys(TOOLS).forEach(function (k) { $(TOOLS[k]).setAttribute('aria-pressed', String(k === t)); });
    pagesEl.style.cursor = t === 'text' ? 'text' : t === 'eraser' ? 'cell' : 'crosshair';
  }
  Object.keys(TOOLS).forEach(function (k) { $(TOOLS[k]).onclick = function () { setTool(k); }; });
  setTool('pen');
  document.addEventListener('keydown', function (e) {
    var typing = e.target.closest && e.target.closest('input, textarea, select, [contenteditable]');
    if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z')) {
      if (typing) return; e.preventDefault(); applyOps(e.shiftKey ? history.redo() : history.undo()); return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'y')) { if (typing) return; e.preventDefault(); applyOps(history.redo()); return; }
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    var t = { p: 'pen', h: 'hl', t: 'text', e: 'eraser' }[e.key.toLowerCase()];
    if (t) { e.preventDefault(); setTool(t); }
  });

  // ── pointer → page units ──────────────────────────────────────────
  function at(pageEl, e) {
    var r = pageEl.getBoundingClientRect(), u = P.toUnits(e.clientX - r.left, e.clientY - r.top, r.width, S.fullW());
    var maxY = r.height * S.fullW() / r.width;
    return { x: Math.max(-0.02, Math.min(S.fullW() + 0.02, u.x)), y: Math.max(-0.02, Math.min(maxY + 0.02, u.y)) };
  }
  function pageMarks(pageId) { var out = []; S.marks.forEach(function (m) { if (m.page === pageId) out.push(m); }); return out; }

  var cur = null;        // the stroke or erase drag in progress
  window.__papanCancelTool = function () {
    S.log('cancel ' + (cur && cur.kind));
    if (cur && cur.kind === 'stroke') { if (cur.path) cur.path.remove(); }
    if (cur && cur.kind === 'erase' && cur.erased.length) { history.record({ op: 'erase', marks: cur.erased }); buttons(); }
    cur = null;
    if (editing) { editing.ta.remove(); editing = null; }   // its page is gone with the old material: drop it quietly
  };
  // someone else's page change redraws the board: move a stroke or text box in progress onto the new page elements
  window.__papanAfterRender = function () {
    var find = function (el) { return el && pagesEl.querySelector('.page[data-id="' + CSS.escape(el.dataset.id) + '"]'); };
    if (cur) {
      var np = find(cur.pageEl);
      if (!np) window.__papanCancelTool();
      else if (np !== cur.pageEl) {
        cur.pageEl = np;
        if (cur.path) np.querySelector('g.ink-g').appendChild(cur.path);
        try { np.setPointerCapture(cur.pointer); } catch (_) {}
      }
    }
    if (editing) {
      var ne = find(editing.pageEl);
      if (!ne) { editing.ta.remove(); editing = null; return; }
      if (ne !== editing.pageEl) {
        var had = document.activeElement === editing.ta || !editing.ta.isConnected;
        editing.pageEl = ne; ne.appendChild(editing.ta);
        if (editing.mark) { var node = pagesEl.querySelector('[data-mark="' + CSS.escape(editing.mark.id) + '"]'); if (node) node.style.visibility = 'hidden'; }
        if (had) { var n = editing.ta.value.length; editing.ta.focus(); editing.ta.setSelectionRange(n, n); }
      }
    }
  };

  pagesEl.addEventListener('pointerdown', function (e) {
    var pageEl = e.target.closest('.page');
    S.log('down ' + e.pointerType + ' ' + !!pageEl + ' b' + e.button + ' m' + !!S.material + ' p' + (S.isPinching && S.isPinching()) + ' ' + tool);
    if (!pageEl || e.button > 0 || !S.material || (S.isPinching && S.isPinching())) return;
    if (e.target.closest('textarea.text-edit')) return;
    if (e.pointerType === 'touch' && !e.isPrimary) return;
    e.preventDefault();
    var u = at(pageEl, e), pageId = pageEl.dataset.id;
    if (tool === 'text') { cur = { kind: 'text', pageEl: pageEl, u: u, pointer: e.pointerId }; return; }   // opens on release
    commitText();
    try { pageEl.setPointerCapture(e.pointerId); } catch (_) {}
    if (tool === 'eraser') { cur = { kind: 'erase', pageEl: pageEl, page: pageId, erased: [], pointer: e.pointerId }; eraseAt(u); return; }
    var st = { id: rid(), page: pageId, tool: tool, color: S.me.color, w: STYLE[tool].w };
    var path = S.sv('path', { fill: 'none', stroke: S.inkFor(pageId, st.color, u.x), 'stroke-width': st.w, 'stroke-linecap': tool === 'hl' ? 'butt' : 'round',
      'stroke-linejoin': 'round', class: 'ink' });
    if (tool === 'hl') path.setAttribute('stroke-opacity', '0.35');
    pageEl.querySelector('g.ink-g').appendChild(path);
    cur = { kind: 'stroke', st: st, pts: [u.x, u.y], path: path, pageEl: pageEl, sent: 0, pointer: e.pointerId };
    path.setAttribute('d', P.strokePath(cur.pts));
  });
  pagesEl.addEventListener('pointermove', function (e) {
    if (!cur || e.pointerId !== cur.pointer || cur.kind === 'text') return;
    if (S.isPinching && S.isPinching()) { window.__papanCancelTool(); return; }
    var evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    if (!evs.length) evs = [e];
    if (cur.kind === 'erase') { evs.forEach(function (ev) { eraseAt(at(cur.pageEl, ev)); }); return; }
    evs.forEach(function (ev) { var u = at(cur.pageEl, ev); cur.pts.push(Math.round(u.x * 10000) / 10000, Math.round(u.y * 10000) / 10000); });
    if (cur.pts.length > 3990) cur.pts = P.simplify(cur.pts, 0.0008);
    cur.path.setAttribute('d', P.strokePath(cur.pts));
    var now = Date.now();
    if (now - cur.sent > 80) { cur.sent = now; S.send('ink', Object.assign({ pts: cur.pts }, cur.st)); }
  });
  function endStroke(e) {
    S.log('up ' + (cur ? cur.kind + ' ' + (e && e.pointerId) + '/' + cur.pointer : 'none'));
    if (!cur || (e && e.pointerId !== cur.pointer)) return;
    var c = cur; cur = null;
    if (c.kind === 'erase') { if (c.erased.length) { history.record({ op: 'erase', marks: c.erased }); buttons(); } return; }
    if (c.kind === 'text') { textAt(c.pageEl, c.u); return; }
    c.path.remove();
    var pts = P.simplify(c.pts);
    if (pts.length > 4000) pts = P.simplify(c.pts, 0.004).slice(0, 4000);
    var m = { id: c.st.id, page: c.st.page, author: S.me.client, name: S.me.name, kind: 'stroke', deleted: false,
      data: { tool: c.st.tool, color: c.st.color, w: c.st.w, pts: pts } };
    if (!P.validMark(m, S.wide)) { S.log('invalid ' + JSON.stringify(m).slice(0, 160)); return; }
    history.record({ op: 'put', before: null, after: clone(m) }); buttons();
    putMark(m);
  }
  pagesEl.addEventListener('pointerup', endStroke);
  pagesEl.addEventListener('pointercancel', function (e) { if (cur && e.pointerId === cur.pointer) window.__papanCancelTool(); });

  function eraseAt(u) {
    var hits = P.hitTest(pageMarks(cur.page), u.x, u.y, 0.01);
    if (!hits.length) return;
    hits.forEach(function (id) { cur.erased.push(clone(S.marks.get(id))); });
    eraseMarks(hits, true);
  }

  // ── text boxes ────────────────────────────────────────────────────
  var editing = null;   // {ta, pageEl, mark|null, u}
  var TEXT_SIZE = 0.025;
  function textAt(pageEl, u) {
    if (editing) { commitText(); return; }
    var hit = P.hitTest(pageMarks(pageEl.dataset.id).filter(function (m) { return m.kind === 'text'; }), u.x, u.y, 0.004)[0];
    var mark = hit ? S.marks.get(hit) : null;
    var d = mark ? mark.data : { x: u.x, y: u.y - TEXT_SIZE * 0.6, size: TEXT_SIZE, color: S.me.color, text: '' };
    var scale = pageEl.offsetWidth / S.fullW();
    var ta = document.createElement('textarea'); ta.className = 'text-edit'; ta.value = d.text; ta.rows = 1;
    ta.style.left = (d.x * scale) + 'px'; ta.style.top = (d.y * scale) + 'px';
    ta.style.fontSize = (d.size * scale) + 'px'; ta.style.color = S.inkFor(pageEl.dataset.id, d.color, d.x);
    if (ta.style.color && P.onBlack(S.pages.find(function (p) { return p.id === pageEl.dataset.id; }) || {}, S.paper, d.x)) ta.style.background = 'rgba(28,28,26,.9)';
    var fit = function () { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; ta.style.width = 'auto';
      ta.style.width = Math.max(40, ta.scrollWidth + 8) + 'px'; };
    ta.addEventListener('input', fit);
    ta.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitText(); }
      else if (e.key === 'Escape') { e.preventDefault(); cancelText(); }
      e.stopPropagation();
    });
    // a blur closes the box only if focus doesn't come back: the click that opened it can still blur it as it ends
    ta.addEventListener('blur', function () {
      setTimeout(function () { if (editing && editing.ta === ta && document.activeElement !== ta) commitText(); }, 150);
    });
    pageEl.appendChild(ta);
    if (mark) { var node = pagesEl.querySelector('[data-mark="' + CSS.escape(mark.id) + '"]'); if (node) node.style.visibility = 'hidden'; }
    editing = { ta: ta, pageEl: pageEl, mark: mark, d: d };
    var focus = function () { if (editing && editing.ta === ta && document.activeElement !== ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } };
    fit(); focus();
    document.addEventListener('click', function () { focus(); setTimeout(focus, 0); }, { once: true, capture: true });
  }
  function cancelText() {
    if (!editing) return;
    var e = editing; editing = null; e.ta.remove();
    if (e.mark) S.renderMark(S.marks.get(e.mark.id));
  }
  function commitText() {
    if (!editing) return;
    var e = editing; editing = null;
    var text = e.ta.value.replace(/\s+$/, '').slice(0, 500); e.ta.remove();
    if (!e.mark) {
      if (!text.trim()) return;
      var m = { id: rid(), page: e.pageEl.dataset.id, author: S.me.client, name: S.me.name, kind: 'text', deleted: false,
        data: { x: e.d.x, y: e.d.y, text: text, color: e.d.color, size: e.d.size } };
      if (!P.validMark(m, S.wide)) return;
      history.record({ op: 'put', before: null, after: clone(m) }); buttons(); putMark(m); return;
    }
    var before = clone(e.mark);
    if (!text.trim()) { history.record({ op: 'erase', marks: [before] }); buttons(); eraseMarks([before.id], true); return; }
    if (text === before.data.text) { S.renderMark(S.marks.get(before.id)); return; }
    var after = clone(before); after.data.text = text; after.author = S.me.client; after.name = S.me.name;
    history.record({ op: 'put', before: before, after: clone(after) }); buttons(); putMark(after);
  }

  // ── who wrote this: point near someone else's writing and their name appears next to the pointer ──
  var whoEl = document.createElement('div'); whoEl.id = 'who-label'; whoEl.className = 'hidden'; whoEl.setAttribute('aria-hidden', 'true');
  document.body.appendChild(whoEl);
  var whoFrame = 0, whoEv = null;
  function hideWho() { whoEl.classList.add('hidden'); }
  function showWho() {
    whoFrame = 0; var e = whoEv, pageEl = e && e.target && e.target.closest && e.target.closest('.page');
    if (!pageEl || e.buttons) return hideWho();
    var r = pageEl.getBoundingClientRect(), u = at(pageEl, e);
    var name = P.nameAt(pageMarks(pageEl.dataset.id), u.x, u.y, 8 * S.fullW() / r.width, S.me && S.me.client);  // within 8 px on screen
    if (!name) return hideWho();
    whoEl.textContent = name; whoEl.style.left = (e.clientX + 14) + 'px'; whoEl.style.top = (e.clientY - 30) + 'px';
    whoEl.classList.remove('hidden');
  }
  pagesEl.addEventListener('pointermove', function (e) {
    if (e.pointerType === 'touch') return;
    whoEv = e; if (!whoFrame) whoFrame = requestAnimationFrame(showWho);
  });
  pagesEl.addEventListener('pointerdown', hideWho);
  pagesEl.addEventListener('pointerleave', hideWho);
  $('#board').addEventListener('scroll', hideWho, { passive: true });

  S.tools = { setTool: setTool, putMark: putMark, eraseMarks: eraseMarks, save: save, history: history };
})();
