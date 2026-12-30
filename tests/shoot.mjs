// Screenshots + PDF for the Papan help manual (help/).
//   cd tests && node ../help/shoot.mjs
// Builds sample boards on the local mock backend (tests/harness.mjs), photographs them into
// help/img/, then prints help/index.html to help/papan-help.pdf.
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { startEnv, makePng, ROOT } from './harness.mjs';

const OUT = path.join(ROOT, 'help/img');
await mkdir(OUT, { recursive: true });
const env = await startEnv();
{ const open = env.open; env.open = (p, q, o = {}) => open(p, q, { dark: false, ...o }); }  // the manual is shot in light mode, whatever this computer uses
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const BOARD = '/';
const shot = (page, name, opts = {}) => page.screenshot({ path: path.join(OUT, name + '.png'), ...opts });
const VIEW = { width: 1280, height: 820, deviceScaleFactor: 2 };

// ── a believable workbook page (A4, 1 unit = 595 pt) ─────────────────
const U = 595;
const LINES_A = [
  ['1. Yesterday I', '(go) to the market with my sister.'],
  ['2. She', '(buy) three kilos of rice.'],
  ['3. We', '(not / have) enough money for the mangoes.'],
  ['4. The seller', '(give) us a small discount.'],
  ['5. Then we', '(take) the bus home.'],
];
const B_TOP = 420;
const BLANK_X = [];   // where each blank starts, in pt (measured while drawing the PDF)
async function workbook() {
  const { PDFDocument, StandardFonts, rgb } = createRequire(new URL('./package.json', import.meta.url))('pdf-lib');
  const doc = await PDFDocument.create();
  const reg = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.12, 0.09, 0.07), soft = rgb(0.43, 0.38, 0.32), sawo = rgb(0.35, 0.18, 0.16);
  const page = doc.addPage([595, 842]), H = 842;
  const t = (s, x, y, o = {}) => page.drawText(s, { x, y: H - y, size: o.size || 12, font: o.bold ? bold : reg, color: o.color || ink });
  t('UNIT 3', 56, 64, { size: 10, bold: true, color: soft });
  t('At the market: the past simple', 56, 92, { size: 22, bold: true, color: sawo });
  t('A.  Complete the sentences with the past simple.', 56, 140, { size: 12.5, bold: true });
  LINES_A.forEach(([a, b], i) => {
    const y = 180 + i * 40;
    t(a, 70, y); const w = reg.widthOfTextAtSize(a, 12); BLANK_X[i] = 70 + w + 6;
    page.drawLine({ start: { x: 70 + w + 6, y: H - y - 2 }, end: { x: 70 + w + 96, y: H - y - 2 }, thickness: 0.8, color: soft });
    t(b, 70 + w + 102, y);
  });
  t('B.  Find and correct the mistake in each sentence.', 56, B_TOP, { size: 12.5, bold: true });
  ['1. Last week we goes to the beach.', '2. Did you saw the new teacher?', '3. My father didn\u2019t worked on Sunday.']
    .forEach((s, i) => t(s, 70, B_TOP + 40 + i * 40));
  t('C.  Write three sentences about your last weekend.', 56, B_TOP + 190, { size: 12.5, bold: true });
  for (let i = 0; i < 3; i++) page.drawLine({ start: { x: 70, y: H - (B_TOP + 230 + i * 34) }, end: { x: 520, y: H - (B_TOP + 230 + i * 34) }, thickness: 0.6, color: soft });
  t('Sample workbook', 56, 800, { size: 9, color: soft });
  const p2 = doc.addPage([595, 842]);
  p2.drawText('Reading: A day at Pasar Beringharjo', { x: 56, y: 842 - 92, size: 20, font: bold, color: sawo });
  const para = 'Last Saturday, Dewi and her grandmother walked to the old market early in the morning. They bought batik, fresh '
    + 'herbs and a bag of salak. Dewi asked the seller where the fruit came from, and he told her a long story about his village.';
  let y = 140; para.match(/.{1,80}(\s|$)/g).forEach((l) => { p2.drawText(l.trim(), { x: 56, y: 842 - y, size: 12, font: reg, color: ink }); y += 20; });
  return doc.save();
}

const TEXT = 0.025;
const textMark = (id, page, x, baselinePt, text, color, author, name) => ({ id, page, author, name, kind: 'text',
  data: { x, y: baselinePt / U - 0.95 * TEXT, text, color, size: TEXT } });
const stroke = (id, page, pts, color, author, name, tool = 'pen', w = 0.004) => ({ id, page, author, name, kind: 'stroke',
  data: { tool, color, w, pts: pts.map((v) => Math.round(v * 10000) / 10000) } });
function wave(x0, x1, y, amp = 0.004) { const p = []; for (let i = 0; i <= 24; i++) { const x = x0 + (x1 - x0) * i / 24; p.push(x, y + Math.sin(i / 2) * amp); } return p; }
function circle(cx, cy, rx, ry) { const p = []; for (let i = 0; i <= 40; i++) { const a = i / 40 * Math.PI * 2.1; p.push(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry); } return p; }

async function room(name, client = null) { return (await env.rpc('papan_board_create', { p_name: name })).token; }
async function put(token, m) {
  const g = await env.rpc('papan_board_get', { p_token: token }, false);
  return env.rpc('papan_board_put', { p_token: token, p_material: g.material.id, p_mark: m }, false);
}
async function ready(page) { await page.waitForFunction(() => window.__papan && window.__papan.chan && document.querySelector('.page')); await wait(600); }
async function person(token, name, { viewport = VIEW, mobile = false } = {}) {
  const ctx = await env.otherBrowser(); const page = await ctx.newPage();
  await page.setViewport(mobile ? { width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : viewport);
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  if (name) await page.evaluateOnNewDocument((n) => localStorage.setItem('papan-name', n), name);
  await page.goto(`${env.origin}${BOARD}?mock=1&r=${token}`, { waitUntil: 'networkidle2' });
  page.ctx = ctx; return page;
}
async function tutor(token, viewport = VIEW) { const p = await env.open(BOARD, 'r=' + token, { admin: true, viewport }); await ready(p); return p; }
const box = (page, sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; });
const pad = (r, p = 12) => ({ x: Math.max(0, r.x - p), y: Math.max(0, r.y - p), width: r.width + 2 * p, height: r.height + 2 * p });

// ── 1. the lesson board ──────────────────────────────────────────────
const wb = await env.putFile(await workbook(), { kind: 'pdf', name: 'Unit 3 - At the market.pdf', pages: 2 });
const lesson = await room('Sarah \u2014 IELTS');
await env.rpc('papan_board_start', { p_token: lesson, p_file: wb });
let g = await env.rpc('papan_board_get', { p_token: lesson }, false);
const [P1, P2] = g.pages.map((p) => p.id);
const TUT = '#8E2B1E', SARAH = '#1f5fbf', BUDI = '#1d8a4e';
const blankX = (i) => (BLANK_X[i] + 8) / U;   // just inside each blank
const answers = ['went', 'buyed', 'didn\u2019t have', 'gave', 'took'];
for (let i = 0; i < 5; i++) await put(lesson, textMark('a' + i, P1, blankX(i), 180 + i * 40 - 3, answers[i], SARAH, 'sarah00000000000', 'Sarah'));
await put(lesson, stroke('c1', P1, circle(blankX(1) + 0.05, (180 + 40 - 8) / U, 0.062, 0.022), TUT, 'tutor00000000000', 'Tutor'));
await put(lesson, textMark('t1', P1, 1.04, 222, 'buy \u2192 bought', TUT, 'tutor00000000000', 'Tutor'));
await put(lesson, textMark('t2', P1, 1.04, 254, '(irregular verb)', TUT, 'tutor00000000000', 'Tutor'));
await put(lesson, stroke('h1', P1, [0.118, (B_TOP + 36) / U, 0.36, (B_TOP + 36) / U], BUDI, 'budi000000000000', 'Budi', 'hl', 0.02));
await put(lesson, textMark('b1', P1, 1.04, B_TOP + 44, 'goes \u2192 went', BUDI, 'budi000000000000', 'Budi'));
await put(lesson, stroke('u1', P1, wave(0.19, 0.27, (B_TOP + 44) / U), BUDI, 'budi000000000000', 'Budi'));
await put(lesson, textMark('t3', P1, 1.04, 140, 'Good work, Sarah! \u2714', TUT, 'tutor00000000000', 'Tutor'));

await env.rpc('papan_board_set_title', { p_token: lesson, p_material: g.material.id, p_title: 'Unit 3 Past simple' }, false);
const T = await tutor(lesson);
const sarah = await person(lesson, 'Sarah'); await ready(sarah);
const budi = await person(lesson, 'Budi'); await ready(budi);
await wait(800);
await shot(sarah, 'board');                                                         // whole screen, student view
await shot(sarah, 'toolbar', { clip: await box(sarah, '.bar') });
await shot(sarah, 'margin', { clip: pad(await sarah.evaluate(() => {
  const r = document.querySelector('.page').getBoundingClientRect(); const u = r.width / window.__papan.fullW();   // px per unit
  return { x: r.left + u * 0.05, y: r.top + 60, width: u * 1.75, height: 400 };
}), 0) });

// a text box being typed
await sarah.keyboard.press('t');
const tp = await sarah.evaluate((y) => { const r = document.querySelector('.page').getBoundingClientRect(); const u = r.width / window.__papan.fullW(); return { x: r.left + u * 1.04, y: r.top + u * y }; }, (B_TOP + 84) / U);
await sarah.mouse.click(tp.x, tp.y);
await sarah.waitForFunction(() => document.activeElement && document.activeElement.classList.contains('text-edit'));
await sarah.keyboard.type('saw \u2192 see');
await wait(300);
await shot(sarah, 'textbox', { clip: pad(await box(sarah, 'textarea.text-edit'), 60) });
await sarah.keyboard.press('Escape');
await sarah.keyboard.press('p');

// page tools under p. 1, then a note page
await sarah.evaluate(() => document.querySelector('.page-tools').scrollIntoView({ block: 'center' }));
await wait(300);
await (await sarah.$('.page-tools')).screenshot({ path: path.join(OUT, 'pagetools.png') });
await T.$$eval('.add-note', (l) => l[0].click());
await sarah.waitForFunction(() => document.querySelectorAll('.page').length === 3);
g = await env.rpc('papan_board_get', { p_token: lesson }, false);
const NOTE = g.pages.find((p) => p.kind === 'note').id;
await put(lesson, textMark('n1', NOTE, 0.08, 70, 'Irregular verbs we met today:', TUT, 'tutor00000000000', 'Tutor'));
await put(lesson, textMark('n2', NOTE, 0.12, 112, 'go \u2192 went      buy \u2192 bought      give \u2192 gave', TUT, 'tutor00000000000', 'Tutor'));
await put(lesson, textMark('n3', NOTE, 0.12, 150, 'take \u2192 took     see \u2192 saw', TUT, 'tutor00000000000', 'Tutor'));
await put(lesson, stroke('n4', NOTE, wave(0.08, 0.6, 82 / U, 0.002), TUT, 'tutor00000000000', 'Tutor'));
await sarah.evaluate(() => window.__papan.load());
await wait(900);
await sarah.evaluate(() => document.querySelector('.page[data-kind="note"]').scrollIntoView({ block: 'start' }));
await sarah.evaluate(() => document.querySelector('#board').scrollBy(0, -40));
await wait(500);
await shot(sarah, 'notepage');

// hide p. 2
await sarah.evaluate(() => document.querySelectorAll('.hide-page')[2].click());
await sarah.waitForSelector('.hidden-strip');
await sarah.evaluate(() => document.querySelector('.hidden-strip').scrollIntoView({ block: 'center' }));
await wait(400);
await (await sarah.$('.hidden-strip')).screenshot({ path: path.join(OUT, 'hidden.png') });
await sarah.evaluate(() => document.querySelector('.show-pages').click());
await wait(400);

// the tutor's Board menu
await T.evaluate(() => document.querySelector('#board').scrollTo(0, 0));
await T.click('#material-btn'); await T.waitForSelector('#material-menu:not(.hidden)');
await wait(300);
await shot(T, 'boardmenu', { clip: pad(await box(T, '#material-menu'), 14) });
await T.keyboard.press('Escape');

// phone view
const phone = await person(lesson, 'Rina', { mobile: true }); await ready(phone);
await shot(phone, 'phone');

// the Wide margin: the same workbook with room to write beside it
const wideRoom = await room('Sarah \u2014 wide margin');
await env.rpc('papan_board_start', { p_token: wideRoom, p_file: wb });
await env.rpc('papan_board_set_wide', { p_token: wideRoom, p_wide: true });
g = await env.rpc('papan_board_get', { p_token: wideRoom }, false);
const W1 = g.pages[0].id;
await put(wideRoom, textMark('w1', W1, 1.05, 140, 'Past simple: regular verbs add -ed', TUT, 'tutor00000000000', 'Tutor'));
await put(wideRoom, textMark('w2', W1, 1.05, 172, 'walk \u2192 walked,  play \u2192 played', TUT, 'tutor00000000000', 'Tutor'));
await put(wideRoom, textMark('w3', W1, 1.05, 212, 'Irregular verbs change:', TUT, 'tutor00000000000', 'Tutor'));
await put(wideRoom, textMark('w4', W1, 1.05, 244, 'go \u2192 went,  buy \u2192 bought,  take \u2192 took', TUT, 'tutor00000000000', 'Tutor'));
await put(wideRoom, textMark('w5', W1, 1.05, 300, 'My sentences:', SARAH, 'sarah00000000000', 'Sarah'));
await put(wideRoom, textMark('w6', W1, 1.05, 332, 'I bought a new bag last week.', SARAH, 'sarah00000000000', 'Sarah'));
await put(wideRoom, stroke('w7', W1, wave(1.05, 1.6, 252 / U, 0.003), TUT, 'tutor00000000000', 'Tutor'));
const wideView = await person(wideRoom, 'Sarah', { viewport: { width: 1100, height: 1000, deviceScaleFactor: 2 } }); await ready(wideView); await wait(600);
await (await wideView.$('.page')).screenshot({ path: path.join(OUT, 'wide.png') });

// ── 2. paper styles ──────────────────────────────────────────────────
const paperRoom = await room('Paper styles');
await env.rpc('papan_board_start', { p_token: paperRoom, p_file: null });
await env.rpc('papan_board_set_wide', { p_token: paperRoom, p_wide: false });   // the swatches read better at the normal width
for (const _ of [1, 2, 3, 4, 5, 6, 7]) {
  g = await env.rpc('papan_board_get', { p_token: paperRoom }, false);
  await env.rpc('papan_board_add_page', { p_token: paperRoom, p_material: g.material.id, p_after: null, p_kind: 'blank' }, false);
}
g = await env.rpc('papan_board_get', { p_token: paperRoom }, false);
const PAPERS = ['plain', 'lined', 'grid', 'dots', 'black', 'black-lined', 'black-grid', 'black-dots'];
for (let i = 0; i < 8; i++) {
  await env.rpc('papan_board_set_paper', { p_token: paperRoom, p_page: g.pages[i].id, p_paper: PAPERS[i] });
  await put(paperRoom, textMark('pl' + i, g.pages[i].id, 0.1, 0.12 * U, PAPERS[i].replace('-', ' \u00b7 '), TUT, 'tutor00000000000', 'Tutor'));
}
const pp = await person(paperRoom, 'Rina', { viewport: { width: 1000, height: 900, deviceScaleFactor: 1 } }); await ready(pp);
for (let k = 0; k < 5; k++) { await pp.click('#zoom-out'); await wait(120); }
await wait(600);
for (let i = 0; i < 8; i++) {
  const el = (await pp.$$('.page'))[i];
  await el.evaluate((e) => e.scrollIntoView({ block: 'center' })); await wait(250);
  await el.screenshot({ path: path.join(OUT, 'paper-' + PAPERS[i] + '.png') });
}
// ── 3. the admin room list ───────────────────────────────────────────
const other = await room('Budi \u2014 BIPA 1');
const img = await env.putFile(makePng(800, 500), { kind: 'image', name: 'Screenshot', pages: 1 });
await env.rpc('papan_board_start', { p_token: other, p_file: img });
await room('Thursday class');
const A = await env.open('/admin/', '', { admin: true, viewport: { width: 1280, height: 640, deviceScaleFactor: 2 } });
await A.waitForSelector('tr[data-token]'); await wait(600);
await A.evaluate(() => { const s = document.querySelector('#storage'); s.textContent = 'Left: files 688.0 MB of 1 GB \u00b7 database 471.2 MB of 500 MB (Papan uses 41.3 MB)'; });
await shot(A, 'admin');

// name prompt (a fresh student)
const fresh = await person(lesson, null);
await fresh.waitForSelector('#name-dlg:not(.hidden)'); await wait(300);
await fresh.type('#name-input', 'Rina');
await shot(fresh, 'name', { clip: pad(await box(fresh, '#name-dlg .card'), 30) });

// ── 4. the manual as a PDF ───────────────────────────────────────────
if (!process.argv.includes('--no-pdf')) {
const doc = await env.browser.newPage();
await doc.goto(`${env.origin}/help/`, { waitUntil: 'networkidle0' });
await doc.pdf({ path: path.join(ROOT, 'help/papan-help.pdf'), format: 'A4', printBackground: true,
  margin: { top: '16mm', bottom: '16mm', left: '15mm', right: '15mm' } });
}

console.log('errors:', JSON.stringify(env.errors));
await env.close();
