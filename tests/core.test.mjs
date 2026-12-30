// Pure logic for / (core.js).  cd tests && node --test core.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const P = createRequire(import.meta.url)('../core.js');

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const stroke = (id, pts, extra = {}) => ({ id, page: 'p', author: 'a', name: 'A', kind: 'stroke', deleted: false,
  data: { tool: 'pen', color: '#1f5fbf', w: 0.004, pts }, ...extra });
const text = (id, x, y, t = 'hello', size = 0.025) => ({ id, page: 'p', author: 'a', name: 'A', kind: 'text', deleted: false,
  data: { x, y, text: t, color: '#1f5fbf', size } });

test('constants', () => {
  assert.equal(P.PAGE_W, 1); assert.equal(P.MARGIN_W, 0.5); assert.equal(P.FULL_W, 1.5); assert.equal(P.A4_H, 1.414);
  assert.equal(P.TUTOR_COLOR, '#8E2B1E'); assert.equal(P.PALETTE.length, 6);
});

test('pageSize', () => {
  assert.deepEqual(P.pageSize({ kind: 'pdf' }, 1.294), { w: 1.5, h: 1.294 });
  assert.deepEqual(P.pageSize({ kind: 'image' }, 0.5), { w: 1.5, h: 0.5 });
  assert.deepEqual(P.pageSize({ kind: 'blank' }), { w: 1.5, h: 1.414 });
  assert.deepEqual(P.pageSize({ kind: 'note' }), { w: 1.5, h: 1.414 });
  assert.deepEqual(P.pageSize({ kind: 'pdf' }), { w: 1.5, h: 1.414 }, 'unknown aspect falls back to A4');
});

test('toUnits maps a click at the margin edge', () => {
  const u = P.toUnits(600, 300, 900);
  close(u.x, 1); close(u.y, 0.5);
});

test('same point at two widths', () => {
  const a = P.toUnits(150, 150, 375), b = P.toUnits(512, 512, 1280);
  close(a.x, b.x); close(a.y, b.y);
});

test('simplify keeps ends and drops collinear points', () => {
  assert.deepEqual(P.simplify([0, 0, 0.5, 0.5, 1, 1]), [0, 0, 1, 1]);
  assert.deepEqual(P.simplify([0, 0, 0.5, 0.2, 1, 0]), [0, 0, 0.5, 0.2, 1, 0]);
  assert.deepEqual(P.simplify([0.123456, 0.1, 0.123456, 0.1]), [0.1235, 0.1, 0.1235, 0.1], 'rounded to 4 decimals');
  assert.deepEqual(P.simplify([0.2, 0.2]), [0.2, 0.2, 0.2, 0.2], 'a single tap becomes a dot (two equal points)');
});

test('strokePath draws a path through the points', () => {
  const d = P.strokePath([0, 0, 0.5, 0.5, 1, 0]);
  assert.match(d, /^M0 0 /); assert.match(d, /Q/); assert.match(d, /1 0$/);
  assert.match(P.strokePath([0.2, 0.2, 0.2, 0.2]), /^M0\.2 0\.2 L0\.2 0\.2$/);
});

test('hitTest finds a stroke near its segment and misses far away', () => {
  const marks = [stroke('s', [0, 0, 1, 0])];
  assert.deepEqual(P.hitTest(marks, 0.5, 0.005, 0.01), ['s']);
  assert.deepEqual(P.hitTest(marks, 0.5, 0.1, 0.01), []);
  assert.deepEqual(P.hitTest([{ ...marks[0], deleted: true }], 0.5, 0, 0.01), [], 'deleted marks are skipped');
});

test('hitTest finds text inside its box', () => {
  const marks = [text('t', 0.2, 0.2, 'hello')];          // box ≈ 0.2..0.269 × 0.2..0.23
  assert.deepEqual(P.hitTest(marks, 0.22, 0.21, 0.005), ['t']);
  assert.deepEqual(P.hitTest(marks, 0.5, 0.5, 0.005), []);
  assert.deepEqual(P.hitTest([text('t2', 0.2, 0.2, 'a\nb\nc')], 0.205, 0.28, 0.001), ['t2'], 'multi-line height');
});

test('colorFor is stable and tutor is Mengkudu', () => {
  assert.equal(P.colorFor('abc', true), '#8E2B1E');
  assert.equal(P.colorFor('abc', false), P.colorFor('abc', false));
  assert.ok(P.PALETTE.includes(P.colorFor('abc', false)));
  const seen = new Set(['a1', 'b2', 'c3', 'd4', 'e5', 'f6', 'g7', 'h8'].map((c) => P.colorFor(c, false)));
  assert.ok(seen.size >= 3, 'spreads over the palette');
});

test('validMark mirrors the server limits', () => {
  assert.equal(P.validMark(stroke('s', [0.1, 0.1, 0.2, 0.2])), true);
  assert.equal(P.validMark(stroke('s', [0.1, 0.1, 0.2])), false);
  assert.equal(P.validMark(stroke('s', Array(4002).fill(0.1))), false);
  assert.equal(P.validMark(stroke('s', [0.1, 0.1, 2, 0.2])), false);
  assert.equal(P.validMark(text('t', 0.2, 0.2, 'x'.repeat(501))), false);
  assert.equal(P.validMark(text('t', 0.2, 0.2, '')), false);
  assert.equal(P.validMark(text('t', 0.2, 0.2, 'ok')), true);
});

test('undo put → erase; redo → put again', () => {
  const h = new P.History(); const m = stroke('s', [0, 0, 1, 1]);
  h.record({ op: 'put', before: null, after: m });
  assert.deepEqual(h.undo(), [{ type: 'erase', ids: ['s'], deleted: true }]);
  assert.deepEqual(h.redo(), [{ type: 'erase', ids: ['s'], deleted: false }]);
  assert.equal(h.redo(), null);
});

test('undo erase restores', () => {
  const h = new P.History(); const a = stroke('a', [0, 0, 1, 1]), b = stroke('b', [0, 0, 1, 1]);
  h.record({ op: 'erase', marks: [a, b] });
  assert.deepEqual(h.undo(), [{ type: 'erase', ids: ['a', 'b'], deleted: false, marks: [a, b] }], 'carries copies to restore marks no longer in memory');
  assert.deepEqual(h.redo(), [{ type: 'erase', ids: ['a', 'b'], deleted: true }]);
});

test('undo after remote erase still yields an idempotent erase', () => {
  const h = new P.History(); const m = stroke('s', [0, 0, 1, 1]);
  h.record({ op: 'put', before: null, after: m });
  // someone else erased 's' meanwhile — the op is the same and harmless to re-apply
  assert.doesNotThrow(() => assert.deepEqual(h.undo(), [{ type: 'erase', ids: ['s'], deleted: true }]));
});

test('undo text edit restores previous text', () => {
  const h = new P.History(); const before = text('t', 0.2, 0.2, 'old'), after = text('t', 0.2, 0.2, 'new');
  h.record({ op: 'put', before, after });
  assert.deepEqual(h.undo(), [{ type: 'put', mark: before }]);
  assert.deepEqual(h.redo(), [{ type: 'put', mark: after }]);
});

test('new action clears redo', () => {
  const h = new P.History();
  h.record({ op: 'put', before: null, after: stroke('a', [0, 0, 1, 1]) });
  h.undo();
  h.record({ op: 'put', before: null, after: stroke('b', [0, 0, 1, 1]) });
  assert.equal(h.redo(), null);
  assert.equal(h.canRedo(), false); assert.equal(h.canUndo(), true);
});

test('depth cap 200', () => {
  const h = new P.History();
  for (let i = 0; i < 250; i++) h.record({ op: 'put', before: null, after: stroke('s' + i, [0, 0, 1, 1]) });
  let n = 0; while (h.undo()) n++;
  assert.equal(n, 200);
  h.clear(); assert.equal(h.canUndo(), false);
});

test('fileName slugs the room name', () => {
  assert.equal(P.fileName('Sarah (BIPA) — Kelas 1', new Date('2026-12-28T10:00:00')), 'papan-sarah-bipa-kelas-1-2026-12-28.pdf');
  assert.equal(P.fileName('', new Date('2026-01-02T10:00:00')), 'papan-board-2026-01-02.pdf');
  assert.equal(P.fileName('Sarah', new Date('2026-01-02T10:00:00'), 'Unit 3: Past simple / A'), 'Unit 3 Past simple A.pdf', 'a board title becomes the file name');
  assert.equal(P.fileName('Sarah', new Date('2026-01-02T10:00:00'), '  '), 'papan-sarah-2026-01-02.pdf');
});

test('colorFor always returns a palette colour (any client id)', () => {
  for (let i = 0; i < 2000; i++) {
    const id = Array.from({ length: 16 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
    assert.ok(P.PALETTE.includes(P.colorFor(id, false)), id);
  }
});

test('black paper: which marks sit on black, and their lighter ink', () => {
  assert.equal(P.BLACK, '#1c1c1a');
  const blank = { id: 'b', kind: 'blank', paper: 'black' }, file = { id: 'p', kind: 'pdf', src: 'f', n: 1 };
  assert.equal(P.onBlack(blank, 'plain', 0.2), true, 'a black blank page is black everywhere');
  assert.equal(P.onBlack(file, 'black', 0.5), false, 'the workbook side of a file page stays white');
  assert.equal(P.onBlack(file, 'black', 1.2), true, 'its margin follows the room paper');
  assert.equal(P.onBlack({ ...file, paper: 'grid' }, 'black', 1.2), false, 'a page override wins');
  assert.equal(P.onBlack({ id: 'n', kind: 'note' }, 'lined', 0.1), false);
  assert.equal(P.onBlack({ id: 'n', kind: 'note' }, 'black-grid', 0.1), true, 'black with a grid is black too');
  assert.deepEqual(P.paperOf('black-grid'), { dark: true, pattern: 'grid' });
  assert.deepEqual(P.paperOf('black'), { dark: true, pattern: 'plain' });
  assert.deepEqual(P.paperOf('dots'), { dark: false, pattern: 'dots' });
  assert.deepEqual(P.paperOf(undefined), { dark: false, pattern: 'plain' });
  assert.equal(P.inkOn('#8E2B1E', true), '#d2aaa5');
  assert.equal(P.inkOn('#8E2B1E', false), '#8E2B1E');
  assert.equal(P.markX({ pts: [1.3, 0.2, 1.4, 0.3] }), 1.3);
  assert.equal(P.markX({ x: 0.4, y: 0.1, text: 'a' }), 0.4);
});

test('wide margin: pages are 2 units across, clicks map to the wider page', () => {
  assert.equal(P.fullW(false), 1.5); assert.equal(P.fullW(true), 2);
  assert.deepEqual(P.pageSize({ kind: 'pdf' }, 1.294, true), { w: 2, h: 1.294 });
  assert.deepEqual(P.pageSize({ kind: 'note' }, undefined, true), { w: 2, h: 1.414 });
  const u = P.toUnits(600, 300, 1200, 2);   // halfway across a 2-unit page = the PDF's right edge
  close(u.x, 1); close(u.y, 0.5);
});

test('wide margin: validMark allows ink up to 2 units only on a wide board', () => {
  assert.equal(P.validMark(stroke('s', [1.2, 0.1, 1.9, 0.2]), true), true);
  assert.equal(P.validMark(stroke('s', [1.2, 0.1, 1.9, 0.2])), false);
  assert.equal(P.validMark(text('t', 1.8, 0.2), true), true);
  assert.equal(P.validMark(text('t', 1.8, 0.2)), false);
  assert.equal(P.validMark(stroke('s', [1.2, 0.1, 2.1, 0.2]), true), false);
});

test('nameAt: the name on the writing near the pointer, newest on top, never your own', () => {
  const marks = [
    stroke('s1', [0.1, 0.1, 0.3, 0.1], { author: 'rina', name: 'Rina' }),
    stroke('s2', [0.1, 0.11, 0.3, 0.11], { author: 'budi', name: 'Budi' }),
    stroke('mine', [0.1, 0.5, 0.3, 0.5], { author: 'me', name: 'Tutor' }),
    text('t1', 0.6, 0.6, 'hi'), stroke('gone', [0.1, 0.8, 0.3, 0.8], { author: 'rina', name: 'Rina', deleted: true }),
    stroke('anon', [0.1, 0.9, 0.3, 0.9], { author: 'x', name: '' }),
  ];
  assert.equal(P.nameAt(marks, 0.2, 0.105, 0.01, 'me'), 'Budi', 'the newest of two close strokes');
  assert.equal(P.nameAt(marks, 0.2, 0.098, 0.002, 'me'), 'Rina');
  assert.equal(P.nameAt(marks, 0.2, 0.5, 0.01, 'me'), null, 'your own writing has no label');
  assert.equal(P.nameAt(marks, 0.61, 0.61, 0.01, 'me'), 'A', 'text marks too');
  assert.equal(P.nameAt(marks, 0.2, 0.8, 0.01, 'me'), null, 'erased writing');
  assert.equal(P.nameAt(marks, 0.2, 0.9, 0.01, 'me'), null, 'no name, no label');
  assert.equal(P.nameAt(marks, 0.2, 0.3, 0.01, 'me'), null, 'nothing near');
});
