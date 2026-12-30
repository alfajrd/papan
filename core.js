/* Papan — pure logic (no DOM). Used by index.html, export.js and the Node tests.
   Exposed as window.Papan in the browser and module.exports in Node.
   Units: 1 = the width of a workbook page. A file/blank page is x∈[0,1] + a margin x∈[1,1.5]; a note page is x∈[0,1.5].
   A board with the Wide margin has a margin x∈[1,2] (every page is 2 units across). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Papan = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var PAGE_W = 1, MARGIN_W = 0.5, FULL_W = 1.5, A4_H = 1.414, WIDE_W = 2;
  function fullW(wide) { return wide ? WIDE_W : FULL_W; }
  var TUTOR_COLOR = '#8E2B1E';
  var PALETTE = ['#1f5fbf', '#1d8a4e', '#7b3fb0', '#c26a00', '#0f7f8a', '#b8336a'];
  var BLACK = '#1c1c1a';   // black paper

  // black paper covers blank/note pages entirely, and only the margin (x ≥ 1) of PDF/image pages
  // 'black-grid' → {dark: true, pattern: 'grid'}; 'black' → plain black
  function paperOf(paper) {
    var p = String(paper || 'plain'), dark = p === 'black' || p.indexOf('black-') === 0;
    return { dark: dark, pattern: dark ? (p.slice(6) || 'plain') : p };
  }
  function onBlack(page, roomPaper, x) {
    if (!paperOf((page && page.paper) || roomPaper).dark) return false;
    return !(page.kind === 'pdf' || page.kind === 'image') || x >= PAGE_W;
  }
  // ink on black is drawn 60% of the way to white (the stored colour is unchanged)
  function inkOn(color, dark) {
    if (!dark || !/^#[0-9a-f]{6}$/i.test(color)) return color;
    var n = parseInt(color.slice(1), 16);
    return '#' + [16, 8, 0].map(function (s) { var v = (n >> s) & 255; return ('0' + Math.round(v + (255 - v) * 0.6).toString(16)).slice(-2); }).join('');
  }
  function markX(d) { return d && d.pts ? d.pts[0] : (d ? d.x : 0); }

  // a page's size in units; aspect = height / width of the PDF page or image (file pages only)
  function pageSize(page, aspect, wide) {
    var fileKind = page && (page.kind === 'pdf' || page.kind === 'image');
    return { w: fullW(wide), h: fileKind && aspect > 0 ? aspect : A4_H };
  }

  // a point in CSS px inside a page box (px from its left/top) → units
  function toUnits(px, py, rectWidthPx, pageW) {
    var s = (pageW || FULL_W) / rectWidthPx;
    return { x: px * s, y: py * s };
  }

  var r4 = function (v) { return Math.round(v * 10000) / 10000; };
  var fmt = function (v) { return String(r4(v)); };

  function segDist(px, py, ax, ay, bx, by) {
    var dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    var t = l2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
    var cx = ax + t * dx - px, cy = ay + t * dy - py;
    return Math.sqrt(cx * cx + cy * cy);
  }

  // Ramer–Douglas–Peucker on a flat [x,y,…] list, then rounded to 4 decimals; a single point becomes a dot (two equal points)
  function simplify(pts, tol) {
    tol = tol == null ? 0.0015 : tol;
    var n = pts.length / 2;
    if (n < 2) return pts.length === 2 ? [r4(pts[0]), r4(pts[1]), r4(pts[0]), r4(pts[1])] : [];
    var keep = new Array(n); keep[0] = keep[n - 1] = true;
    var stack = [[0, n - 1]];
    while (stack.length) {
      var s = stack.pop(), a = s[0], b = s[1], best = -1, at = -1;
      for (var i = a + 1; i < b; i++) {
        var d = segDist(pts[2 * i], pts[2 * i + 1], pts[2 * a], pts[2 * a + 1], pts[2 * b], pts[2 * b + 1]);
        if (d > best) { best = d; at = i; }
      }
      if (best > tol) { keep[at] = true; stack.push([a, at], [at, b]); }
    }
    var out = [];
    for (var j = 0; j < n; j++) if (keep[j]) out.push(r4(pts[2 * j]), r4(pts[2 * j + 1]));
    return out;
  }

  // SVG path through the points, smoothed with quadratic curves through the midpoints
  function strokePath(pts) {
    var n = pts.length / 2;
    if (n < 1) return '';
    var d = 'M' + fmt(pts[0]) + ' ' + fmt(pts[1]);
    if (n === 1) return d + ' L' + fmt(pts[0]) + ' ' + fmt(pts[1]);
    if (n === 2) return d + ' L' + fmt(pts[2]) + ' ' + fmt(pts[3]);
    for (var i = 1; i < n - 1; i++) {
      var x = pts[2 * i], y = pts[2 * i + 1], mx = (x + pts[2 * i + 2]) / 2, my = (y + pts[2 * i + 3]) / 2;
      d += ' Q' + fmt(x) + ' ' + fmt(y) + ' ' + fmt(mx) + ' ' + fmt(my);
    }
    return d + ' L' + fmt(pts[2 * n - 2]) + ' ' + fmt(pts[2 * n - 1]);
  }

  // a text mark's box: (x, y) is its top-left corner
  function textBox(d) {
    var lines = String(d.text || '').split('\n');
    var longest = lines.reduce(function (m, l) { return Math.max(m, l.length); }, 1);
    return { x: d.x, y: d.y, w: 0.55 * d.size * longest, h: 1.2 * d.size * lines.length };
  }

  // ids of the live marks within r of (x, y)
  function hitTest(marks, x, y, r) {
    var out = [];
    marks.forEach(function (m) {
      if (m.deleted) return;
      var d = m.data;
      if (m.kind === 'stroke') {
        var p = d.pts, lim = r + d.w / 2;
        for (var i = 0; i + 3 < p.length; i += 2) {
          if (segDist(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]) <= lim) { out.push(m.id); return; }
        }
      } else if (m.kind === 'text') {
        var b = textBox(d);
        if (x >= b.x - r && x <= b.x + b.w + r && y >= b.y - r && y <= b.y + b.h + r) out.push(m.id);
      }
    });
    return out;
  }

  function colorFor(clientId, isTutor) {
    if (isTutor) return TUTOR_COLOR;
    var h = 0x811c9dc5, s = String(clientId || '');
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    h ^= h >>> 16; h = Math.imul(h, 0x45d9f3b) >>> 0; h = (h ^ (h >>> 16)) >>> 0;   // mix, so similar ids spread too (kept unsigned)
    return PALETTE[h % PALETTE.length];
  }

  var num = function (v, lo, hi) { return typeof v === 'number' && isFinite(v) && v >= lo && v <= hi; };
  var COLOR = /^#[0-9a-fA-F]{6}$/;
  // the same limits as papan_board_check_mark (except the page-exists check)
  function validMark(m, wide) {
    var maxX = fullW(wide) + 0.05;
    if (!m || typeof m !== 'object') return false;
    if (typeof m.id !== 'string' || m.id.length < 1 || m.id.length > 40) return false;
    if (typeof m.author !== 'string' || m.author.length < 1 || m.author.length > 40) return false;
    if (m.name != null && String(m.name).length > 60) return false;
    if (typeof m.page !== 'string' || !m.page) return false;
    var d = m.data;
    if (!d || typeof d !== 'object' || !COLOR.test(d.color || '')) return false;
    if (m.kind === 'stroke') {
      var p = d.pts;
      if ((d.tool !== 'pen' && d.tool !== 'hl') || !num(d.w, 0.001, 0.05) || !Array.isArray(p)) return false;
      if (p.length < 4 || p.length > 4000 || p.length % 2) return false;
      for (var i = 0; i < p.length; i++) if (!num(p[i], -0.05, i % 2 ? 3.05 : maxX)) return false;
      return true;
    }
    if (m.kind === 'text') {
      return num(d.x, -0.05, maxX) && num(d.y, -0.05, 3.05) && num(d.size, 0.01, 0.08)
        && typeof d.text === 'string' && d.text.length >= 1 && d.text.length <= 500;
    }
    return false;
  }

  // per-person undo/redo. Actions: {op:'put', before, after} | {op:'erase', marks}. Ops: {type:'put', mark} | {type:'erase', ids, deleted}
  var DEPTH = 200;
  function inverse(a) {
    if (a.op === 'put') return a.before ? [{ type: 'put', mark: a.before }] : [{ type: 'erase', ids: [a.after.id], deleted: true }];
    return [{ type: 'erase', ids: a.marks.map(function (m) { return m.id; }), deleted: false, marks: a.marks }];
  }
  function forward(a) {
    if (a.op === 'put') return a.before ? [{ type: 'put', mark: a.after }] : [{ type: 'erase', ids: [a.after.id], deleted: false }];
    return [{ type: 'erase', ids: a.marks.map(function (m) { return m.id; }), deleted: true }];
  }
  function History() { this.done = []; this.undone = []; }
  History.prototype.record = function (a) {
    this.done.push(a); if (this.done.length > DEPTH) this.done.shift();
    this.undone = [];
  };
  History.prototype.undo = function () {
    var a = this.done.pop(); if (!a) return null;
    this.undone.push(a); return inverse(a);
  };
  History.prototype.redo = function () {
    var a = this.undone.pop(); if (!a) return null;
    this.done.push(a); return forward(a);
  };
  History.prototype.canUndo = function () { return this.done.length > 0; };
  History.prototype.canRedo = function () { return this.undone.length > 0; };
  History.prototype.clear = function () { this.done = []; this.undone = []; };

  // download name: papan-<room slug>-<YYYY-MM-DD>.pdf (local date)
  // a board title becomes the file name as typed (minus characters files can't hold); else papan-<room>-<date>.pdf
  function fileName(room, date, title) {
    var t = String(title || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (t) return t + '.pdf';
    var slug = String(room || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'board';
    var p = function (v) { return (v < 10 ? '0' : '') + v; };
    return 'papan-' + slug + '-' + date.getFullYear() + '-' + p(date.getMonth() + 1) + '-' + p(date.getDate()) + '.pdf';
  }

  // the name on someone else's writing within r of (x, y): the newest mark on top wins; your own writing and nameless marks give null
  function nameAt(marks, x, y, r, me) {
    var theirs = [], byId = {};
    marks.forEach(function (m) { if (m.author !== me && m.name) { theirs.push(m); byId[m.id] = m; } });
    var hits = hitTest(theirs, x, y, r);
    return hits.length ? byId[hits[hits.length - 1]].name : null;
  }

  return { nameAt: nameAt, WIDE_W: WIDE_W, fullW: fullW, PAGE_W: PAGE_W, MARGIN_W: MARGIN_W, FULL_W: FULL_W, A4_H: A4_H, TUTOR_COLOR: TUTOR_COLOR, PALETTE: PALETTE, BLACK: BLACK, paperOf: paperOf, onBlack: onBlack, inkOn: inkOn, markX: markX,
    pageSize: pageSize, toUnits: toUnits, simplify: simplify, strokePath: strokePath, textBox: textBox, hitTest: hitTest,
    colorFor: colorFor, validMark: validMark, History: History, fileName: fileName };
});
