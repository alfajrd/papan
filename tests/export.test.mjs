// Download PDF builder (export.js).  cd tests && node --test export.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as PDFLib from 'pdf-lib';
import zlib from 'node:zlib';
import { makePdf, makePng } from './harness.mjs';
const require = createRequire(import.meta.url);
const E = require('../export.js');

const close = (a, b) => assert.ok(Math.abs(a - b) < 0.05, `${a} vs ${b}`);
const sizes = async (bytes) => (await PDFLib.PDFDocument.load(bytes)).getPages().map((p) => [p.getWidth(), p.getHeight()]);
const stroke = (id, page, extra = {}) => ({ id, page, author: 'a', name: 'A', kind: 'stroke', deleted: false,
  data: { tool: 'pen', color: '#1f5fbf', w: 0.004, pts: [0.1, 0.1, 0.5, 0.3, 1.2, 0.4] }, ...extra });
const text = (id, page, t) => ({ id, page, author: 'a', name: 'A', kind: 'text', deleted: false, data: { x: 1.1, y: 0.2, text: t, color: '#8E2B1E', size: 0.025 } });

async function twoPagePdf() { return { f1: { kind: 'pdf', bytes: await makePdf(2) } }; }
const P3 = [{ id: 'pA', kind: 'pdf', src: 'f1', n: 1 }, { id: 'n1', kind: 'note', paper: 'lined' }, { id: 'pB', kind: 'pdf', src: 'f1', n: 2 }];

test('pages p1, note, p2 → 3 pages in board order', async () => {
  const out = await E.build({ PDFLib, files: await twoPagePdf(), pages: P3, marks: [stroke('s', 'pA'), text('t', 'n1', 'hello')] });
  assert.equal((await sizes(out)).length, 3);
  assert.equal(String.fromCharCode(...out.slice(0, 4)), '%PDF');
});

test('workbook page is 1.5× wide, same height; note page is A4 at 1.5× width', async () => {
  const s = await sizes(await E.build({ PDFLib, files: await twoPagePdf(), pages: P3, marks: [] }));
  close(s[0][0], 918); close(s[0][1], 792);
  close(s[1][0], 892.92); close(s[1][1], 841.89);
});

test('a blank board with no files exports', async () => {
  const s = await sizes(await E.build({ PDFLib, files: {}, pages: [{ id: 'b1', kind: 'blank', paper: 'grid' }, { id: 'b2', kind: 'blank', paper: 'dots' }], marks: [stroke('s', 'b1')] }));
  assert.equal(s.length, 2); close(s[0][0], 892.92); close(s[0][1], 841.89);
});

test('an image page keeps its proportions beside its margin', async () => {
  const s = await sizes(await E.build({ PDFLib, files: { f2: { kind: 'image', bytes: makePng(400, 300), type: 'png' } },
    pages: [{ id: 'i1', kind: 'image', src: 'f2', n: 1 }], marks: [] }));
  close(s[0][0], 892.92); close(s[0][1], 595.28 * 0.75);
});

test('hidden pages are left out', async () => {
  const pages = P3.map((p) => (p.id === 'pB' ? { ...p, hidden: true } : p));
  assert.equal((await sizes(await E.build({ PDFLib, files: await twoPagePdf(), pages, marks: [] }))).length, 2);
});

test('non-WinAnsi text does not throw', async () => {
  const out = await E.build({ PDFLib, files: await twoPagePdf(), pages: P3, marks: [text('t', 'n1', '→ ✓ 漢 ok\nline two')] });
  assert.ok(out.length > 100);
});

test('deleted marks are skipped', async () => {
  const files = await twoPagePdf();
  const a = await E.build({ PDFLib, files, pages: P3, marks: [] });
  const b = await E.build({ PDFLib, files, pages: P3, marks: [stroke('s', 'pA', { deleted: true }), { ...text('t', 'n1', 'x'), deleted: true }] });
  const c = await E.build({ PDFLib, files, pages: P3, marks: [stroke('s', 'pA')] });
  assert.equal(b.length, a.length);
  assert.ok(c.length > a.length);
});

test('the original page is embedded, not rasterised', async () => {
  const out = await E.build({ PDFLib, files: await twoPagePdf(), pages: P3, marks: [] });
  const doc = await PDFLib.PDFDocument.load(out);
  const xo = doc.getPages()[0].node.Resources().lookup(PDFLib.PDFName.of('XObject'), PDFLib.PDFDict);
  const first = xo.lookup(xo.keys()[0]);
  assert.equal(first.dict.get(PDFLib.PDFName.of('Subtype')).toString(), '/Form', 'a form XObject (vector page), not an /Image');
});

// the drawing operators of each page, decompressed
async function ops(bytes) {
  const doc = await PDFLib.PDFDocument.load(bytes);
  return doc.getPages().map((pg) => {
    const c = pg.node.Contents(), list = c instanceof PDFLib.PDFArray ? c.asArray().map((r) => doc.context.lookup(r)) : [c];
    return list.map((st) => { const b = Buffer.from(st.getContents()); try { return zlib.inflateSync(b).toString('latin1'); } catch { return b.toString('latin1'); } }).join('\n');
  });
}

test('black paper: the page is filled black and its ink is lightened', async () => {
  const out = await E.build({ PDFLib, files: {}, pages: [{ id: 'b1', kind: 'blank', paper: 'black' }, { id: 'b2', kind: 'blank' }],
    marks: [text('t1', 'b1', 'on black'), text('t2', 'b2', 'on white')] });
  const [black, white] = await ops(out);
  assert.match(black, /0\.1098\d* 0\.1098\d* 0\.1019\d* rg/, 'black fill');
  assert.match(black, /0\.8235\d* 0\.6666\d* 0\.6470\d* rg/, 'tutor ink lightened to #d2aaa5');
  assert.doesNotMatch(white, /0\.1098\d* 0\.1098\d* 0\.1019\d* rg/);
  assert.match(white, /0\.5568\d* 0\.1686\d* 0\.1176\d* rg/, 'tutor ink unchanged on white');
});

test('black grid: white lines on the black page', async () => {
  const [black, plainBlack] = await ops(await E.build({ PDFLib, files: {}, pages: [{ id: 'b1', kind: 'blank', paper: 'black-grid' }, { id: 'b2', kind: 'blank', paper: 'black' }], marks: [] }));
  assert.match(black, /0\.1098\d* 0\.1098\d* 0\.1019\d* rg/, 'black fill');
  assert.match(black, /\b1 1 1 RG/, 'white grid lines');
  assert.doesNotMatch(plainBlack, /\b1 1 1 RG/, 'plain black has no lines');
});

test('a stroke keeps its real thickness (the path is already scaled to the page)', async () => {
  const [ops0] = await ops(await E.build({ PDFLib, files: {}, pages: [{ id: 'b1', kind: 'blank' }], marks: [stroke('s', 'b1'), stroke('h', 'b1', { data: { tool: 'hl', color: '#1d8a4e', w: 0.02, pts: [0.1, 0.5, 0.6, 0.5] } })] }));
  const widths = [...ops0.matchAll(/-?[\d.]+ 0 0 -?[\d.]+ 0 0 cm\s+(?:[\d.]+ ){3}RG\s+([\d.]+) w/g)].map((m) => Number(m[1]));
  assert.deepEqual(widths, [0.004, 0.02], 'line width in page units, inside the scaled path');
});

test('wide margin: every page is twice the original width, ink in the wide part is kept', async () => {
  const out = await E.build({ PDFLib, wide: true, files: await twoPagePdf(), pages: P3,
    marks: [stroke('s', 'pA', { data: { tool: 'pen', color: '#1f5fbf', w: 0.004, pts: [1.2, 0.1, 1.9, 0.3] } })] });
  const s = await sizes(out);
  close(s[0][0], 1224); close(s[0][1], 792);        // 612 pt letter page + a 612 pt margin
  close(s[1][0], 1190.56); close(s[1][1], 841.89);  // note page: 2 × A4 width
});

test('wide margin: black paper fills the whole wider margin', async () => {
  const [ops0] = await ops(await E.build({ PDFLib, wide: true, paper: 'black', files: {}, pages: [{ id: 'b1', kind: 'blank' }], marks: [] }));
  assert.match(ops0, /1190\.56 841\.89 l\n1190\.56 0 l/, "the black fill reaches the wide page edge");
});
