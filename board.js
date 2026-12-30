/* Papan — the board page (/?r=<token>). Uses window.Papan (core.js) and window.PapanNet (net.js). */
(function () {
  'use strict';
  var P = window.Papan, net = window.PapanNet.create();
  var $ = function (s) { return document.querySelector(s); };
  var NS = 'http://www.w3.org/2000/svg';
  var token = new URLSearchParams(location.search).get('r') || '';
  var boardEl = $('#board'), pagesEl = $('#pages');

  var S = window.__papan = {
    board: null, material: null, pages: [], paper: 'plain', wide: false, marks: new Map(), admin: false, me: null, zoom: 1,
    aspects: new Map(), docs: new Map(), chan: null, loading: null,
    touched: new Map()   // mark id → when it last changed here (locally or by a broadcast)
  };
  S.trace = [];   // last few board events, for debugging (window.__papan.trace)
  S.log = function (m) { S.trace.push(Math.round(performance.now()) + ' ' + m); if (S.trace.length > 60) S.trace.shift(); };
  S.touch = function (id) { S.changedAt = performance.now(); S.touched.set(id, S.changedAt); };   // changedAt: the close-tab reminder

  // ── small helpers ─────────────────────────────────────────────────
  var noticeTimer = null;
  function notice(text, ms) {
    var n = $('#notice'); n.textContent = text; n.classList.remove('hidden');
    clearTimeout(noticeTimer); if (ms) noticeTimer = setTimeout(function () { n.classList.add('hidden'); }, ms);
  }
  function hideNotice(text) { var n = $('#notice'); if (!text || n.textContent === text) n.classList.add('hidden'); }
  function el(tag, cls, attrs) {
    var e = document.createElement(tag); if (cls) e.className = cls;
    if (attrs) Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    return e;
  }
  function sv(tag, attrs) {
    var e = document.createElementNS(NS, tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { e.setAttribute(k, attrs[k]); });
    return e;
  }
  var rid = function (n) { var s = ''; for (var i = 0; i < n; i++) s += '0123456789abcdef'[Math.floor(Math.random() * 16)]; return s; };
  function showEmpty(text) { pagesEl.innerHTML = ''; var e = $('#empty'); e.textContent = text; e.classList.remove('hidden'); updateIndicator(); }

  // ── who am I ──────────────────────────────────────────────────────
  function clientId() {
    var c = localStorage.getItem('papan-client');
    if (!/^[0-9a-f]{16}$/.test(c || '')) { c = rid(16); localStorage.setItem('papan-client', c); }
    return c;
  }
  function askName() {
    return new Promise(function (done) {
      var dlg = $('#name-dlg'), inp = $('#name-input');
      dlg.classList.remove('hidden'); setTimeout(function () { inp.focus(); }, 30);
      $('#name-form').onsubmit = function (e) {
        e.preventDefault();
        var v = inp.value.trim().slice(0, 60);
        if (!v) { inp.focus(); return; }
        localStorage.setItem('papan-name', v); dlg.classList.add('hidden'); done(v);
      };
    });
  }

  // ── files: pdf.js documents and image sizes ───────────────────────
  var pdfjsP = null;
  function pdfjs() {
    if (!pdfjsP) pdfjsP = import(net.lib('pdfjs')).then(function (m) { m.GlobalWorkerOptions.workerSrc = net.lib('pdfjs-worker'); return m; });
    return pdfjsP;
  }
  function fileOf(page) { return (S.material && S.material.files || []).find(function (f) { return f.id === page.src; }); }
  function getDoc(file) {
    if (!S.docs.has(file.id)) S.docs.set(file.id, pdfjs().then(function (m) { return m.getDocument({ url: net.fileUrl(file.path) }).promise; }));
    return S.docs.get(file.id);
  }
  function loadImage(file) {
    if (!S.docs.has(file.id)) S.docs.set(file.id, new Promise(function (ok, bad) {
      var img = new Image(); img.onload = function () { ok(img); }; img.onerror = bad; img.src = net.fileUrl(file.path);
    }));
    return S.docs.get(file.id);
  }
  // height/width of every file page (pdf pages measured one by one; images from their natural size)
  function measure() {
    var files = (S.material && S.material.files) || [];
    return Promise.all(files.map(function (f) {
      if (f.kind === 'image') return loadImage(f).then(function (img) { S.aspects.set(f.id + ':1', img.naturalHeight / img.naturalWidth); }).catch(function () {});
      return getDoc(f).then(function (doc) {
        var n = Math.min(doc.numPages, f.pages), jobs = [];
        for (var i = 1; i <= n; i++) jobs.push(doc.getPage(i).then(function (pg) {
          var v = pg.getViewport({ scale: 1 }); S.aspects.set(f.id + ':' + pg.pageNumber, v.height / v.width);
        }));
        return Promise.all(jobs);
      }).catch(function () { notice('Could not open "' + (f.name || 'a PDF') + '".', 5000); });
    }));
  }
  function aspectOf(page) { return S.aspects.get(page.src + ':' + (page.n || 1)); }

  // ── layout ────────────────────────────────────────────────────────
  // the widest page on a big screen keeps the PDF part the same size whether the margin is normal or wide
  function baseWidth() { return Math.max(240, Math.min(boardEl.clientWidth - 32, Math.round(1100 * S.fullW() / P.FULL_W))); }
  function sizeOf(page) {
    var w = Math.round(baseWidth() * S.zoom), s = P.pageSize(page, aspectOf(page), S.wide);
    return { w: w, h: Math.round(w * s.h / s.w), units: s };
  }

  // paper: lines/grid/dots in units, behind the marks. Area = the margin of file pages, the whole of blank/note pages
  function paperLayer(svg, page, units) {
    var kind = page.kind, pp = P.paperOf(page.paper || S.paper), paper = pp.pattern;
    var defs = sv('defs'); svg.appendChild(defs);
    var x0 = (kind === 'pdf' || kind === 'image') ? P.PAGE_W : 0;
    if (pp.dark) svg.appendChild(sv('rect', { x: x0, y: 0, width: units.w - x0, height: units.h, fill: P.BLACK, class: 'paper paper-black' }));
    var lineInk = pp.dark ? '#FFFFFF' : '#2A2E4A';
    if (paper !== 'plain') {
      var st = paper === 'lined' ? 0.035 : 0.025;   // grid squares / dots ~5 mm on A4, ruled lines ~7 mm
      var id = 'pp-' + page.id, pat = sv('pattern', { id: id, patternUnits: 'userSpaceOnUse', width: st, height: st, x: x0, y: 0 });
      var line = { stroke: lineInk, 'stroke-opacity': pp.dark ? 0.22 : 0.16, 'stroke-width': 0.0012 };
      if (paper === 'lined' || paper === 'grid') pat.appendChild(sv('line', Object.assign({ x1: 0, y1: st, x2: st, y2: st }, line)));
      if (paper === 'grid') pat.appendChild(sv('line', Object.assign({ x1: st, y1: 0, x2: st, y2: st }, line)));
      if (paper === 'dots') pat.appendChild(sv('circle', { cx: st / 2, cy: st / 2, r: 0.0024, fill: lineInk, 'fill-opacity': pp.dark ? 0.4 : 0.28 }));
      defs.appendChild(pat);
      svg.appendChild(sv('rect', { x: x0, y: 0, width: units.w - x0, height: units.h, fill: 'url(#' + id + ')', class: 'paper' }));
    }
    if (kind !== 'note') svg.appendChild(sv('line', { x1: 1, y1: 0, x2: 1, y2: units.h, stroke: '#5A2F2A', 'stroke-opacity': 0.14, 'stroke-width': 0.0016 }));
  }

  // the colour a mark is shown in: lightened where it sits on black paper
  function inkFor(pageId, color, x) {
    var pg = S.pages.find(function (p) { return p.id === pageId; });
    return P.inkOn(color, !!pg && P.onBlack(pg, S.paper, x));
  }
  function drawMark(g, m) {
    var d = m.data, node, color = inkFor(m.page, d.color, P.markX(d));
    if (m.kind === 'stroke') {
      node = sv('path', { d: P.strokePath(d.pts), fill: 'none', stroke: color, 'stroke-width': d.w,
        'stroke-linecap': d.tool === 'hl' ? 'butt' : 'round', 'stroke-linejoin': 'round' });
      if (d.tool === 'hl') node.setAttribute('stroke-opacity', '0.35');
    } else {
      node = sv('text', { x: d.x, y: d.y, fill: color, 'font-size': d.size, 'font-family': 'Arimo, Arial, sans-serif' });
      String(d.text).split('\n').forEach(function (line, i) {
        var t = sv('tspan', { x: d.x, y: d.y + d.size * (0.95 + 1.2 * i) }); t.textContent = line || ' '; node.appendChild(t);
      });
    }
    node.setAttribute('data-mark', m.id); node.classList.add('mark');
    g.appendChild(node);
    return node;
  }
  function marksGroup(pageId) { return pagesEl.querySelector('.page[data-id="' + pageId + '"] g.marks-g'); }
  // a page-wrap knows whether its page has live marks (empty note/blank pages offer "Remove")
  function updateHas(g) {
    var wrap = g && g.closest('.page-wrap'); if (wrap) wrap.classList.toggle('has-marks', !!g.querySelector('.mark'));
  }
  function renderMark(m) {
    var old = pagesEl.querySelector('[data-mark="' + CSS.escape(m.id) + '"]');
    if (old) { var og = old.parentNode; old.remove(); updateHas(og); }
    if (m.deleted) return;
    var g = marksGroup(m.page); if (g) { drawMark(g, m); updateHas(g); }
  }

  // page labels: file/blank pages are numbered p. 1…; note pages say "Notes · p. 3 (1)"
  function labels() {
    var out = {}, k = 0, note = 0;
    S.pages.forEach(function (pg) {
      if (pg.kind === 'note') { note++; out[pg.id] = 'Notes · p. ' + k + ' (' + note + ')'; }
      else { k++; note = 0; out[pg.id] = 'p. ' + k; }
    });
    return out;
  }

  var observer = new IntersectionObserver(function (entries) {
    entries.forEach(function (en) { if (en.isIntersecting) paintFile(en.target); });
  }, { root: boardEl, rootMargin: '800px 0px' });

  function render() {
    S.log('render');
    observer.disconnect(); pagesEl.innerHTML = '';
    $('#empty').classList.add('hidden');
    var lab = labels(), i = 0;
    while (i < S.pages.length) {
      var pg = S.pages[i];
      if (pg.hidden) {                               // fold a run of hidden pages into one strip
        var j = i; while (j + 1 < S.pages.length && S.pages[j + 1].hidden) j++;
        pagesEl.appendChild(hiddenStrip(S.pages.slice(i, j + 1), lab)); i = j + 1; continue;
      }
      pagesEl.appendChild(pageWrap(pg, lab[pg.id])); i++;
    }
    var end = el('div', '', { id: 'end-tools' });
    var add = el('button', 'lk', { id: 'add-page', type: 'button' }); add.textContent = '+ Add page'; end.appendChild(add);
    var addF = el('button', 'lk', { id: 'add-file', type: 'button' }); addF.textContent = '+ Add PDF or image'; end.appendChild(addF);
    pagesEl.appendChild(end);
    S.marks.forEach(renderMark);
    lastW = boardEl.clientWidth;
    updateIndicator();
    if (window.__papanAfterRender) window.__papanAfterRender();
  }

  function hiddenStrip(list, lab) {
    var s = el('div', 'hidden-strip'), first = lab[list[0].id], last = lab[list[list.length - 1].id];
    s.dataset.ids = list.map(function (p) { return p.id; }).join(',');
    var t = el('span'); t.textContent = (list.length === 1 ? first : first + ' – ' + last.replace(/^p\. /, '')) + ' hidden';
    if (list.length > 1 && /Notes/.test(first + last)) t.textContent = list.length + ' pages hidden';
    var b = el('button', 'lk show-pages', { type: 'button' }); b.textContent = 'Show';
    s.appendChild(t); s.appendChild(b);
    return s;
  }

  function pageWrap(pg, label) {
    var wrap = el('div', 'page-wrap'), sz = sizeOf(pg);
    var p = el('div', 'page'); p.dataset.id = pg.id; p.dataset.kind = pg.kind; p.dataset.paper = pg.paper || S.paper;
    p.style.width = sz.w + 'px'; p.style.height = sz.h + 'px';
    if (pg.kind === 'note') { var l = el('div', 'page-label'); l.textContent = label; p.appendChild(l); p.style.marginTop = '18px'; }
    if (pg.kind === 'pdf') { var c = el('canvas'); p.appendChild(c); observer.observe(p); }
    if (pg.kind === 'image') {
      var f = fileOf(pg), img = el('img', 'file', { alt: '', draggable: 'false' });
      if (f) img.src = net.fileUrl(f.path);
      p.appendChild(img);
    }
    var svg = sv('svg', { class: 'marks', viewBox: '0 0 ' + sz.units.w + ' ' + sz.units.h, preserveAspectRatio: 'none' });
    paperLayer(svg, pg, sz.units);
    svg.appendChild(sv('g', { class: 'marks-g' }));
    svg.appendChild(sv('g', { class: 'ink-g' }));
    p.appendChild(svg);
    wrap.appendChild(p);
    var tools = el('div', 'page-tools');
    tools.innerHTML = '<button class="lk add-note" type="button">+ Add note page</button><button class="lk hide-page" type="button">Hide</button>'
      + (pg.kind === 'note' || pg.kind === 'blank' ? '<button class="lk rm-page" type="button">Remove</button>' : '');
    wrap.appendChild(tools);
    return wrap;
  }

  // render a pdf page's canvas at its current size × devicePixelRatio (≤ 4096 px wide)
  function paintFile(pageEl) {
    var pg = S.pages.find(function (x) { return x.id === pageEl.dataset.id; });
    var canvas = pageEl.querySelector('canvas'), f = pg && fileOf(pg);
    if (!canvas || !f) return;
    var target = Math.min(4096, Math.floor(pageEl.offsetWidth * P.PAGE_W / S.fullW() * (window.devicePixelRatio || 1)));
    if (canvas.dataset.rendered && Number(canvas.dataset.w) === target) return;
    if (canvas._task) { try { canvas._task.cancel(); } catch (_) {} }
    getDoc(f).then(function (doc) { return doc.getPage(pg.n); }).then(function (page) {
      var v1 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: target / v1.width });
      var off = document.createElement('canvas'); off.width = Math.floor(vp.width); off.height = Math.floor(vp.height);
      var task = page.render({ canvasContext: off.getContext('2d'), viewport: vp }); canvas._task = task;
      return task.promise.then(function () {
        canvas.width = off.width; canvas.height = off.height; canvas.getContext('2d').drawImage(off, 0, 0);
        canvas.dataset.rendered = '1'; canvas.dataset.w = String(target); canvas._task = null;
      });
    }).catch(function (e) { if (!e || e.name !== 'RenderingCancelledException') canvas._task = null; });
  }

  // ── zoom + page indicator ─────────────────────────────────────────
  var repaintTimer = null;
  function resizePages() {
    pagesEl.querySelectorAll('.page').forEach(function (p) {
      var pg = S.pages.find(function (x) { return x.id === p.dataset.id; }); if (!pg) return;
      var sz = sizeOf(pg); p.style.width = sz.w + 'px'; p.style.height = sz.h + 'px';
    });
    repaintSoon();
  }
  function setZoom(z, ax, ay) {
    z = Math.max(0.5, Math.min(4, Math.round(z * 100) / 100));
    if (z === S.zoom) return;
    var r = boardEl.getBoundingClientRect();
    ax = ax == null ? r.width / 2 : ax - r.left; ay = ay == null ? r.height / 2 : ay - r.top;
    var cx = boardEl.scrollLeft + ax, cy = boardEl.scrollTop + ay, k = z / S.zoom;
    S.zoom = z; $('#zoom-pct').textContent = Math.round(z * 100) + '%';
    resizePages();
    boardEl.scrollLeft = cx * k - ax; boardEl.scrollTop = cy * k - ay;
  }
  function repaintSoon() {
    clearTimeout(repaintTimer);
    repaintTimer = setTimeout(function () {
      var top = boardEl.getBoundingClientRect();
      pagesEl.querySelectorAll('.page[data-kind="pdf"]').forEach(function (p) {
        var b = p.getBoundingClientRect(); if (b.bottom > top.top - 800 && b.top < top.bottom + 800) paintFile(p);
      });
    }, 150);
  }
  $('#zoom-in').onclick = function () { setZoom(S.zoom * 1.25); };
  $('#zoom-out').onclick = function () { setZoom(S.zoom / 1.25); };
  boardEl.addEventListener('wheel', function (e) {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault(); setZoom(S.zoom * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
  }, { passive: false });
  // a new window size changes the base width: keep the same spot of the board in view
  var lastW = 0;
  window.addEventListener('resize', function () {
    var w = boardEl.clientWidth; if (!lastW || w === lastW) { lastW = w; return; }
    var h = pagesEl.scrollHeight || 1, f = boardEl.scrollTop / h;
    lastW = w; resizePages(); boardEl.scrollTop = f * pagesEl.scrollHeight;
  });

  function numbered() { return Array.prototype.filter.call(pagesEl.querySelectorAll('.page'), function (p) { return p.dataset.kind !== 'note'; }); }
  function currentPage() {
    var list = numbered(), top = boardEl.getBoundingClientRect().top + 60, cur = list[0];
    list.forEach(function (p) { if (p.getBoundingClientRect().top <= top) cur = p; });
    return cur;
  }
  function updateIndicator() {
    var list = numbered(), cur = currentPage();
    $('#page-ind').textContent = list.length ? 'p. ' + (list.indexOf(cur) + 1) + ' / ' + list.length : '';
  }
  boardEl.addEventListener('scroll', function () { updateIndicator(); }, { passive: true });
  function jump(d) {
    var list = numbered(), i = list.indexOf(currentPage()) + d;
    if (list[i]) boardEl.scrollTop += list[i].getBoundingClientRect().top - boardEl.getBoundingClientRect().top - 12;
    updateIndicator();
  }
  $('#page-prev').onclick = function () { jump(-1); };
  $('#page-next').onclick = function () { jump(1); };

  // two-finger pinch zoom + pan (one finger / pen / mouse goes to the tools)
  var touches = new Map(), pinch = null;
  boardEl.addEventListener('pointerdown', function (e) {
    if (e.pointerType !== 'touch') return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.size === 2) {
      if (window.__papanCancelTool) window.__papanCancelTool();
      var t = Array.from(touches.values());
      pinch = { d: Math.hypot(t[0].x - t[1].x, t[0].y - t[1].y), z: S.zoom, mx: (t[0].x + t[1].x) / 2, my: (t[0].y + t[1].y) / 2 };
    }
  }, true);
  boardEl.addEventListener('pointermove', function (e) {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!pinch || touches.size !== 2) return;
    var t = Array.from(touches.values()), d = Math.hypot(t[0].x - t[1].x, t[0].y - t[1].y);
    var mx = (t[0].x + t[1].x) / 2, my = (t[0].y + t[1].y) / 2;
    boardEl.scrollLeft -= mx - pinch.mx; boardEl.scrollTop -= my - pinch.my; pinch.mx = mx; pinch.my = my;
    if (pinch.d > 0) setZoom(pinch.z * d / pinch.d, mx, my);
  }, true);
  var endTouch = function (e) { touches.delete(e.pointerId); if (touches.size < 2) pinch = null; };
  boardEl.addEventListener('pointerup', endTouch, true);
  boardEl.addEventListener('pointercancel', endTouch, true);
  S.isPinching = function () { return !!pinch || touches.size > 1; };

  // ── loading + live updates ────────────────────────────────────────
  function load() {
    if (S.loading) return S.loading;
    S.loading = (async function () {
      var g, t0 = performance.now();
      try { g = await net.rpc('papan_board_get', { p_token: token }); }
      catch (e) { if (!S.board) showEmpty('Could not reach the server. Check your connection and reload.'); return; }
      if (!g) { S.board = null; return showEmpty('This board link is not valid.'); }
      var prevPaper = S.paper, prevWide = S.wide;
      S.board = g; S.paper = g.paper || 'plain'; S.wide = !!g.wide; pagesEl.classList.toggle('wide', S.wide);
      var ti = $('#board-title'); if (document.activeElement !== ti) ti.value = g.title || ''; ti.disabled = !g.material;
      $('#room-name').textContent = g.name;
      document.title = g.name + ' — Papan';
      if (!g.material) { S.material = null; S.pages = []; S.marks = new Map(); return showEmpty(g.swept ? 'This material has been deleted.' : 'No material loaded yet.'); }
      var swapped = !S.material || S.material.id !== g.material.id;
      var keep = function (id) { return !swapped && !!S.unsaved && S.unsaved(id); };
      if (swapped) { S.docs = new Map(); S.aspects = new Map(); if (window.__papanMaterialChanged) window.__papanMaterialChanged(); }
      var same = S.material && S.material.id === g.material.id && JSON.stringify(S.pages) === JSON.stringify(g.pages) && S.paper === prevPaper && S.wide === prevWide
        && pagesEl.querySelector('.page');
      S.material = g.material; S.pages = g.pages;
      var fresh = new Map(g.marks.map(function (m) { return [m.id, m]; }));
      if (same) {   // nothing structural changed: refresh the marks only, so a stroke or text box in progress survives
        var newer = function (id) { return (S.touched.get(id) || 0) > t0 || keep(id); };   // changed here after this fetch began, or not saved yet: keep ours
        S.marks.forEach(function (m, id) {
          if (newer(id)) { fresh.set(id, m); return; }
          if (!fresh.has(id) && !m.deleted) { m.deleted = true; renderMark(m); }
        });
        fresh.forEach(function (m) {
          if (newer(m.id)) return;
          var o = S.marks.get(m.id); if (!o || o.deleted || JSON.stringify(o.data) !== JSON.stringify(m.data)) renderMark(m);
        });
        S.marks = fresh; return;
      }
      if (!swapped) S.marks.forEach(function (m, id) { if (keep(id)) fresh.set(id, m); });
      S.marks = fresh;
      await measure();
      if (swapped && window.__papanCancelTool) window.__papanCancelTool();
      render();
    })().finally(function () { S.loading = null; });
    return S.loading;
  }
  S.fullW = function () { return P.fullW(S.wide); };
  S.load = load; S.render = render; S.renderMark = renderMark; S.drawMark = drawMark; S.inkFor = inkFor; S.notice = notice; S.hideNotice = hideNotice;
  S.sizeOf = sizeOf; S.currentPage = currentPage; S.token = token; S.net = net; S.sv = sv; S.labels = labels;

  var handlers = {};
  S.on = function (event, fn) { handlers[event] = fn; };
  S.send = window.__papanSend = function (event, payload) { return S.chan ? S.chan.send(event, payload) : Promise.resolve(); };
  S.on('material', function () { load(); });
  S.on('pages', function (pl) { if (pl && Array.isArray(pl.pages) && S.material) { S.pages = pl.pages; render(); } });
  S.on('paper', function () { load(); });

  function join() {
    var wasDown = false, first = true;
    S.chan = net.channel(token, {
      onBroadcast: function (event, payload) { if (handlers[event]) handlers[event](payload); },
      onPresence: function (list) {
        var by = {}; list.forEach(function (m) { if (m && m.client) by[m.client] = m; });
        var people = Object.keys(by).map(function (k) { return by[k]; });
        var w = $('#who'); w.textContent = people.length + ' here';
        w.title = people.map(function (m) { return m.name + (m.tutor ? ' (tutor)' : ''); }).join(', ');
      },
      onStatus: function (status) {
        if (status === 'SUBSCRIBED') { S.chan.track({ client: S.me.client, name: S.me.name, tutor: S.admin }); if (wasDown || first) { if (S.flush) S.flush(); load(); } wasDown = false; first = false; }
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') wasDown = true;
      }
    });
  }
  function ping() { if (token && document.visibilityState === 'visible') net.rpc('papan_board_seen', { p_token: token }).catch(function () {}); }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible' && S.board) { if (S.flush) S.flush(); load(); ping(); } });

  async function init() {
    S.admin = await net.isAdmin();
    document.body.classList.toggle('tutor', S.admin);
    var cid = clientId();
    S.me = { client: cid, name: 'Tutor', tutor: S.admin, color: P.colorFor(cid, S.admin) };
    if (!token) return showEmpty('This board link is not valid.');
    var loaded = load();
    if (!S.admin) S.me.name = localStorage.getItem('papan-name') || await askName();
    await loaded;
    if (!S.board) return;
    join(); ping(); setInterval(ping, 60000);
    if (window.__papanReady) window.__papanReady();
  }
  // tools.js (loaded right after this file) registers its handlers before init runs
  setTimeout(init, 0);
})();
