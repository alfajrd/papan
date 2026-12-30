// Board viewer: pages, zoom, names, presence, live material changes.  cd tests && node --test board.e2e.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startEnv, makePdf, makePng } from './harness.mjs';

let env;
before(async () => { env = await startEnv(); });
after(async () => { await env.close(); });

const BOARD = '/';
async function pdfRoom(pages = 3, name = 'Sarah') {
  const { token } = await env.createRoom(name);
  const file = await env.putFile(await makePdf(pages), { kind: 'pdf', pages });
  await env.rpc('papan_board_start', { p_token: token, p_file: file });
  return token;
}
// a student who has already typed their name
async function student(token, { ctx, name = 'Rina', viewport } = {}) {
  const c = ctx || await env.otherBrowser();
  const page = await env.open(BOARD, 'r=' + token, { ctx: c, viewport });
  await page.waitForSelector('#name-dlg:not(.hidden)');
  await page.type('#name-input', name);
  await page.click('#name-ok');
  await page.waitForSelector('#name-dlg.hidden', { hidden: false });
  return { page, ctx: c };
}
const box = (page, sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { w: r.width, h: r.height, x: r.x, y: r.y }; });

test('student is asked for a name once', async () => {
  const token = await pdfRoom(1);
  const { page, ctx } = await student(token, { name: 'Rina' });
  assert.equal(await page.evaluate(() => localStorage.getItem('papan-name')), 'Rina');
  assert.match(await page.evaluate(() => localStorage.getItem('papan-client')), /^[0-9a-f]{16}$/);
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('.page');
  assert.equal(await page.$eval('#name-dlg', (e) => e.classList.contains('hidden')), true);
  await ctx.close();
});

test('an empty name is refused', async () => {
  const token = await pdfRoom(1);
  const ctx = await env.otherBrowser();
  const page = await env.open(BOARD, 'r=' + token, { ctx });
  await page.waitForSelector('#name-dlg:not(.hidden)');
  await page.type('#name-input', '   ');
  await page.click('#name-ok');
  assert.equal(await page.$eval('#name-dlg', (e) => e.classList.contains('hidden')), false);
  await ctx.close();
});

test('tutor skips the name prompt', async () => {
  const token = await pdfRoom(1);
  const page = await env.open(BOARD, 'r=' + token, { admin: true });
  await page.waitForSelector('.page');
  assert.equal(await page.$eval('#name-dlg', (e) => e.classList.contains('hidden')), true);
  await page.close();
});

test('renders all pdf pages with margins', async () => {
  const token = await pdfRoom(3);
  const { page, ctx } = await student(token);
  await page.waitForFunction(() => document.querySelectorAll('.page').length === 3);
  const p = await box(page, '.page'), c = await box(page, '.page canvas');
  assert.ok(Math.abs(c.w / p.w - 2 / 3) < 0.01, `canvas ${c.w} of page ${p.w}`);
  assert.ok(Math.abs(p.h / p.w - (792 / 612) / 1.5) < 0.01, 'page height follows the pdf page');
  await page.waitForFunction(() => { const c = document.querySelector('.page canvas'); return c && c.dataset.rendered; });
  assert.equal(await page.$eval('#page-ind', (e) => e.textContent), 'p. 1 / 3');
  assert.deepEqual(env.errors, []);
  await ctx.close();
});

test('an image page keeps the image proportions', async () => {
  const { token } = await env.createRoom('Img');
  const file = await env.putFile(makePng(400, 300), { kind: 'image', ext: 'png' });
  await env.rpc('papan_board_start', { p_token: token, p_file: file });
  const { page, ctx } = await student(token);
  await page.waitForSelector('.page img');
  await page.waitForFunction(() => { const p = document.querySelector('.page'); return p && Math.abs(p.offsetHeight / p.offsetWidth - 0.5) < 0.01; });
  await ctx.close();
});

test('zoom buttons change size and stay crisp', async () => {
  const token = await pdfRoom(1);
  const { page, ctx } = await student(token);
  await page.waitForFunction(() => { const c = document.querySelector('.page canvas'); return c && c.dataset.rendered; });
  const w1 = (await box(page, '.page')).w;
  await page.click('#zoom-in');
  assert.equal(await page.$eval('#zoom-pct', (e) => e.textContent), '125%');
  const w2 = (await box(page, '.page')).w;
  assert.ok(Math.abs(w2 / w1 - 1.25) < 0.01, `${w1} → ${w2}`);
  await new Promise((r) => setTimeout(r, 400));
  const ok = await page.$eval('.page canvas', (c) => c.width >= Math.min(4096, Math.floor(c.getBoundingClientRect().width * devicePixelRatio)) - 1);
  assert.ok(ok, 'canvas re-rendered at the new size');
  await page.click('#zoom-out'); await page.click('#zoom-out');
  assert.equal(await page.$eval('#zoom-pct', (e) => e.textContent), '80%');
  await ctx.close();
});

test('blank material shows one blank page with the room paper', async () => {
  const { token } = await env.createRoom('Blank');
  await env.rpc('papan_board_set_paper', { p_token: token, p_page: null, p_paper: 'lined' });
  await env.rpc('papan_board_start', { p_token: token, p_file: null });
  const { page, ctx } = await student(token);
  await page.waitForSelector('.page');
  assert.equal(await page.$$eval('.page', (l) => l.length), 1);
  assert.equal(await page.$eval('.page', (e) => e.dataset.paper), 'lined');
  assert.ok(await page.$('.page svg.marks pattern'), 'paper pattern drawn');
  await ctx.close();
});

test('empty, deleted and invalid states', async () => {
  const { token } = await env.createRoom('Empty');
  const { page, ctx } = await student(token);
  await page.waitForSelector('#empty:not(.hidden)');
  assert.equal(await page.$eval('#empty', (e) => e.textContent.trim()), 'No material loaded yet.');
  const t2 = await pdfRoom(1);
  await env.db.query(`update papan_board set last_edit_at = now() - interval '8 days' where token = $1`, [t2]);
  await env.rpc('papan_board_sweep', {}, false);
  const p2 = await env.open(BOARD, 'r=' + t2, { ctx });
  await p2.waitForSelector('#empty:not(.hidden)');
  assert.equal(await p2.$eval('#empty', (e) => e.textContent.trim()), 'This material has been deleted.');
  const p3 = await env.open(BOARD, 'r=nope', { ctx });
  await p3.waitForSelector('#empty:not(.hidden)');
  assert.equal(await p3.$eval('#empty', (e) => e.textContent.trim()), 'This board link is not valid.');
  await ctx.close();
});

test('presence shows two people', async () => {
  const token = await pdfRoom(1);
  const tutor = await env.open(BOARD, 'r=' + token, { admin: true });
  const { ctx } = await student(token, { name: 'Rina' });
  await tutor.waitForFunction(() => document.querySelector('#who').textContent === '2 here');
  assert.match(await tutor.$eval('#who', (e) => e.title), /Rina/);
  assert.match(await tutor.$eval('#who', (e) => e.title), /Tutor/);
  await tutor.close(); await ctx.close();
});

test('the board pings last seen', async () => {
  const token = await pdfRoom(1);
  const { ctx } = await student(token);
  const r = (await env.db.query(`select last_seen_at from papan_board where token = $1`, [token])).rows[0];
  assert.ok(r.last_seen_at);
  await ctx.close();
});

test('material change reaches students live', async () => {
  const token = await pdfRoom(2);
  const { page, ctx } = await student(token);
  await page.waitForFunction(() => document.querySelectorAll('.page').length === 2);
  const tutor = await env.open(BOARD, 'r=' + token, { admin: true });
  await tutor.waitForSelector('.page');
  await tutor.evaluate(async (t) => { const net = PapanNet.create(); await net.rpc('papan_board_start', { p_token: t, p_file: null }); await window.__papanSend('material', {}); }, token);
  await page.waitForFunction(() => document.querySelectorAll('.page').length === 1 && document.querySelector('.page').dataset.kind === 'blank');
  await tutor.close(); await ctx.close();
});

test('resizing the window keeps the same spot in view and resizes pages', async () => {
  const token = await pdfRoom(3);
  const { page, ctx } = await student(token);
  await page.waitForFunction(() => document.querySelectorAll('.page').length === 3);
  const w1 = (await box(page, '.page')).w;
  await page.setViewport({ width: 600, height: 700 });
  await page.waitForFunction((w1) => document.querySelector('.page').getBoundingClientRect().width < w1 - 50, {}, w1);
  assert.equal(await page.$eval('#board', (e) => e.scrollTop), 0, 'still at the top');
  await ctx.close();
});
