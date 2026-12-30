// In-process Postgres (PGlite) with the papan migration applied (supabase/schema.sql).
// auth.jwt() is stubbed from the `test.jwt` setting; a minimal storage schema stands in for Supabase Storage.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const MIGS = [fileURLToPath(new URL('../supabase/schema.sql', import.meta.url))];

export async function loadDb() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create function auth.jwt() returns jsonb language sql stable as $$ select nullif(current_setting('test.jwt', true), '')::jsonb $$;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid default gen_random_uuid(), bucket_id text, name text, metadata jsonb, owner uuid);
    alter table storage.objects enable row level security;
    create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
    grant usage on schema public, storage, auth to anon, authenticated;`);
  for (const f of MIGS) await db.exec(readFileSync(f, 'utf8'));
  await db.query('insert into public.papan_admins (email) values ($1)', [ADMIN]);
  return db;
}

export const asUser = (db, email) => db.exec(`set test.jwt = '${email ? JSON.stringify({ email }) : ''}'`);
export const ADMIN = 'admin@example.com';

// call a function by named args (p_* keys); jsonb/array values are passed as JSON/text
export async function call(db, fn, args = {}) {
  const keys = Object.keys(args);
  const ph = keys.map((k, i) => `${k} => $${i + 1}`).join(', ');
  const vals = keys.map((k) => { const a = args[k]; return a !== null && typeof a === 'object' && !Array.isArray(a) ? JSON.stringify(a) : a; });
  const r = await db.query(`select public.${fn}(${ph}) as v`, vals);
  return r.rows[0].v;
}
