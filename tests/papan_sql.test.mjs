// SQL checks for supabase/schema.sql in PGlite.  cd tests && node --test papan_sql.test.mjs
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { loadDb, asUser, call, ADMIN } from './db.mjs';

let db; let P1, P2;   // the latest pdfRoom's first two page ids
before(async () => { db = await loadDb(); });

const errOf = async (fn) => { try { await fn(); } catch (e) { return e.message; } return null; };
const uuid = () => crypto.randomUUID();
const stroke = (id, page, extra = {}) => ({ id, page: page || P1, author: 'c1', name: 'Rina', kind: 'stroke',
  data: { tool: 'pen', color: '#1f5fbf', w: 0.004, pts: [0.1, 0.1, 0.2, 0.2] }, ...extra });
async function room(name = 'Sarah') {
  await asUser(db, ADMIN);
  const { token } = await call(db, 'papan_board_create', { p_name: name });
  // these tests start from a white board with the normal margin (new rooms default to black + wide: papan_wide.test.mjs)
  await call(db, 'papan_board_set_paper', { p_token: token, p_page: null, p_paper: 'plain' });
  await call(db, 'papan_board_set_wide', { p_token: token, p_wide: false });
  return token;
}
const pdf = (pages = 3, extra = {}) => ({ path: uuid() + '.pdf', name: 'Lesson 4.pdf', kind: 'pdf', pages, bytes: 1000, ...extra });
const img = (extra = {}) => ({ path: uuid() + '.webp', name: 'screenshot.webp', kind: 'image', pages: 1, bytes: 300000, ...extra });
async function pdfRoom(pages = 3) {
  const token = await room();
  const file = pdf(pages);
  const { material } = await call(db, 'papan_board_start', { p_token: token, p_file: file });
  await asUser(db, null);
  const g = await get(token);
  P1 = g.pages[0].id; P2 = g.pages[1] && g.pages[1].id;
  return { token, material, path: file.path, p: g.pages.map((x) => x.id) };
}
const get = (token) => call(db, 'papan_board_get', { p_token: token });
const blank = async (token) => { await asUser(db, ADMIN); const r = await call(db, 'papan_board_start', { p_token: token, p_file: null }); await asUser(db, null); return r.material; };

test('anon cannot touch tables', async () => {
  await db.exec('set role anon');
  const e = await errOf(() => db.query('select * from public.papan_board'));
  await db.exec('reset role');
  assert.match(e, /permission denied/);
});

test('non-admin cannot create', async () => {
  await asUser(db, 'x@y.z');
  assert.match(await errOf(() => call(db, 'papan_board_create', { p_name: 'A' })), /not_admin/);
  await asUser(db, null);
  assert.match(await errOf(() => call(db, 'papan_board_create', { p_name: 'A' })), /not_admin/);
});

test('create validates the name', async () => {
  await asUser(db, ADMIN);
  assert.match(await errOf(() => call(db, 'papan_board_create', { p_name: '   ' })), /bad:name/);
  assert.match(await errOf(() => call(db, 'papan_board_create', { p_name: 'x'.repeat(81) })), /too_long:name/);
});

test('create → get', async () => {
  const token = await room('Sarah');
  assert.match(token, /^[0-9a-f]{32}$/);
  await asUser(db, null);
  const g = await get(token);
  assert.equal(g.name, 'Sarah'); assert.equal(g.material, null); assert.equal(g.swept, false);
  assert.deepEqual(g.pages, []); assert.deepEqual(g.marks, []);
  assert.equal(await get('nope'), null);
});

test('start from a pdf makes 3 pdf pages and a 7-day expiry', async () => {
  const { token } = await pdfRoom(3);
  const g = await get(token);
  const f = g.material.files[0];
  assert.equal(g.material.files.length, 1); assert.match(f.id, /^f[0-9a-f]{8}$/);
  assert.equal(f.kind, 'pdf'); assert.equal(f.name, 'Lesson 4.pdf'); assert.equal(f.pages, 3);
  assert.deepEqual(g.pages.map((x) => [x.kind, x.src, x.n]), [['pdf', f.id, 1], ['pdf', f.id, 2], ['pdf', f.id, 3]]);
  for (const x of g.pages) assert.match(x.id, /^p[0-9a-f]{8}$/);
  const days = (Date.parse(g.expires_at) - Date.parse(g.last_edit_at)) / 86400000;
  assert.equal(days, 7);
});

test('files are validated', async () => {
  const token = await room();
  const bads = [pdf(3, { path: '../x.pdf' }), pdf(301), pdf(0), pdf(3, { bytes: 26214401 }), pdf(3, { path: uuid() + '.webp' }),
    img({ pages: 2 }), img({ bytes: 5242881 }), img({ path: uuid() + '.gif' }), img({ path: uuid() + '.pdf' }), { kind: 'doc', path: 'x', pages: 1, bytes: 1 }];
  for (const bad of bads)
    assert.match(await errOf(() => call(db, 'papan_board_start', { p_token: token, p_file: bad })), /bad:file/, JSON.stringify(bad));
  for (const ok of [img(), img({ path: uuid() + '.png' }), img({ path: uuid() + '.jpg' })])
    assert.ok((await call(db, 'papan_board_start', { p_token: token, p_file: ok })).material);
  await asUser(db, null);
  assert.match(await errOf(() => call(db, 'papan_board_start', { p_token: token, p_file: null })), /not_admin/);
});

test('start from a pasted image gives one image page', async () => {
  const token = await room();
  await call(db, 'papan_board_start', { p_token: token, p_file: img() });
  const g = await get(token);
  assert.equal(g.pages.length, 1); assert.equal(g.pages[0].kind, 'image'); assert.equal(g.pages[0].src, g.material.files[0].id);
});

test('add pdf and image after the current page and its notes', async () => {
  const { token, material, p } = await pdfRoom(2);
  const { pages: withNote } = await call(db, 'papan_board_add_page', { p_token: token, p_material: material, p_after: p[0], p_kind: 'note' });
  await asUser(db, ADMIN);
  const r1 = await call(db, 'papan_board_add_file', { p_token: token, p_material: material, p_after: p[0], p_file: img() });
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.pages.map((x) => x.kind), ['pdf', 'note', 'image', 'pdf']);
  assert.equal(r1.pages[1].id, withNote[1].id);
  const r2 = await call(db, 'papan_board_add_file', { p_token: token, p_material: material, p_after: null, p_file: pdf(2, { name: 'Extra.pdf' }) });
  assert.deepEqual(r2.pages.map((x) => x.kind), ['pdf', 'note', 'image', 'pdf', 'pdf', 'pdf']);
  const g = await get(token);
  assert.deepEqual(g.material.files.map((f) => f.name), ['Lesson 4.pdf', 'screenshot.webp', 'Extra.pdf']);
  assert.equal(g.pages[4].src, g.material.files[2].id); assert.equal(g.pages[5].n, 2);
  assert.match(await errOf(() => call(db, 'papan_board_add_file', { p_token: token, p_material: material, p_after: 'zz', p_file: img() })), /bad:page/);
  assert.deepEqual(await call(db, 'papan_board_add_file', { p_token: token, p_material: uuid(), p_after: null, p_file: img() }), { ok: false, reason: 'gone' });
  assert.match(await errOf(() => call(db, 'papan_board_add_file', { p_token: token, p_material: material, p_after: null, p_file: pdf(295) })), /too_many:pages/);
  await asUser(db, null);
  assert.match(await errOf(() => call(db, 'papan_board_add_file', { p_token: token, p_material: material, p_after: null, p_file: img() })), /not_admin/);
});

test('put + get round-trip and last_edit_at advances', async () => {
  const { token, material } = await pdfRoom();
  const before = (await get(token)).last_edit_at;
  await new Promise((r) => setTimeout(r, 15));
  const m = stroke('s1');
  assert.deepEqual(await call(db, 'papan_board_put', { p_token: token, p_material: material, p_mark: m }), { ok: true });
  const g = await get(token);
  assert.equal(g.marks.length, 1);
  assert.deepEqual(g.marks[0], { ...m, deleted: false });
  assert.ok(Date.parse(g.last_edit_at) > Date.parse(before));
  // upsert replaces
  await call(db, 'papan_board_put', { p_token: token, p_material: material, p_mark: { ...m, data: { ...m.data, color: '#1d8a4e' } } });
  assert.equal((await get(token)).marks[0].data.color, '#1d8a4e');
});

test('put rejects bad marks', async () => {
  const { token, material } = await pdfRoom();
  const text = (t) => ({ id: 't1', page: P1, author: 'c1', name: 'R', kind: 'text', data: { x: 0.2, y: 0.2, text: t, color: '#1f5fbf', size: 0.025 } });
  const bads = [
    stroke('b1', P1, { data: { tool: 'pen', color: '#1f5fbf', w: 0.004, pts: [0.1, 0.1, 0.2] } }),
    stroke('b2', P1, { data: { tool: 'pen', color: '#1f5fbf', w: 0.004, pts: Array(4002).fill(0.1) } }),
    stroke('b3', P1, { data: { tool: 'pen', color: '#1f5fbf', w: 0.004, pts: [0.1, 0.1, 2, 0.2] } }),
    stroke('b4', 'p9'),
    text('x'.repeat(501)),
    stroke('b6', P1, { data: { tool: 'pen', color: '#1f5fbf', w: 0.004, pts: [0.1, 0.1, 0.2, 0.2], evil: 1 } }),
    stroke('b7', P1, { kind: 'img' }),
    stroke('b8', P1, { data: { tool: 'pen', color: 'red', w: 0.004, pts: [0.1, 0.1, 0.2, 0.2] } }),
    stroke('', P1),
  ];
  for (const b of bads)
    assert.match(await errOf(() => call(db, 'papan_board_put', { p_token: token, p_material: material, p_mark: b })), /bad:mark/, JSON.stringify(b).slice(0, 80));
  assert.deepEqual(await call(db, 'papan_board_put', { p_token: token, p_material: material, p_mark: text('fine') }), { ok: true });
});

test('5000 mark cap', async () => {
  const { token, material } = await pdfRoom();
  const b = (await db.query('select id from papan_board where token = $1', [token])).rows[0].id;
  await db.query(`insert into papan_board_marks (board_id, material_id, id, page, author, name, kind, data)
    select $1, $2, 'm' || g, 'x', 'c', 'n', 'stroke', '{}'::jsonb from generate_series(1, 5000) g`, [b, material]);
  assert.match(await errOf(() => call(db, 'papan_board_put', { p_token: token, p_material: material, p_mark: stroke('extra') })), /too_many:marks/);
  // updating an existing one is still fine
  assert.deepEqual(await call(db, 'papan_board_put', { p_token: token, p_material: material, p_mark: stroke('m7') }), { ok: true });
});

test('stale material is gone', async () => {
  const { token, material } = await pdfRoom();
  await asUser(db, ADMIN);
  await call(db, 'papan_board_start', { p_token: token, p_file: null });
  await asUser(db, null);
  assert.deepEqual(await call(db, 'papan_board_put', { p_token: token, p_material: material, p_mark: stroke('s1') }), { ok: false, reason: 'gone' });
  assert.deepEqual(await call(db, 'papan_board_erase', { p_token: token, p_material: material, p_ids: ['s1'], p_deleted: true }), { ok: false, reason: 'gone' });
  assert.deepEqual(await call(db, 'papan_board_put', { p_token: 'nope', p_material: material, p_mark: stroke('s1') }), { ok: false, reason: 'gone' });
});

test('erase is idempotent and restorable', async () => {
  const { token, material } = await pdfRoom();
  await call(db, 'papan_board_put', { p_token: token, p_material: material, p_mark: stroke('s1') });
  for (let i = 0; i < 2; i++)
    assert.deepEqual(await call(db, 'papan_board_erase', { p_token: token, p_material: material, p_ids: ['s1', 'ghost'], p_deleted: true }), { ok: true });
  assert.equal((await get(token)).marks.length, 0);
  await call(db, 'papan_board_erase', { p_token: token, p_material: material, p_ids: ['s1'], p_deleted: false });
  await call(db, 'papan_board_erase', { p_token: token, p_material: material, p_ids: ['s1'], p_deleted: false });
  assert.equal((await get(token)).marks.length, 1);
  const n = (await db.query(`select count(*)::int c from papan_board_marks where material_id = $1`, [material])).rows[0].c;
  assert.equal(n, 1);
});

test('note pages insert after their page and its notes', async () => {
  const { token, material } = await pdfRoom(2);
  const a = await call(db, 'papan_board_add_page', { p_token: token, p_material: material, p_after: P1, p_kind: 'note' });
  const b = await call(db, 'papan_board_add_page', { p_token: token, p_material: material, p_after: P1, p_kind: 'note' });
  assert.equal(a.ok, true);
  const ids = b.pages.map((p) => p.id);
  assert.equal(ids.length, 4); assert.equal(ids[0], P1); assert.equal(ids[3], P2);
  assert.match(ids[1], /^n[0-9a-f]{8}$/); assert.match(ids[2], /^n[0-9a-f]{8}$/);
  assert.equal(ids[1], a.pages[1].id, 'first note stays first');
  assert.deepEqual(b.pages[1].kind, 'note');
  // adding after a note page goes after that note (and any notes following it)
  const c = await call(db, 'papan_board_add_page', { p_token: token, p_material: material, p_after: ids[1], p_kind: 'note' });
  assert.equal(c.pages.length, 5); assert.equal(c.pages[4].id, P2);
  assert.match(await errOf(() => call(db, 'papan_board_add_page', { p_token: token, p_material: material, p_after: 'zz', p_kind: 'note' })), /bad:page/);
  assert.deepEqual((await get(token)).pages, c.pages);
});

test('blank pages can be added to any board', async () => {
  const { token, material } = await pdfRoom(1);
  assert.equal((await call(db, 'papan_board_add_page', { p_token: token, p_material: material, p_after: null, p_kind: 'blank' })).pages[1].kind, 'blank');
  assert.match(await errOf(() => call(db, 'papan_board_add_page', { p_token: token, p_material: material, p_after: null, p_kind: 'image' })), /bad:page/);
  await asUser(db, ADMIN);
  const { material: m2 } = await call(db, 'papan_board_start', { p_token: token, p_file: null });
  await asUser(db, null);
  const g = await get(token);
  assert.equal(g.pages.length, 1); assert.equal(g.pages[0].kind, 'blank'); assert.match(g.pages[0].id, /^b[0-9a-f]{8}$/);
  const r = await call(db, 'papan_board_add_page', { p_token: token, p_material: m2, p_after: null, p_kind: 'blank' });
  assert.equal(r.pages.length, 2); assert.equal(r.pages[1].kind, 'blank');
});

test('page cap 300', async () => {
  const { token, material } = await pdfRoom(300);
  assert.match(await errOf(() => call(db, 'papan_board_add_page', { p_token: token, p_material: material, p_after: P1, p_kind: 'note' })), /too_many:pages/);
});

test('remove_page rules', async () => {
  const { token, material } = await pdfRoom(1);
  const { pages } = await call(db, 'papan_board_add_page', { p_token: token, p_material: material, p_after: P1, p_kind: 'note' });
  const note = pages[1].id;
  await call(db, 'papan_board_put', { p_token: token, p_material: material, p_mark: stroke('s1', note) });
  assert.deepEqual(await call(db, 'papan_board_remove_page', { p_token: token, p_material: material, p_page: note }), { ok: false, reason: 'not_empty' });
  await call(db, 'papan_board_erase', { p_token: token, p_material: material, p_ids: ['s1'], p_deleted: true });
  const r = await call(db, 'papan_board_remove_page', { p_token: token, p_material: material, p_page: note });
  assert.equal(r.ok, true); assert.deepEqual(r.pages.map((p) => p.id), [P1]);
  assert.deepEqual(await call(db, 'papan_board_remove_page', { p_token: token, p_material: material, p_page: P1 }), { ok: false, reason: 'not_removable' });
  // blank pages: removable only while more than one is left
  await asUser(db, ADMIN);
  const { material: m2 } = await call(db, 'papan_board_start', { p_token: token, p_file: null });
  await asUser(db, null);
  const only = (await get(token)).pages[0].id;
  assert.deepEqual(await call(db, 'papan_board_remove_page', { p_token: token, p_material: m2, p_page: only }), { ok: false, reason: 'not_removable' });
  await call(db, 'papan_board_add_page', { p_token: token, p_material: m2, p_after: null, p_kind: 'blank' });
  assert.equal((await call(db, 'papan_board_remove_page', { p_token: token, p_material: m2, p_page: only })).ok, true);
});

test('sweep clears after 7 idle days', async () => {
  const old = await pdfRoom(); const fresh = await pdfRoom();
  await call(db, 'papan_board_put', { p_token: old.token, p_material: old.material, p_mark: stroke('s1', old.p[0]) });
  await db.query(`update papan_board set last_edit_at = now() - interval '8 days' where token = $1`, [old.token]);
  await db.query(`update papan_board set last_edit_at = now() - interval '6 days' where token = $1`, [fresh.token]);
  const n = await call(db, 'papan_board_sweep');
  assert.ok(n >= 1);
  const g = await get(old.token);
  assert.equal(g.material, null); assert.equal(g.swept, true); assert.deepEqual(g.pages, []); assert.deepEqual(g.marks, []);
  assert.equal((await db.query(`select count(*)::int c from papan_board_marks where material_id = $1`, [old.material])).rows[0].c, 0);
  assert.notEqual((await get(fresh.token)).material, null);
  await asUser(db, ADMIN);
  const s = await call(db, 'papan_board_storage');
  assert.ok(s.trash.includes(old.path));
  assert.ok(!s.trash.includes(fresh.path));
  // loading new material resets swept
  await call(db, 'papan_board_start', { p_token: old.token, p_file: null });
  assert.equal((await get(old.token)).swept, false);
});

test('replacing and clearing queue the old pdf; trash_done removes paths', async () => {
  const { token, path } = await pdfRoom();
  await asUser(db, ADMIN);
  await call(db, 'papan_board_clear', { p_token: token });
  let s = await call(db, 'papan_board_storage');
  assert.ok(s.trash.includes(path));
  assert.equal((await get(token)).material, null); assert.equal((await get(token)).swept, false);
  await call(db, 'papan_board_trash_done', { p_paths: [path] });
  s = await call(db, 'papan_board_storage');
  assert.ok(!s.trash.includes(path));
});

test('storage also reports every bucket and the database size', async () => {
  await db.query(`insert into storage.objects (bucket_id, name, metadata) values ('papan-board', 'm.pdf', '{"size": 2000}'), ('audio', 'n.mp3', '{"size": 3000}')`);
  await asUser(db, ADMIN);
  const s = await call(db, 'papan_board_storage');
  const all = (await db.query(`select coalesce(sum((metadata->>'size')::bigint),0)::bigint n from storage.objects`)).rows[0].n;
  assert.equal(Number(s.files_bytes), Number(all), 'files_bytes = all buckets');
  assert.ok(Number(s.files_bytes) >= Number(s.bytes) + 3000, 'more than the papan bucket');
  assert.ok(Number(s.db_bytes) > 1048576, 'database size is reported');
});

test('storage counts bucket bytes; list and delete', async () => {
  await db.query(`insert into storage.objects (bucket_id, name, metadata) values ('papan-board', 'a.pdf', '{"size": 1500}'), ('other', 'b', '{"size": 99}')`);
  await asUser(db, ADMIN);
  assert.ok((await call(db, 'papan_board_storage')).bytes >= 1500);
  const { token, path } = await pdfRoom();
  await asUser(db, ADMIN);
  const list = await call(db, 'papan_board_list');
  const row = list.find((r) => r.token === token);
  assert.equal(row.has_material, true); assert.deepEqual(row.files, [{ name: 'Lesson 4.pdf', kind: 'pdf' }]); assert.ok(row.expires_at);
  await call(db, 'papan_board_delete', { p_token: token });
  assert.equal(await get(token), null);
  assert.ok((await call(db, 'papan_board_storage')).trash.includes(path));
  await asUser(db, 'x@y.z');
  assert.match(await errOf(() => call(db, 'papan_board_list')), /not_admin/);
  assert.match(await errOf(() => call(db, 'papan_board_storage')), /not_admin/);
});

test('seen does not extend expiry', async () => {
  const { token } = await pdfRoom();
  const a = (await get(token)).last_edit_at;
  await new Promise((r) => setTimeout(r, 15));
  await call(db, 'papan_board_seen', { p_token: token });
  assert.equal((await get(token)).last_edit_at, a);
  await asUser(db, ADMIN);
  assert.ok((await call(db, 'papan_board_list')).find((r) => r.token === token).last_seen_at);
});

test('helpers are not client-callable; rpcs are', async () => {
  const q = async (sig) => (await db.query(`select has_function_privilege('anon', $1, 'execute') as v`, [sig])).rows[0].v;
  assert.equal(await q('public.papan_board_sweep()'), false);
  assert.equal(await q('public.papan_board_check_mark(jsonb, jsonb)'), false);
  assert.equal(await q('public.papan_board_get(text)'), true);
  assert.equal(await q('public.papan_board_put(text, uuid, jsonb)'), true);
});

test('bucket is set up for 25 MB pdfs and images', async () => {
  const b = (await db.query(`select * from storage.buckets where id = 'papan-board'`)).rows[0];
  assert.equal(b.public, true); assert.equal(Number(b.file_size_limit), 26214400); assert.deepEqual(b.allowed_mime_types, ['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
});

test('paper style: room default for new pages, per-page override, admin only', async () => {
  const { token, material, p } = await pdfRoom(1);
  assert.equal((await get(token)).paper, 'plain');
  assert.match(await errOf(() => call(db, 'papan_board_set_paper', { p_token: token, p_page: null, p_paper: 'lined' })), /not_admin/);
  await asUser(db, ADMIN);
  await call(db, 'papan_board_set_paper', { p_token: token, p_page: null, p_paper: 'lined' });
  await asUser(db, null);
  assert.equal((await get(token)).paper, 'lined');
  const { pages } = await call(db, 'papan_board_add_page', { p_token: token, p_material: material, p_after: p[0], p_kind: 'note' });
  assert.equal(pages[1].paper, 'lined', 'a new note page takes the room default');
  await asUser(db, ADMIN);
  await call(db, 'papan_board_set_paper', { p_token: token, p_page: pages[1].id, p_paper: 'grid' });
  assert.match(await errOf(() => call(db, 'papan_board_set_paper', { p_token: token, p_page: null, p_paper: 'stripes' })), /bad:paper/);
  assert.match(await errOf(() => call(db, 'papan_board_set_paper', { p_token: token, p_page: 'zz', p_paper: 'grid' })), /bad:page/);
  await asUser(db, null);
  const g = await get(token);
  assert.equal(g.pages[1].paper, 'grid'); assert.equal(g.paper, 'lined');
  // a fresh blank board keeps the room default
  await asUser(db, ADMIN);
  await call(db, 'papan_board_set_paper', { p_token: token, p_page: null, p_paper: 'dots' });
  await call(db, 'papan_board_start', { p_token: token, p_file: null });
  await asUser(db, null);
  assert.equal((await get(token)).pages[0].paper, 'dots');
});

test('black paper is accepted for the room and for one page', async () => {
  const { token, p } = await pdfRoom(1);
  await asUser(db, ADMIN);
  await call(db, 'papan_board_set_paper', { p_token: token, p_page: null, p_paper: 'black' });
  await call(db, 'papan_board_set_paper', { p_token: token, p_page: p[0], p_paper: 'black-grid' });
  for (const v of ['black-lined', 'black-dots']) await call(db, 'papan_board_set_paper', { p_token: token, p_page: p[0], p_paper: v });
  assert.match(await errOf(() => call(db, 'papan_board_set_paper', { p_token: token, p_page: null, p_paper: 'black-stripes' })), /bad:paper/);
  await call(db, 'papan_board_set_paper', { p_token: token, p_page: p[0], p_paper: 'black-grid' });
  await asUser(db, null);
  const g = await get(token);
  assert.equal(g.paper, 'black'); assert.equal(g.pages[0].paper, 'black-grid');
});

test('anyone can hide and show pages; marks survive', async () => {
  const { token, material, p } = await pdfRoom(3);
  await call(db, 'papan_board_put', { p_token: token, p_material: material, p_mark: stroke('s1', p[2]) });
  const r = await call(db, 'papan_board_hide_pages', { p_token: token, p_material: material, p_ids: [p[1], p[2]], p_hidden: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.pages.map((x) => !!x.hidden), [false, true, true]);
  assert.deepEqual((await get(token)).pages.map((x) => !!x.hidden), [false, true, true]);
  const back = await call(db, 'papan_board_hide_pages', { p_token: token, p_material: material, p_ids: [p[2]], p_hidden: false });
  assert.deepEqual(back.pages.map((x) => !!x.hidden), [false, true, false]);
  assert.equal((await get(token)).marks.length, 1, 'notes on a hidden page are kept');
  assert.match(await errOf(() => call(db, 'papan_board_hide_pages', { p_token: token, p_material: material, p_ids: ['zz'], p_hidden: true })), /bad:page/);
  assert.deepEqual(await call(db, 'papan_board_hide_pages', { p_token: token, p_material: uuid(), p_ids: [p[0]], p_hidden: true }), { ok: false, reason: 'gone' });
});

test('a mark is capped in bytes, not only in points', async () => {
  const { token, material, p } = await pdfRoom(1);
  const pts = (digits) => Array.from({ length: 4000 }, (_, i) => Number((i % 2 ? '1.' : '0.') + '1'.repeat(digits)));
  const ok = stroke('ok', p[0], { data: { tool: 'pen', color: '#1f5fbf', w: 0.004, pts: Array.from({ length: 4000 }, (_, i) => (i % 2 ? -0.0123 : 1.2345)) } });
  assert.equal((await call(db, 'papan_board_put', { p_token: token, p_material: material, p_mark: ok })).ok, true, 'a full-length stroke at 4 decimals fits');
  const long = { id: 'big', page: p[0], author: 'c1', name: 'R', kind: 'stroke', data: { tool: 'pen', color: '#1f5fbf', w: 0.004, pts: [] } };
  const txt = JSON.stringify(long).replace('"pts":[]', '"pts":[' + Array.from({ length: 4000 }, () => '0.' + '1'.repeat(60)).join(',') + ']');
  assert.match(await errOf(() => db.query(`select public.papan_board_put($1, $2, $3::jsonb)`, [token, material, txt])), /bad:mark/);
});

test('a board has a byte budget for its marks', async () => {
  const { token, material, p } = await pdfRoom(1);
  const b = (await db.query(`select id from public.papan_board where token = $1`, [token])).rows[0].id;
  await db.query(`insert into public.papan_board_marks (board_id, material_id, id, page, author, name, kind, data)
                  values ($1, $2, 'fat', $3, 'x', 'x', 'text', jsonb_build_object('pad', repeat('x', 10500000)))`, [b, material, p[0]]);
  assert.match(await errOf(() => call(db, 'papan_board_put', { p_token: token, p_material: material, p_mark: stroke('s9', p[0]) })), /too_many:marks/);
});

test('whole-board paper replaces every page\'s own paper', async () => {
  const token = await room(); await blank(token);
  let g = await get(token);
  await asUser(db, ADMIN);
  await call(db, 'papan_board_set_paper', { p_token: token, p_page: g.pages[0].id, p_paper: 'grid' });
  await call(db, 'papan_board_set_paper', { p_token: token, p_page: null, p_paper: 'black-grid' });
  await asUser(db, null);
  g = await get(token);
  assert.equal(g.paper, 'black-grid');
  assert.equal(g.pages[0].paper, undefined, 'the page follows the board again');
});

test('anyone can title the board; a new board clears the title', async () => {
  const { token, material } = await pdfRoom(1);
  assert.equal((await get(token)).title, null);
  assert.equal((await call(db, 'papan_board_set_title', { p_token: token, p_material: material, p_title: '  Unit 3 — Past simple  ' })).ok, true);
  assert.equal((await get(token)).title, 'Unit 3 — Past simple');
  assert.match(await errOf(() => call(db, 'papan_board_set_title', { p_token: token, p_material: material, p_title: 'x'.repeat(81) })), /too_long:title/);
  assert.equal((await call(db, 'papan_board_set_title', { p_token: token, p_material: uuid(), p_title: 'x' })).reason, 'gone');
  await call(db, 'papan_board_set_title', { p_token: token, p_material: material, p_title: '' });
  assert.equal((await get(token)).title, null, 'empty clears');
  await call(db, 'papan_board_set_title', { p_token: token, p_material: material, p_title: 'Old' });
  await blank(token);
  assert.equal((await get(token)).title, null, 'a new board starts untitled');
});
