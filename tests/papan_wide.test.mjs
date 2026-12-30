// Wide margin (supabase/schema.sql) in PGlite.  cd tests && node --test papan_wide.test.mjs
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { loadDb, asUser, call, ADMIN } from './db.mjs';

let db;
before(async () => { db = await loadDb(); });
const errOf = async (fn) => { try { await fn(); } catch (e) { return e.message; } return null; };
const get = (token) => call(db, 'papan_board_get', { p_token: token });
const setWide = (token, wide) => call(db, 'papan_board_set_wide', { p_token: token, p_wide: wide });
const pdf = () => ({ path: crypto.randomUUID() + '.pdf', name: 'L.pdf', kind: 'pdf', pages: 2, bytes: 1000 });
const stroke = (id, page, xs) => ({ id, page, author: 'c1', name: 'R', kind: 'stroke', data: { tool: 'pen', color: '#1f5fbf', w: 0.004, pts: [xs[0], 0.1, xs[1], 0.2] } });
const text = (id, page, x) => ({ id, page, author: 'c1', name: 'R', kind: 'text', data: { x, y: 0.2, text: 'hi', color: '#1f5fbf', size: 0.025 } });
async function room() {
  await asUser(db, ADMIN);
  const { token } = await call(db, 'papan_board_create', { p_name: 'Sarah' });
  const { material } = await call(db, 'papan_board_start', { p_token: token, p_file: pdf() });
  await call(db, 'papan_board_set_wide', { p_token: token, p_wide: false });   // the tests below start from the normal margin
  await asUser(db, null);
  const g = await get(token);
  return { token, material, page: g.pages[0].id };
}
const put = (r, m) => call(db, 'papan_board_put', { p_token: r.token, p_material: r.material, p_mark: m });

test('a new room starts as a black board with the wide margin', async () => {
  await asUser(db, ADMIN);
  const { token } = await call(db, 'papan_board_create', { p_name: 'New' });
  await call(db, 'papan_board_start', { p_token: token, p_file: null });
  const g = await get(token);
  assert.equal(g.wide, true); assert.equal(g.paper, 'black');
  assert.equal(g.pages[0].paper, 'black', 'its blank page is black too');
});

test('only the tutor switches the margin', async () => {
  const r = await room();
  assert.match(await errOf(() => setWide(r.token, true)), /not_admin/);
  await asUser(db, ADMIN);
  assert.deepEqual(await setWide(r.token, true), { ok: true, wide: true });
  await asUser(db, null);
  assert.equal((await get(r.token)).wide, true);
});

test('ink past the normal margin is refused on a normal board and kept on a wide one', async () => {
  const r = await room();
  assert.match(await errOf(() => put(r, stroke('s1', r.page, [1.2, 1.9]))), /bad:mark/);
  assert.match(await errOf(() => put(r, text('t1', r.page, 1.8))), /bad:mark/);
  assert.deepEqual(await put(r, stroke('s0', r.page, [1.2, 1.54])), { ok: true }, 'the usual 0.05 slack still fits');
  await asUser(db, ADMIN); await setWide(r.token, true); await asUser(db, null);
  assert.deepEqual(await put(r, stroke('s1', r.page, [1.2, 1.9])), { ok: true });
  assert.deepEqual(await put(r, text('t1', r.page, 1.8)), { ok: true });
  assert.match(await errOf(() => put(r, stroke('s2', r.page, [1.2, 2.1]))), /bad:mark/, 'not past the wide margin either');
});

test('back to normal is refused while ink sits in the wide part, then allowed once it is erased', async () => {
  const r = await room();
  await asUser(db, ADMIN); await setWide(r.token, true); await asUser(db, null);
  await put(r, stroke('s1', r.page, [1.2, 1.9])); await put(r, text('t1', r.page, 1.8)); await put(r, stroke('s2', r.page, [0.2, 1.3]));
  await asUser(db, ADMIN);
  assert.deepEqual(await setWide(r.token, false), { ok: false, reason: 'ink', count: 2 });
  assert.equal((await get(r.token)).wide, true);
  await asUser(db, null);
  await call(db, 'papan_board_erase', { p_token: r.token, p_material: r.material, p_ids: ['s1', 't1'], p_deleted: true });
  await asUser(db, ADMIN);
  assert.deepEqual(await setWide(r.token, false), { ok: true, wide: false });
});

test('the margin setting survives starting a new board', async () => {
  const r = await room();
  await asUser(db, ADMIN); await setWide(r.token, true);
  await call(db, 'papan_board_start', { p_token: r.token, p_file: null });
  assert.equal((await get(r.token)).wide, true);
});

test('set_wide is callable by anon and authenticated; the max-x helper is not', async () => {
  const q = async (sig, role) => (await db.query(`select has_function_privilege('${role}', '${sig}', 'execute') as v`)).rows[0].v;
  assert.equal(await q('public.papan_board_set_wide(text, boolean)', 'anon'), true);
  assert.equal(await q('public.papan_board_set_wide(text, boolean)', 'authenticated'), true);
  assert.equal(await q('public.papan_board_mark_max_x(jsonb)', 'anon'), false);
});
