// Who is an admin: emails in public.papan_admins (supabase/schema.sql).  cd tests && node --test admins.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadDb, asUser, call, ADMIN } from './db.mjs';

test('only emails in papan_admins are admins, in any letter case', async () => {
  const db = await loadDb();
  await db.exec('set role authenticated');
  await asUser(db, ADMIN); assert.equal(await call(db, 'papan_is_admin'), true);
  await asUser(db, ADMIN.toUpperCase()); assert.equal(await call(db, 'papan_is_admin'), true);
  await asUser(db, 'student@example.com'); assert.equal(await call(db, 'papan_is_admin'), false);
  await asUser(db, 'student@example.com');
  await assert.rejects(call(db, 'papan_board_create', { p_name: 'x' }), /not_admin/);
  await assert.rejects(db.query('select * from public.papan_admins'), /permission denied/, 'the list itself is private');
});

test('signed-out visitors cannot ask', async () => {
  const db = await loadDb();
  await db.exec('set role anon'); await asUser(db, null);
  await assert.rejects(call(db, 'papan_is_admin'), /permission denied/);
});
