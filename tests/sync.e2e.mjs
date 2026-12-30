// Edge cases of live sync found in the whole-branch review.  cd tests && node --test --test-concurrency=1 sync.e2e.mjs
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
async function student(token, { name = 'Rina', fast = false, noReady = false } = {}) {
  const ctx = await env.otherBrowser(); const page = await ctx.newPage();
  page.on('pageerror', (e) => env.errors.push(String(e))); page.on('dialog', (d) => d.accept().catch(() => {}));
  await page.evaluateOnNewDocument((n, fast) => { if (n) localStorage.setItem('papan-name', n); if (fast) window.__papanRetry = [30, 60, 90]; }, name, fast);
  await page.goto(`${env.origin}${BOARD}?mock=1&r=${token}`, { waitUntil: 'networkidle2' });
  page.setDefaultTimeout(8000); page.ctx = ctx;
  if (!noReady) await ready(page);
  return page;
}
async function pt(page, fx, fy, i = 0) {
  return page.evaluate((fx, fy, i) => { const r = document.querySelectorAll('.page')[i].getBoundingClientRect(); return { x: r.left + r.width * fx, y: r.top + r.height * fy }; }, fx, fy, i);
}
async function drawLine(page, from, to, { steps = 8 } = {}) {
  const a = await pt(page, from[0], from[1]), b = await pt(page, to[0], to[1]);
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  for (let k = 1; k <= steps; k++) await page.mouse.move(a.x + (b.x - a.x) * k / steps, a.y + (b.y - a.y) * k / steps);
  await page.mouse.up();
}
const count = (page) => page.$$eval('.page g.marks-g .mark', (l) => l.length);
const live = async (token) => (await env.rpc('papan_board_get', { p_token: token }, false)).marks;
const tabBack = (page) => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const page0 = async (token) => (await env.rpc('papan_board_get', { p_token: token }, false));

test('marks saved while a student types their name show once they join', async () => {
  const token = await pdfRoom();
  const s = await student(token, { name: null, noReady: true });
  await s.waitForSelector('#name-dlg:not(.hidden)');
  const g = await page0(token);
  await env.rpc('papan_board_put', { p_token: token, p_material: g.material.id, p_mark: { id: 'early', page: g.pages[0].id, author: 'tutorclient00000', name: 'Tutor', kind: 'stroke',
    data: { tool: 'pen', color: '#8E2B1E', w: 0.004, pts: [0.1, 0.1, 0.4, 0.2] } } }, false);
  await s.type('#name-input', 'Budi'); await s.click('#name-ok');
  await s.waitForSelector('[data-mark="early"]');
  await s.ctx.close();
});

test('a stroke that failed to save stays on screen when the tab comes back, and gets saved', async () => {
  const token = await pdfRoom();
  const b = await student(token, { fast: true });
  env.failRpc(4);
  await drawLine(b, [0.1, 0.4], [0.4, 0.4]);
  await b.waitForFunction(() => document.querySelector('#notice').textContent.startsWith('Not saved'));
  env.failRpc(0);
  env.slowRpc('papan_board_get', 300);
  await tabBack(b);
  await wait(900);
  env.slowRpc('papan_board_get', 0);
  assert.equal(await count(b), 1, 'still on screen');
  assert.equal((await live(token)).length, 1, 'saved');
  await b.ctx.close();
});

test('a failed stroke that is erased later does not come back', async () => {
  const token = await pdfRoom();
  const b = await student(token, { fast: true });
  env.failRpc(4);
  await drawLine(b, [0.1, 0.4], [0.4, 0.4]);
  await b.waitForFunction(() => document.querySelector('#notice').textContent.startsWith('Not saved'));
  env.failRpc(0);
  await b.keyboard.press('e');
  await drawLine(b, [0.25, 0.37], [0.25, 0.43]);
  await wait(800);
  assert.equal(await count(b), 0);
  assert.equal((await live(token)).length, 0, 'not resurrected on the server');
  await b.ctx.close();
});

test('undo an erase after a refetch brings the mark back on screen', async () => {
  const token = await pdfRoom();
  const b = await student(token);
  await drawLine(b, [0.1, 0.4], [0.4, 0.4]);
  await wait(300);
  await b.keyboard.press('e');
  await drawLine(b, [0.25, 0.37], [0.25, 0.43]);
  await wait(300);
  assert.equal(await count(b), 0);
  await tabBack(b); await wait(500);       // the refetch drops the erased mark from memory
  await b.click('#undo');
  await b.waitForFunction(() => document.querySelectorAll('.page g.marks-g .mark').length === 1);
  await wait(300);
  assert.equal((await live(token)).length, 1);
  await b.ctx.close();
});

test('someone adding a note page mid-stroke does not drop the stroke', async () => {
  const token = await pdfRoom();
  const t = await tutor(token), b = await student(token);
  const a = await pt(b, 0.1, 0.3), z = await pt(b, 0.4, 0.3);
  await b.mouse.move(a.x, a.y); await b.mouse.down();
  for (let k = 1; k <= 4; k++) await b.mouse.move(a.x + (z.x - a.x) * k / 8, a.y);
  await t.$$eval('.add-note', (l) => l[0].click());
  await b.waitForFunction(() => document.querySelectorAll('.page').length === 3);
  for (let k = 5; k <= 8; k++) await b.mouse.move(a.x + (z.x - a.x) * k / 8, a.y);
  await b.mouse.up();
  await wait(400);
  const m = await live(token);
  assert.equal(m.length, 1, 'stroke saved');
  assert.ok(m[0].data.pts.every((v) => Number.isFinite(v)));
  assert.equal(await b.$eval('#notice', (e) => e.classList.contains('hidden')), true);
  await b.ctx.close(); await t.close();
});

test('a text box keeps its typing when someone adds a note page', async () => {
  const token = await pdfRoom();
  const t = await tutor(token), b = await student(token);
  await b.keyboard.press('t');
  const p = await pt(b, 0.2, 0.3); await b.mouse.click(p.x, p.y);
  await b.waitForFunction(() => document.activeElement && document.activeElement.classList.contains('text-edit'));
  await b.keyboard.type('ab');
  await t.$$eval('.add-note', (l) => l[0].click());
  await b.waitForFunction(() => document.querySelectorAll('.page').length === 3);
  await wait(250);
  await b.keyboard.type('c'); await b.keyboard.press('Enter');
  await wait(400);
  const m = await live(token);
  assert.deepEqual(m.map((x) => x.data.text), ['abc']);
  await b.ctx.close(); await t.close();
});

test('an open text box is dropped quietly when the tutor replaces the material', async () => {
  const token = await pdfRoom();
  const t = await tutor(token), b = await student(token);
  await b.keyboard.press('t');
  const p = await pt(b, 0.2, 0.3); await b.mouse.click(p.x, p.y);
  await b.waitForFunction(() => document.activeElement && document.activeElement.classList.contains('text-edit'));
  await b.keyboard.type('old');
  await env.rpc('papan_board_start', { p_token: token, p_file: null });
  await t.evaluate(() => window.__papanSend('material', {}));
  await b.waitForFunction(() => document.querySelectorAll('.page').length === 1 && document.querySelector('.page').dataset.kind === 'blank');
  const q = await pt(b, 0.5, 0.5); await b.mouse.click(q.x, q.y);
  await wait(500);
  assert.equal(await b.$eval('#notice', (e) => e.classList.contains('hidden')), true, 'no error shown');
  await b.ctx.close(); await t.close();
});

test('no page errors', () => { assert.deepEqual(env.errors, []); });

async function closeAsks(page) {
  let asked = false;
  page.removeAllListeners('dialog');
  page.on('dialog', async (d) => { if (d.type() === 'beforeunload') { asked = true; await d.dismiss(); } else await d.accept(); });
  await page.close({ runBeforeUnload: true });
  await wait(500);
  if (asked && !page.isClosed()) { page.removeAllListeners('dialog'); page.on('dialog', (d) => d.accept()); await page.close(); }
  return asked;
}

test('closing the tab with writing that was not downloaded asks first', async () => {
  const token = await pdfRoom();
  const b = await student(token);
  await drawLine(b, [0.1, 0.4], [0.4, 0.4]);
  await wait(300);
  assert.equal(await closeAsks(b), true);
  await b.ctx.close();
});

test('after downloading, closing does not ask; a new mark asks again', async () => {
  const token = await pdfRoom();
  const b = await student(token);
  await drawLine(b, [0.1, 0.4], [0.4, 0.4]);
  const { mkdtemp } = await import('node:fs/promises'); const os = await import('node:os'); const path = await import('node:path');
  const cdp = await b.createCDPSession();
  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: await mkdtemp(path.join(os.tmpdir(), 'papan-dl-')) });
  await b.click('#download');
  await b.waitForFunction(() => window.__papanDownloadedAt > 0, { timeout: 10000 });
  assert.equal(await closeAsks(b), false, 'downloaded: no question');
  const c = await student(token, { name: 'Rina' });
  await c.click('#download');
  await c.waitForFunction(() => window.__papanDownloadedAt > 0, { timeout: 10000 });
  await drawLine(c, [0.1, 0.6], [0.4, 0.6]);
  await wait(300);
  assert.equal(await closeAsks(c), true, 'changed after the download');
  await b.ctx.close(); await c.ctx.close();
});

test('the tutor and an empty board are never asked', async () => {
  const token = await pdfRoom();
  const s = await student(token);
  await s.mouse.click(5, 300);   // a click for user activation, no writing
  assert.equal(await closeAsks(s), false);
  const t = await tutor(token);
  await drawLine(t, [0.1, 0.4], [0.4, 0.4]); await wait(300);
  assert.equal(await closeAsks(t), false);
  await s.ctx.close();
});
