// Admin room list (/admin/) + the tutor's Board menu on the board.  cd tests && node --test --test-concurrency=1 admin.e2e.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startEnv, makePdf, makePng, ROOT } from './harness.mjs';

let env, dir;
before(async () => { env = await startEnv(); dir = await mkdtemp(path.join(tmpdir(), 'papan-admin-')); });
after(async () => { await env.close(); });

const ADMIN = '/admin/', BOARD = '/';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function admin(ctx = null) {
  const p = await env.open(ADMIN, '', { admin: true, ctx }); p.setDefaultTimeout(8000);
  await p.waitForSelector('#rooms'); return p;
}
async function room(name = 'Room') {
  const { token } = await env.createRoom(name); return token;
}
async function pdfFile(name, pages = 2) { const f = path.join(dir, name); await writeFile(f, await makePdf(pages)); return f; }
async function pick(page, sel, file) {
  const [chooser] = await Promise.all([page.waitForFileChooser(), page.click(sel)]);
  await chooser.accept([file]);
}
const row = (token) => `tr[data-token="${token}"]`;
const rowText = (page, token) => page.$eval(row(token), (r) => r.textContent);
async function ready(page) { await page.waitForFunction(() => window.__papan && window.__papan.chan && document.querySelector('.page')); await wait(150); }
async function student(token, name = 'Rina') {
  const ctx = await env.otherBrowser(); const page = await ctx.newPage();
  page.on('pageerror', (e) => env.errors.push(String(e))); page.on('dialog', (d) => d.accept().catch(() => {}));
  await page.evaluateOnNewDocument((n) => localStorage.setItem('papan-name', n), name);
  await page.goto(`${env.origin}${BOARD}?mock=1&r=${token}`, { waitUntil: 'networkidle2' });
  page.setDefaultTimeout(8000); page.ctx = ctx; return page;
}
const dmy = (d) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

test('non-admin sees sign-in', async () => {
  const p = await env.open(ADMIN);
  await p.waitForSelector('#login-overlay.show');
  assert.match(await p.$eval('#login-overlay', (e) => e.textContent), /Sign in[\s\S]*Papan admin\./);
  assert.equal(await p.$eval('#wrap', (e) => getComputedStyle(e).display), 'none');
  await p.close();
});

test('signing in with the form opens the room list', async () => {
  const p = await env.open(ADMIN);
  await p.waitForSelector('#login-overlay.show');
  await p.type('#login-email', 'admin@example.com'); await p.type('#login-password', 'x');
  await p.click('#login-submit');
  await p.waitForFunction(() => getComputedStyle(document.querySelector('#wrap')).display !== 'none');
  await p.close();
});

test('create room shows it in the list with no material yet', async () => {
  const p = await admin();
  await p.type('#new-name', 'Sarah — IELTS');
  await p.click('#new-create');
  await p.waitForFunction(() => [...document.querySelectorAll('tr[data-token]')].some((r) => r.textContent.includes('Sarah — IELTS')));
  const t = await p.$$eval('tr[data-token]', (l) => l.find((r) => r.textContent.includes('Sarah — IELTS')).dataset.token);
  assert.match(await rowText(p, t), /—/, 'no material yet');
  assert.equal(await p.$eval('#new-name', (e) => e.value), '', 'form is reset');
  await p.close();
});

test('copy gives the permanent link', async () => {
  const token = await room('Copy me');
  await env.browser.defaultBrowserContext().overridePermissions(env.origin, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
  const p = await admin();
  await p.waitForSelector(row(token) + ' .copy');
  await p.click(row(token) + ' .copy');
  await p.waitForFunction((s) => document.querySelector(s).textContent === 'Copied', {}, row(token) + ' .copy');
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), env.origin + '/?r=' + token);
  assert.equal(await p.$eval(row(token) + ' .open', (a) => a.getAttribute('href')), '../?r=' + token + '&mock=1');
  await p.close();
});

test('load pdf over 25 MB is refused with the shrink hint', async () => {
  const token = await room('Big');
  const big = path.join(dir, 'big.pdf');
  await writeFile(big, Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(26 * 1024 * 1024, 32)]));
  const before = env.files.size;
  const p = await admin();
  await p.waitForSelector(row(token) + ' .load');
  await pick(p, row(token) + ' .load', big);
  await p.waitForFunction(() => /PDF compressor/.test(document.querySelector('#msg').textContent));
  assert.equal(await p.$eval('#msg', (e) => e.textContent), 'This PDF is over 25 MB. Make it smaller with a PDF compressor and try again.');
  assert.equal(env.files.size, before, 'nothing uploaded');
  await p.close();
});

test('a file that is not a PDF or image is refused', async () => {
  const token = await room('Txt');
  const f = path.join(dir, 'notes.txt'); await writeFile(f, 'hello');
  const p = await admin();
  await p.waitForSelector(row(token) + ' .load');
  await pick(p, row(token) + ' .load', f);
  await p.waitForFunction(() => document.querySelector('#msg').textContent === 'Only PDF, PNG, JPG or WebP files can be added.');
  await p.close();
});

test('load pdf → row shows file name and a delete date 7 days ahead', async () => {
  const token = await room('Loaded');
  const p = await admin();
  await p.waitForSelector(row(token) + ' .load');
  await pick(p, row(token) + ' .load', await pdfFile('Unit 3 Reading.pdf', 3));
  await p.waitForFunction((s) => document.querySelector(s).textContent.includes('Unit 3 Reading.pdf'), {}, row(token));
  assert.match(await rowText(p, token), new RegExp('Deletes on ' + dmy(new Date(Date.now() + 7 * 864e5))));
  const g = await env.rpc('papan_board_get', { p_token: token }, false);
  assert.equal(g.pages.length, 3, 'page count read from the PDF');
  assert.equal(g.material.files[0].name, 'Unit 3 Reading.pdf');
  assert.ok(env.files.has('papan-board/' + g.material.files[0].path), 'file uploaded under its uuid');
  await p.close();
});

test('blank board from the admin page', async () => {
  const token = await room('Blank');
  const p = await admin();
  await p.waitForSelector(row(token) + ' .blank');
  await p.click(row(token) + ' .blank');
  await p.waitForFunction((s) => document.querySelector(s).textContent.includes('Blank board'), {}, row(token));
  const g = await env.rpc('papan_board_get', { p_token: token }, false);
  assert.deepEqual(g.pages.map((x) => x.kind), ['blank']);
  await p.close();
});

test('a room made on the admin page opens as a black board with the wide margin', async () => {
  const p = await admin();
  await p.type('#new-name', 'Default look');
  await p.click('#new-create');
  await p.waitForFunction(() => [...document.querySelectorAll('tr[data-token]')].some((r) => r.textContent.includes('Default look')));
  const token = await p.$$eval('tr[data-token]', (l) => l.find((r) => r.textContent.includes('Default look')).dataset.token);
  await p.click(row(token) + ' .blank');
  await p.waitForFunction((s) => document.querySelector(s).textContent.includes('Blank board'), {}, row(token));
  await p.close();
  const s = await student(token); await ready(s);
  assert.equal(await s.$eval('.page', (e) => e.dataset.paper), 'black');
  assert.equal(await s.$eval('#pages', (e) => e.classList.contains('wide')), true);
  assert.ok(Math.abs(await s.$eval('.page', (e) => e.offsetWidth / e.offsetHeight) - 2 / 1.414) < 0.01, 'the page is 2 units across');
  await s.ctx.close();
});

test('a room made with no name is named after today, ddmmyyyy', async () => {
  const p = await admin();
  const today = await p.evaluate(() => { const d = new Date(); return String(d.getDate()).padStart(2, '0') + String(d.getMonth() + 1).padStart(2, '0') + d.getFullYear(); });
  await p.type('#new-name', '   ');
  await p.click('#new-create');
  await p.waitForFunction((t) => [...document.querySelectorAll('tr[data-token]')].some((r) => r.textContent.includes(t)), {}, today);
  const names = (await env.rpc('papan_board_list', {})).map((r) => r.name);
  assert.ok(names.includes(today), 'saved as ' + today + ', got ' + names.join(', '));
  assert.match(today, /^\d{8}$/);
  await p.close();
});

test('Instant board makes a room with one blank page and opens it in a new tab', async () => {
  const p = await admin();
  await p.type('#new-name', 'Quick one');
  const opened = env.browser.waitForTarget((t) => t.url().includes('/?r='), { timeout: 8000 });
  await p.click('#new-instant');
  const tab = await (await opened).page();
  const token = new URL(tab.url()).searchParams.get('r');
  await tab.waitForSelector('.page');
  assert.equal(await tab.$$eval('.page', (l) => l.length), 1);
  const g = await env.rpc('papan_board_get', { p_token: token }, false);
  assert.deepEqual(g.pages.map((x) => x.kind), ['blank']);
  assert.ok((await env.rpc('papan_board_list', {})).some((r) => r.token === token && r.name === 'Quick one'));
  await p.waitForFunction((t) => document.querySelector('tr[data-token="' + t + '"]'), {}, token);
  await tab.close(); await p.close();
});

test('Instant board copies the student link to the clipboard', async () => {
  await env.browser.defaultBrowserContext().overridePermissions(env.origin, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
  const p = await admin();
  await p.evaluate(() => navigator.clipboard.writeText('old'));
  const opened = env.browser.waitForTarget((t) => t.url().includes('/?r='), { timeout: 8000 });
  await p.click('#new-instant');
  const tab = await (await opened).page();
  const token = new URL(tab.url()).searchParams.get('r');
  await p.waitForFunction(() => /link copied/i.test(document.querySelector('#msg').textContent));
  await p.bringToFront();
  assert.equal(await p.evaluate(() => navigator.clipboard.readText()), env.origin + '/?r=' + token);
  await tab.close(); await p.close();
});

test('replacing a pdf sweeps the old file on next open', async () => {
  const token = await room('Swap');
  const old = await env.putFile(await makePdf(1), { kind: 'pdf', pages: 1 });
  await env.rpc('papan_board_start', { p_token: token, p_file: old });
  const p = await admin();
  await p.waitForSelector(row(token) + ' .load');
  await pick(p, row(token) + ' .load', await pdfFile('New.pdf', 1));
  await p.waitForFunction((s) => document.querySelector(s).textContent.includes('New.pdf'), {}, row(token));
  await p.close();
  const q = await admin();
  await q.waitForFunction(() => window.__papanSwept === true);
  assert.equal(env.files.has('papan-board/' + old.path), false, 'old file removed from storage');
  const s = await env.rpc('papan_board_storage');
  assert.deepEqual(s.trash, [], 'trash emptied');
  await q.close();
});

test('storage meter shows all files of the 1 GB, papan files, and the database of 500 MB', async () => {
  const p = await admin();
  await p.waitForFunction(() => /^Left: files [\d.]+ MB of 1 GB · database [\d.]+ MB of 500 MB \(Papan uses [\d.]+ MB\)$/.test(document.querySelector('#storage').textContent));
  assert.equal(await p.$eval('#storage', (e) => e.classList.contains('full')), false);
  await p.close();
});

test('online now while a student is on the board', async () => {
  const token = await room('Live');
  await env.rpc('papan_board_start', { p_token: token, p_file: null });
  const s = await student(token); await ready(s);
  const p = await admin();
  await p.waitForSelector(row(token));
  assert.match(await rowText(p, token), /online now/);
  const other = await room('Idle');
  await p.evaluate(() => window.__papanAdminRefresh());
  await p.waitForSelector(row(other));
  assert.doesNotMatch(await rowText(p, other), /online now/);
  await s.ctx.close(); await p.close();
});

test('delete removes the room; its link shows not valid', async () => {
  const token = await room('Gone');
  const f = await env.putFile(await makePdf(1), { kind: 'pdf', pages: 1 });
  await env.rpc('papan_board_start', { p_token: token, p_file: f });
  const p = await admin();
  let asked = '';
  p.removeAllListeners('dialog'); p.on('dialog', (d) => { asked = d.message(); d.accept(); });
  await p.waitForSelector(row(token) + ' .del');
  await p.click(row(token) + ' .del');
  await p.waitForFunction((s) => !document.querySelector(s), {}, row(token));
  assert.equal(asked, "Delete this room and its link? Students' link will stop working.");
  const s = await student(token);
  await s.waitForFunction(() => /This board link is not valid\./.test(document.querySelector('#empty').textContent));
  await s.ctx.close(); await p.close();
});

// ── the tutor's Board menu ───────────────────────────────────────────
async function tutorBoard(token) {
  const p = await env.open(BOARD, 'r=' + token, { admin: true }); p.setDefaultTimeout(8000);
  await p.waitForFunction(() => window.__papan && window.__papan.chan); await wait(150); return p;
}
const openMenu = (p) => p.click('#material-btn').then(() => p.waitForSelector('#material-menu:not(.hidden)'));

test('students do not see the Board button', async () => {
  const token = await room('Hidden btn');
  await env.rpc('papan_board_start', { p_token: token, p_file: null });
  const s = await student(token); await ready(s);
  assert.equal(await s.$eval('#material-btn', (b) => getComputedStyle(b).display), 'none');
  await s.ctx.close();
});

test('tutor can switch to blank board from the board itself; student sees it live', async () => {
  const token = await room('Switch');
  const f = await env.putFile(await makePdf(2), { kind: 'pdf', pages: 2 });
  await env.rpc('papan_board_start', { p_token: token, p_file: f });
  const t = await tutorBoard(token); await ready(t);
  const s = await student(token); await ready(s);
  await openMenu(t);
  await t.click('#m-blank');
  await s.waitForFunction(() => { const l = document.querySelectorAll('.page'); return l.length === 1 && l[0].dataset.kind === 'blank'; });
  await t.waitForFunction(() => { const l = document.querySelectorAll('.page'); return l.length === 1 && l[0].dataset.kind === 'blank'; });
  await s.ctx.close(); await t.close();
});

test('tutor adds an image after the current page; student sees it live', async () => {
  const token = await room('Add');
  const f = await env.putFile(await makePdf(2), { kind: 'pdf', pages: 2 });
  await env.rpc('papan_board_start', { p_token: token, p_file: f });
  const t = await tutorBoard(token); await ready(t);
  const s = await student(token); await ready(s);
  const img = path.join(dir, 'shot.png'); await writeFile(img, makePng(800, 500));
  await openMenu(t);
  await pick(t, '#m-add', img);
  const want = ['pdf', 'image', 'pdf'];
  await s.waitForFunction((w) => JSON.stringify([...document.querySelectorAll('.page')].map((p) => p.dataset.kind)) === JSON.stringify(w), {}, want);
  await t.waitForFunction((w) => JSON.stringify([...document.querySelectorAll('.page')].map((p) => p.dataset.kind)) === JSON.stringify(w), {}, want);
  const g = await env.rpc('papan_board_get', { p_token: token }, false);
  const added = g.material.files[1];
  assert.equal(added.kind, 'image');
  assert.match(added.path, /\.(webp|png|jpg)$/);
  assert.ok(added.bytes <= 5242880);
  await s.ctx.close(); await t.close();
});

test('pasting a screenshot on an empty board starts it from the image', async () => {
  const token = await room('Paste');
  const t = await tutorBoard(token);
  await t.waitForSelector('#empty:not(.hidden)');
  const png = makePng(600, 400).toString('base64');
  await t.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer(); dt.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
  }, png);
  await t.waitForFunction(() => { const l = document.querySelectorAll('.page'); return l.length === 1 && l[0].dataset.kind === 'image'; });
  await t.close();
});

test('students cannot paste material', async () => {
  const token = await room('No paste');
  await env.rpc('papan_board_start', { p_token: token, p_file: null });
  const s = await student(token); await ready(s);
  const png = makePng(60, 40).toString('base64');
  await s.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer(); dt.items.add(new File([bytes], 'image.png', { type: 'image/png' }));
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true }));
  }, png);
  await wait(600);
  const g = await env.rpc('papan_board_get', { p_token: token }, false);
  assert.equal(g.material.files.length, 0);
  await s.ctx.close();
});

test('room paper and this-page paper from the Board menu reach the student', async () => {
  const token = await room('Paper');
  const f = await env.putFile(await makePdf(1), { kind: 'pdf', pages: 1 });
  await env.rpc('papan_board_start', { p_token: token, p_file: f });
  const t = await tutorBoard(token); await ready(t);
  const s = await student(token); await ready(s);
  await openMenu(t);
  await t.select('#m-lines', 'grid');
  await s.waitForFunction(() => document.querySelector('.page').dataset.paper === 'grid');
  assert.equal(await s.$eval('.page pattern', (e) => e.getAttribute('width')), '0.025', 'grid squares about 5 mm on A4');
  await t.select('#m-page-paper', 'lined');
  await s.waitForFunction(() => document.querySelector('.page').dataset.paper === 'lined');
  const g = await env.rpc('papan_board_get', { p_token: token }, false);
  assert.equal(g.paper, 'grid'); assert.equal(g.pages[0].paper, 'lined');
  await s.ctx.close(); await t.close();
});

test('black paper from the Board menu: student sees a black page and lighter ink', async () => {
  const token = await room('Chalk');
  await env.rpc('papan_board_start', { p_token: token, p_file: null });
  const g0 = await env.rpc('papan_board_get', { p_token: token }, false);
  const page = g0.pages[0].id;
  await env.rpc('papan_board_put', { p_token: token, p_material: g0.material.id, p_mark: { id: 'chalk1', page, author: 'tutorclient00000', name: 'Tutor', kind: 'stroke',
    data: { tool: 'pen', color: '#8E2B1E', w: 0.004, pts: [0.2, 0.2, 0.5, 0.3] } } }, false);
  const t = await tutorBoard(token); await ready(t);
  const s = await student(token); await ready(s);
  await openMenu(t);
  await t.select('#m-page-paper', 'black');
  await s.waitForFunction(() => document.querySelector('.page').dataset.paper === 'black');
  assert.equal(await s.$eval('.page rect.paper-black', (r) => r.getAttribute('fill')), '#1c1c1a');
  assert.equal(await s.$eval('[data-mark="chalk1"]', (m) => m.getAttribute('stroke')), '#d2aaa5');
  const g = await env.rpc('papan_board_get', { p_token: token }, false);
  assert.equal(g.marks[0].data.color, '#8E2B1E', 'the stored colour is unchanged');
  await openMenu(t);
  await t.select('#m-page-paper', 'black-grid');
  await s.waitForFunction(() => document.querySelector('.page').dataset.paper === 'black-grid');
  assert.ok(await s.$('.page rect.paper-black'), 'still black');
  assert.deepEqual(await s.$$eval('.page pattern line', (l) => l.map((x) => x.getAttribute('stroke'))), ['#FFFFFF', '#FFFFFF'], 'white grid');
  await s.ctx.close(); await t.close();
});

test('Black board switches every page to black, keeps the lines; White switches back', async () => {
  const token = await room('Blackboard');
  await env.rpc('papan_board_start', { p_token: token, p_file: null });
  let g = await env.rpc('papan_board_get', { p_token: token }, false);
  await env.rpc('papan_board_add_page', { p_token: token, p_material: g.material.id, p_after: null, p_kind: 'blank' }, false);
  g = await env.rpc('papan_board_get', { p_token: token }, false);
  await env.rpc('papan_board_set_paper', { p_token: token, p_page: g.pages[0].id, p_paper: 'grid' });   // one page has its own paper
  const t = await tutorBoard(token); await ready(t);
  const s = await student(token); await ready(s);
  const papers = (p) => p.$$eval('.page', (l) => l.map((x) => x.dataset.paper));
  await openMenu(t);
  await t.click('#m-black');
  await s.waitForFunction(() => [...document.querySelectorAll('.page')].every((p) => p.dataset.paper === 'black'));
  await openMenu(t);
  assert.equal(await t.$eval('#m-black', (b) => b.getAttribute('aria-pressed')), 'true');
  await t.select('#m-lines', 'grid');
  await s.waitForFunction(() => [...document.querySelectorAll('.page')].every((p) => p.dataset.paper === 'black-grid'));
  await openMenu(t);
  await t.click('#m-white');
  await s.waitForFunction(() => [...document.querySelectorAll('.page')].every((p) => p.dataset.paper === 'grid'));
  assert.deepEqual(await papers(s), ['grid', 'grid']);
  await s.ctx.close(); await t.close();
});

test('Wide margin: tutor widens the margin, student writes in it, Normal is refused until that ink is gone', async () => {
  const token = await room('Wide room');
  await env.rpc('papan_board_start', { p_token: token, p_file: null });
  const t = await tutorBoard(token); await ready(t);
  const s = await student(token); await ready(s);
  const ratio = (p) => p.$eval('.page', (e) => e.offsetWidth / e.offsetHeight);
  assert.ok(Math.abs(await ratio(s) - 1.5 / 1.414) < 0.01, 'normal page is 1.5 units across');
  await openMenu(t);
  assert.equal(await t.$eval('#m-normal', (b) => b.getAttribute('aria-pressed')), 'true');
  await t.click('#m-wide');
  await s.waitForFunction(() => document.querySelector('#pages').classList.contains('wide'));
  await s.waitForFunction(() => Math.abs(document.querySelector('.page').offsetWidth / document.querySelector('.page').offsetHeight - 2 / 1.414) < 0.01);
  // the student writes far out in the wide margin (x ≈ 1.8 units)
  const at = (p, fx, fy) => p.evaluate((fx, fy) => { const r = document.querySelector('.page').getBoundingClientRect(); return { x: r.left + r.width * fx, y: r.top + r.height * fy }; }, fx, fy);
  const a = await at(s, 0.8, 0.2), b = await at(s, 0.9, 0.25);
  await s.mouse.move(a.x, a.y); await s.mouse.down();
  for (let k = 1; k <= 6; k++) await s.mouse.move(a.x + (b.x - a.x) * k / 6, a.y + (b.y - a.y) * k / 6);
  await s.mouse.up();
  let marks;
  for (let k = 0; k < 40; k++) { marks = (await env.rpc('papan_board_get', { p_token: token }, false)).marks; if (marks.length) break; await wait(100); }
  assert.equal(marks.length, 1, 'the stroke in the wide part is saved');
  assert.ok(Math.max(...marks[0].data.pts.filter((_, i) => i % 2 === 0)) > 1.75);
  await t.waitForFunction(() => document.querySelectorAll('.page g.marks-g .mark').length === 1);
  // back to Normal is refused while that ink is there
  await openMenu(t);
  assert.equal(await t.$eval('#m-wide', (b) => b.getAttribute('aria-pressed')), 'true');
  await t.click('#m-normal');
  await t.waitForFunction(() => /erase/i.test(document.querySelector('#notice').textContent) && !document.querySelector('#notice').classList.contains('hidden'));
  assert.equal(await s.$eval('#pages', (e) => e.classList.contains('wide')), true);
  // once it is erased, Normal works
  const g = await env.rpc('papan_board_get', { p_token: token }, false);
  await env.rpc('papan_board_erase', { p_token: token, p_material: g.material.id, p_ids: [marks[0].id], p_deleted: true }, false);
  await openMenu(t);
  await t.click('#m-normal');
  await s.waitForFunction(() => !document.querySelector('#pages').classList.contains('wide'));
  await t.close(); await s.ctx.close();
});

test('Wide margin: the download is twice as wide as the page', async () => {
  const token = await room('Wide download');
  await env.rpc('papan_board_start', { p_token: token, p_file: null });
  await env.rpc('papan_board_set_wide', { p_token: token, p_wide: true });
  const s = await student(token); await ready(s);
  const dl = await mkdtemp(path.join(tmpdir(), 'papan-wide-'));
  const cdp = await s.target().createCDPSession();
  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
  await s.click('#download');
  let file;
  for (let k = 0; k < 80 && !file; k++) { const { readdir } = await import('node:fs/promises'); file = (await readdir(dl)).find((f) => f.endsWith('.pdf')); if (!file) await wait(100); }
  assert.ok(file, 'a PDF was downloaded');
  const { PDFDocument } = await import('pdf-lib');
  const pg = (await PDFDocument.load(await readFile(path.join(dl, file)))).getPages()[0];
  assert.ok(Math.abs(pg.getWidth() - 1190.56) < 0.1, String(pg.getWidth()));
  await s.ctx.close();
});

test('the board title is shared live, kept on reload, and names the download', async () => {
  const token = await room('Title room');
  await env.rpc('papan_board_start', { p_token: token, p_file: null });
  const t = await tutorBoard(token); await ready(t);
  const s = await student(token); await ready(s);
  assert.equal(await s.$eval('#board-title', (e) => e.placeholder), 'Name this board');
  await t.click('#board-title'); await t.keyboard.type('Unit 3 Past simple'); await t.keyboard.press('Enter');
  await s.waitForFunction(() => document.querySelector('#board-title').value === 'Unit 3 Past simple');
  await s.reload({ waitUntil: 'networkidle2' }); await ready(s);
  assert.equal(await s.$eval('#board-title', (e) => e.value), 'Unit 3 Past simple');
  const { readdir } = await import('node:fs/promises');
  const dl = await mkdtemp(path.join(tmpdir(), 'papan-dl-'));
  const cdp = await s.createCDPSession();
  await cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
  await s.click('#download');
  let files = [];
  for (let i = 0; i < 50 && !files.some((f) => f.endsWith('.pdf')); i++) { await wait(200); files = await readdir(dl); }
  assert.deepEqual(files.filter((f) => f.endsWith('.pdf')), ['Unit 3 Past simple.pdf']);
  await s.ctx.close(); await t.close();
});

test('tutor sees + Add PDF or image at the end of the board; students do not', async () => {
  const token = await room('End add');
  await env.rpc('papan_board_start', { p_token: token, p_file: null });
  const t = await tutorBoard(token); await ready(t);
  const s = await student(token); await ready(s);
  assert.equal(await s.$eval('#add-file', (b) => getComputedStyle(b).display), 'none');
  const img = path.join(dir, 'end.png'); await writeFile(img, makePng(500, 300));
  await pick(t, '#add-file', img);
  await s.waitForFunction(() => JSON.stringify([...document.querySelectorAll('.page')].map((p) => p.dataset.kind)) === '["blank","image"]');
  await s.ctx.close(); await t.close();
});

test('clear from the Board menu asks first and empties the board', async () => {
  const token = await room('Clear');
  await env.rpc('papan_board_start', { p_token: token, p_file: null });
  const t = await tutorBoard(token); await ready(t);
  let asked = '';
  t.removeAllListeners('dialog'); t.on('dialog', (d) => { asked = d.message(); d.accept(); });
  await openMenu(t);
  await t.click('#m-clear');
  await t.waitForSelector('#empty:not(.hidden)');
  assert.match(asked, /Clear this board\?/);
  await t.close();
});

test('no page errors', () => { assert.deepEqual(env.errors, []); });
