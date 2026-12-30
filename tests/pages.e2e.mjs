// Note pages, blank pages, removing and hiding pages.  cd tests && node --test --test-concurrency=1 pages.e2e.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, makePdf } from './harness.mjs';

let env;
before(async () => { env = await startEnv(); });
after(async () => { await env.close(); });

const BOARD = '/';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function pdfRoom(pages = 2) {
  const { token } = await env.createRoom('Room');
  const file = await env.putFile(await makePdf(pages), { kind: 'pdf', pages });
  await env.rpc('papan_board_start', { p_token: token, p_file: file });
  return token;
}
async function ready(page) { await page.waitForFunction(() => window.__papan && window.__papan.chan && document.querySelector('.page')); await wait(150); }
async function tutor(token) { const p = await env.open(BOARD, 'r=' + token, { admin: true }); await ready(p); p.setDefaultTimeout(8000); return p; }
async function student(token, name = 'Rina') {
  const ctx = await env.otherBrowser(); const page = await ctx.newPage();
  page.on('pageerror', (e) => env.errors.push(String(e))); page.on('dialog', (d) => d.accept().catch(() => {}));
  await page.evaluateOnNewDocument((n) => localStorage.setItem('papan-name', n), name);
  await page.goto(`${env.origin}${BOARD}?mock=1&r=${token}`, { waitUntil: 'networkidle2' });
  await ready(page); page.setDefaultTimeout(8000); page.ctx = ctx; return page;
}
const kinds = (page) => page.$$eval('.page', (l) => l.map((p) => p.dataset.kind));
const clickIn = (page, sel, i = 0) => page.$$eval(sel, (l, i) => l[i].click(), i);

test('two note pages under p. 1 appear for both, labelled (1) and (2), before p. 2', async () => {
  const token = await pdfRoom(2);
  const a = await tutor(token), b = await student(token);
  await clickIn(a, '.add-note', 0);
  await b.waitForFunction(() => document.querySelectorAll('.page').length === 3);
  await clickIn(b, '.add-note', 0);
  await a.waitForFunction(() => document.querySelectorAll('.page').length === 4);
  assert.deepEqual(await kinds(a), ['pdf', 'note', 'note', 'pdf']);
  assert.deepEqual(await a.$$eval('.page[data-kind="note"] .page-label', (l) => l.map((e) => e.textContent)), ['Notes · p. 1 (1)', 'Notes · p. 1 (2)']);
  assert.equal(await a.$eval('#page-ind', (e) => e.textContent), 'p. 1 / 2', 'note pages are not counted');
  const s = await a.$eval('.page[data-kind="note"]', (p) => p.offsetHeight / p.offsetWidth);
  assert.ok(Math.abs(s - 1.414 / 1.5) < 0.01, 'note page is A4-tall at full width');
  await a.close(); await b.ctx.close();
});

test('add page puts a blank page at the end of any board', async () => {
  const token = await pdfRoom(1);
  const b = await student(token);
  await b.click('#add-page');
  await b.waitForFunction(() => document.querySelectorAll('.page').length === 2);
  assert.deepEqual(await kinds(b), ['pdf', 'blank']);
  assert.equal(await b.$eval('#page-ind', (e) => e.textContent.split(' / ')[1]), '2');
  await b.ctx.close();
});

test('remove an empty note page; not offered when it has a mark', async () => {
  const token = await pdfRoom(1);
  const b = await student(token);
  await clickIn(b, '.add-note', 0);
  await b.waitForFunction(() => document.querySelectorAll('.page').length === 2);
  const rmVisible = () => b.$eval('.page[data-kind="note"]', (p) => { const r = p.parentElement.querySelector('.rm-page'); return !!r && r.offsetParent !== null; });
  assert.equal(await rmVisible(), true);
  assert.equal(await b.$$eval('.page[data-kind="pdf"]', (l) => l.map((p) => !!p.parentElement.querySelector('.rm-page')).some(Boolean)), false, 'pdf pages cannot be removed');
  // draw on the note page → Remove disappears
  const r = await b.$eval('.page[data-kind="note"]', (p) => { p.scrollIntoView({ block: 'start' }); const r = p.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await b.mouse.move(r.x + r.w * 0.2, r.y + r.h * 0.2); await b.mouse.down(); await b.mouse.move(r.x + r.w * 0.4, r.y + r.h * 0.25, { steps: 5 }); await b.mouse.up();
  await b.waitForFunction(() => document.querySelectorAll('.page[data-kind="note"] .mark').length === 1);
  assert.equal(await rmVisible(), false);
  await b.click('#undo');
  assert.equal(await rmVisible(), true);
  await b.$eval('.page[data-kind="note"]', (p) => p.parentElement.querySelector('.rm-page').click());
  await b.waitForFunction(() => document.querySelectorAll('.page').length === 1);
  await b.ctx.close();
});

test('drawing on a note page uses its full width', async () => {
  const token = await pdfRoom(1);
  const b = await student(token);
  await clickIn(b, '.add-note', 0);
  await b.waitForFunction(() => document.querySelectorAll('.page').length === 2);
  const r = await b.$eval('.page[data-kind="note"]', (p) => { p.scrollIntoView({ block: 'start' }); const r = p.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await b.mouse.click(r.x + r.w * (1.4 / 1.5), r.y + r.h * 0.1);
  await wait(300);
  const m = (await env.rpc('papan_board_get', { p_token: token }, false)).marks[0];
  assert.ok(m.data.pts[0] > 1.3, `x = ${m.data.pts[0]}`);
  await b.ctx.close();
});

test('anyone can hide pages; a run of hidden pages folds into one strip; Show brings them back with their marks', async () => {
  const token = await pdfRoom(4);
  const a = await tutor(token), b = await student(token);
  // a mark on p. 3 first
  const r = await a.$$eval('.page', (l) => { const r = l[2].getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await a.evaluate((y) => { document.querySelector('#board').scrollTop += y - 200; }, r.y);
  const r2 = await a.$$eval('.page', (l) => { const r = l[2].getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  await a.mouse.move(r2.x + r2.w * 0.2, r2.y + 40); await a.mouse.down(); await a.mouse.move(r2.x + r2.w * 0.5, r2.y + 60, { steps: 5 }); await a.mouse.up();
  await b.waitForFunction(() => document.querySelectorAll('.page .mark').length === 1);
  // b (a student) hides p. 2 and p. 3
  await clickIn(b, '.hide-page', 1);
  await a.waitForFunction(() => document.querySelectorAll('.page').length === 3);
  await clickIn(b, '.hide-page', 1);   // p. 3 is now the second visible page
  await a.waitForFunction(() => document.querySelectorAll('.page').length === 2);
  assert.equal(await a.$$eval('.hidden-strip', (l) => l.length), 1);
  assert.match(await a.$eval('.hidden-strip span', (e) => e.textContent), /^p\. 2 – 3 hidden$/);
  assert.equal(await a.$eval('#page-ind', (e) => e.textContent.split(' / ')[1]), '2', 'hidden pages are not counted');
  // show them again: the mark is still there
  await a.click('.hidden-strip .show-pages');
  await b.waitForFunction(() => document.querySelectorAll('.page').length === 4 && !document.querySelector('.hidden-strip'));
  assert.equal(await b.$$eval('.page .mark', (l) => l.length), 1);
  await a.close(); await b.ctx.close();
});
