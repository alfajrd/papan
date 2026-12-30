// Tools, live sync, saving, undo/redo.  cd tests && node --test --test-concurrency=1 draw.e2e.mjs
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
async function tutor(token, opts = {}) {
  const page = await env.open(BOARD, 'r=' + token, { admin: true, ...opts });
  await ready(page); return page;
}
async function student(token, { name = 'Rina', viewport, fast = false } = {}) {
  const ctx = await env.otherBrowser();
  const page = await ctx.newPage();
  if (viewport) await page.setViewport(viewport);
  page.on('pageerror', (e) => env.errors.push(String(e))); page.on('dialog', (d) => d.accept().catch(() => {}));
  await page.evaluateOnNewDocument((n, fast) => { localStorage.setItem('papan-name', n); if (fast) window.__papanRetry = [30, 60, 90]; }, name, fast);
  await page.goto(`${env.origin}${BOARD}?mock=1&r=${token}`, { waitUntil: 'networkidle2' });
  await ready(page);
  page.ctx = ctx;
  return page;
}
// page-box helpers: fractions of the i-th .page
async function pt(page, fx, fy, i = 0) {
  return page.evaluate((fx, fy, i) => {
    const r = document.querySelectorAll('.page')[i].getBoundingClientRect();
    return { x: r.left + r.width * fx, y: r.top + r.height * fy };
  }, fx, fy, i);
}
async function drawLine(page, from, to, { steps = 8, i = 0 } = {}) {
  const a = await pt(page, from[0], from[1], i), b = await pt(page, to[0], to[1], i);
  await page.mouse.move(a.x, a.y); await page.mouse.down();
  for (let k = 1; k <= steps; k++) await page.mouse.move(a.x + (b.x - a.x) * k / steps, a.y + (b.y - a.y) * k / steps);
  await page.mouse.up();
}
const count = (page, sel = '.page g.marks-g .mark') => page.$$eval(sel, (l) => l.length);
const savedMarks = async (token) => (await env.rpc('papan_board_get', { p_token: token }, false)).marks;

test('pen stroke appears for the other person and survives reload', async () => {
  const token = await pdfRoom();
  const a = await tutor(token), b = await student(token);
  await drawLine(a, [0.1, 0.1], [0.5, 0.3]);
  await b.waitForFunction(() => document.querySelectorAll('.page g.marks-g path.mark').length === 1);
  assert.equal(await b.$eval('.page g.marks-g path.mark', (e) => e.getAttribute('stroke')), '#8E2B1E', 'tutor ink is Mengkudu');
  await wait(200);
  assert.equal((await savedMarks(token)).length, 1);
  await b.reload({ waitUntil: 'networkidle2' }); await ready(b);
  assert.equal(await count(b), 1);
  assert.equal((await savedMarks(token))[0].name, 'Tutor', 'the writer\'s name is kept (shown by the hover label)');
  await a.close(); await b.ctx.close();
});

test('ink shows while drawing', async () => {
  const token = await pdfRoom();
  const a = await tutor(token), b = await student(token);
  const s = await pt(a, 0.2, 0.2);
  await a.mouse.move(s.x, s.y); await a.mouse.down();
  for (let k = 1; k <= 6; k++) { await a.mouse.move(s.x + k * 12, s.y + k * 6); await wait(40); }
  await b.waitForFunction(() => document.querySelectorAll('.page g.ink-g path').length === 1);
  await a.mouse.up();
  await b.waitForFunction(() => document.querySelectorAll('.page g.ink-g path').length === 0 && document.querySelectorAll('.page g.marks-g .mark').length === 1);
  await a.close(); await b.ctx.close();
});

test('same spot on phone and laptop', async () => {
  const token = await pdfRoom();
  const a = await tutor(token, { viewport: { width: 1280, height: 800 } });
  const b = await student(token, { viewport: { width: 375, height: 700 } });
  // a dot at the centre of the first page's workbook area (canvas)
  const c = await a.evaluate(() => { const r = document.querySelector('.page canvas').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await a.mouse.click(c.x, c.y);
  await b.waitForSelector('.page g.marks-g path.mark');
  const off = await b.evaluate(() => {
    const cv = document.querySelector('.page canvas').getBoundingClientRect();
    const svg = document.querySelector('.page svg.marks'), p = svg.querySelector('g.marks-g path.mark');
    const bb = p.getBBox(), m = svg.getScreenCTM();
    const x = m.a * (bb.x + bb.width / 2) + m.e, y = m.d * (bb.y + bb.height / 2) + m.f;
    return { dx: Math.abs(x - (cv.left + cv.width / 2)) / cv.width, dy: Math.abs(y - (cv.top + cv.height / 2)) / cv.height };
  });
  assert.ok(off.dx < 0.02 && off.dy < 0.02, JSON.stringify(off));
  await a.close(); await b.ctx.close();
});

test('highlighter is translucent', async () => {
  const token = await pdfRoom();
  const b = await student(token);
  await b.click('#t-hl');
  assert.equal(await b.$eval('#t-hl', (e) => e.getAttribute('aria-pressed')), 'true');
  await drawLine(b, [0.1, 0.2], [0.5, 0.2]);
  await b.waitForSelector('.page g.marks-g path.mark');
  assert.equal(await b.$eval('.page g.marks-g path.mark', (e) => e.getAttribute('stroke-opacity')), '0.35');
  await wait(150);
  assert.equal((await savedMarks(token))[0].data.tool, 'hl');
  await b.ctx.close();
});

test('text box commit, edit, and empty-erase', async () => {
  const token = await pdfRoom();
  const a = await tutor(token), b = await student(token);
  a.setDefaultTimeout(5000); b.setDefaultTimeout(5000);
  try {
  await a.keyboard.press('t');
  const p = await pt(a, 0.75, 0.2);           // in the margin
  await a.mouse.click(p.x, p.y);
  await a.waitForSelector('textarea.text-edit');
  await a.keyboard.type('was → were');
  await a.keyboard.press('Enter');
  await b.waitForFunction(() => { const t = document.querySelector('.page g.marks-g text.mark'); return t && t.textContent.includes('was → were'); });
  // edit it
  const t = await a.evaluate(() => { const r = document.querySelector('.page g.marks-g text.mark').getBoundingClientRect(); return { x: r.left + 4, y: r.top + r.height / 2 }; });
  await a.mouse.click(t.x, t.y);
  await a.waitForSelector('textarea.text-edit');
  await a.waitForFunction(() => document.activeElement && document.activeElement.matches('textarea.text-edit'));
  await wait(200);   // a person pauses before typing
  assert.equal(await a.$eval('textarea.text-edit', (e) => e.value), 'was → were');
  await a.$eval('textarea.text-edit', (e) => { e.value = 'were'; e.dispatchEvent(new Event('input')); });
  await a.keyboard.press('Enter');
  await b.waitForFunction(() => { const t = document.querySelector('.page g.marks-g text.mark'); return t && [...t.querySelectorAll('tspan')].map((x) => x.textContent).join('\n') === 'were'; });
  // empty it → erased
  await a.mouse.click(t.x, t.y);
  await a.waitForFunction(() => document.activeElement && document.activeElement.matches('textarea.text-edit'));
  await a.$eval('textarea.text-edit', (e) => { e.value = ''; e.dispatchEvent(new Event('input')); });
  await a.keyboard.press('Enter');
  await b.waitForFunction(() => document.querySelectorAll('.page g.marks-g text.mark').length === 0);
  await wait(150);
  assert.equal((await savedMarks(token)).length, 0);
  } catch (e) { console.log('TRACE-A', await a.evaluate(() => window.__papan.trace.slice(-12).join(' | '))); throw e; }
  await a.close(); await b.ctx.close();
});

test('eraser removes anyone\'s mark; undo/redo of my erase reaches everyone', async () => {
  const token = await pdfRoom();
  const a = await tutor(token), b = await student(token);
  await drawLine(a, [0.1, 0.3], [0.5, 0.3]);
  await b.waitForSelector('.page g.marks-g path.mark');
  await b.keyboard.press('e');
  await drawLine(b, [0.3, 0.2], [0.3, 0.4]);  // crosses the line
  await a.waitForFunction(() => document.querySelectorAll('.page g.marks-g .mark').length === 0);
  await wait(150);
  assert.equal((await savedMarks(token)).length, 0);
  await b.click('#undo');
  await a.waitForFunction(() => document.querySelectorAll('.page g.marks-g .mark').length === 1);
  await wait(150);
  assert.equal((await savedMarks(token)).length, 1);
  await b.keyboard.down('Control'); await b.keyboard.down('Shift'); await b.keyboard.press('z'); await b.keyboard.up('Shift'); await b.keyboard.up('Control');
  await a.waitForFunction(() => document.querySelectorAll('.page g.marks-g .mark').length === 0);
  await a.close(); await b.ctx.close();
});

test('undo my own stroke; buttons follow the history', async () => {
  const token = await pdfRoom();
  const b = await student(token);
  assert.equal(await b.$eval('#undo', (e) => e.disabled), true);
  await drawLine(b, [0.1, 0.5], [0.4, 0.5]);
  assert.equal(await b.$eval('#undo', (e) => e.disabled), false);
  await b.keyboard.down('Control'); await b.keyboard.press('z'); await b.keyboard.up('Control');
  assert.equal(await count(b), 0);
  assert.equal(await b.$eval('#redo', (e) => e.disabled), false);
  await b.click('#redo');
  assert.equal(await count(b), 1);
  await b.ctx.close();
});

test('late joiner sees saved marks; abandoned ink disappears', async () => {
  const token = await pdfRoom();
  const a = await tutor(token);
  await drawLine(a, [0.1, 0.1], [0.4, 0.1]);
  await drawLine(a, [0.1, 0.2], [0.4, 0.2]);
  await wait(200);
  const c = await student(token, { name: 'Late' });
  assert.equal(await count(c), 2);
  // a starts a stroke and leaves mid-way
  const s = await pt(a, 0.2, 0.6);
  await a.mouse.move(s.x, s.y); await a.mouse.down();
  for (let k = 1; k <= 5; k++) { await a.mouse.move(s.x + k * 10, s.y); await wait(40); }
  await c.waitForFunction(() => document.querySelectorAll('.page g.ink-g path').length === 1);
  await a.close();
  await wait(6000);
  assert.equal(await count(c, '.page g.ink-g path'), 0);
  assert.equal(await count(c), 2);
  await c.ctx.close();
});

test('save retries then warns', async () => {
  const token = await pdfRoom();
  const b = await student(token, { fast: true });
  env.failRpc(4);
  await drawLine(b, [0.1, 0.4], [0.4, 0.4]);
  await b.waitForFunction(() => !document.querySelector('#notice').classList.contains('hidden'));
  assert.equal(await b.$eval('#notice', (e) => e.textContent), 'Not saved — check your connection.');
  assert.equal(await count(b), 1, 'the mark stays drawn');
  env.failRpc(0);
  await drawLine(b, [0.1, 0.5], [0.4, 0.5]);
  await b.waitForFunction(() => document.querySelector('#notice').classList.contains('hidden'));
  await wait(200);
  assert.equal((await savedMarks(token)).length, 2, 'the failed stroke is saved once the connection is back');
  await b.ctx.close();
});

test('pointing near someone else\'s writing shows their name; your own shows nothing', async () => {
  const token = await pdfRoom(1);
  const s = await student(token, { name: 'Rina' });
  const t = await tutor(token);
  await drawLine(s, [0.2, 0.3], [0.5, 0.3]);
  await t.waitForFunction(() => document.querySelectorAll('.page g.marks-g .mark').length === 1);
  const label = (page) => page.$eval('#who-label', (e) => (e.classList.contains('hidden') ? '' : e.textContent));
  const near = await pt(t, 0.35, 0.3);
  await t.mouse.move(near.x, near.y + 5);   // a few pixels off the line still counts
  await t.waitForFunction(() => !document.querySelector('#who-label').classList.contains('hidden'));
  assert.equal(await label(t), 'Rina');
  const away = await pt(t, 0.35, 0.6);
  await t.mouse.move(away.x, away.y);
  await t.waitForFunction(() => document.querySelector('#who-label').classList.contains('hidden'));
  // the student's own line: no label for them; the tutor's line: "Tutor"
  const own = await pt(s, 0.35, 0.3);
  await s.mouse.move(own.x, own.y); await wait(150);
  assert.equal(await label(s), '');
  await drawLine(t, [0.2, 0.5], [0.5, 0.5]);
  await s.waitForFunction(() => document.querySelectorAll('.page g.marks-g .mark').length === 2);
  const tl = await pt(s, 0.35, 0.5);
  await s.mouse.move(tl.x, tl.y);
  await s.waitForFunction(() => !document.querySelector('#who-label').classList.contains('hidden'));
  assert.equal(await label(s), 'Tutor');
  assert.equal(await s.$$eval('.page .mark title', (l) => l.length), 0, 'no slow browser tooltip any more');
  await s.ctx.close(); await t.close();
});

test('material swap while drawing', async () => {
  const token = await pdfRoom(2);
  const b = await student(token);
  await env.rpc('papan_board_start', { p_token: token, p_file: null });   // no broadcast: b doesn't know yet
  await drawLine(b, [0.1, 0.1], [0.4, 0.1]);
  await b.waitForFunction(() => document.querySelectorAll('.page').length === 1 && document.querySelector('.page').dataset.kind === 'blank');
  assert.equal(await b.$eval('#notice', (e) => e.classList.contains('hidden')), true);
  assert.equal(await count(b), 0);
  assert.deepEqual(env.errors, []);
  await b.ctx.close();
});

test('a refresh that answers late does not undo a stroke drawn meanwhile', async () => {
  const token = await pdfRoom();
  const b = await student(token);
  env.slowRpc('papan_board_get', 900);
  const refresh = b.evaluate(() => window.__papan.load());     // e.g. coming back from the Zoom window
  await wait(100);
  await drawLine(b, [0.1, 0.7], [0.4, 0.7]);
  await refresh;
  env.slowRpc('papan_board_get', 0);
  assert.equal(await count(b), 1, 'the new stroke is still there');
  await b.ctx.close();
});

test('download produces a pdf with the board', async () => {
  const { mkdtemp, readdir, readFile } = await import('node:fs/promises');
  const os = await import('node:os'); const path = await import('node:path');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'papan-dl-'));
  const token = await pdfRoom(2);
  const b = await student(token);
  await drawLine(b, [0.1, 0.1], [0.4, 0.2]);
  const cdp = await b.createCDPSession();
  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dir });
  await b.click('#download');
  let files = [];
  for (let i = 0; i < 50 && !files.some((f) => f.endsWith('.pdf')); i++) { await wait(200); files = await readdir(dir); }
  const f = files.find((x) => x.endsWith('.pdf'));
  assert.match(f, /^papan-room-\d{4}-\d{2}-\d{2}\.pdf$/);
  const bytes = await readFile(path.join(dir, f));
  assert.equal(bytes.subarray(0, 4).toString(), '%PDF');
  const { PDFDocument } = await import('pdf-lib');
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 2);
  assert.equal(await b.$eval('#download', (e) => e.disabled), false);
  await b.ctx.close();
});
