-- Papan database (Supabase / Postgres). Run once in the Supabase SQL editor, then add yourself as an admin:
--   insert into public.papan_admins (email) values ('you@example.com');
-- Admins are signed-in Supabase Auth users whose email is in papan_admins; students need no account.
-- Optional: supabase/cron.sql clears boards 7 days after their last edit (needs the pg_cron extension).

create table if not exists public.papan_admins (email text primary key);
alter table public.papan_admins enable row level security;   -- no policies: only the SQL editor / service role can read or change it

create or replace function public.papan_admin_check() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.papan_admins where lower(email) = lower(auth.jwt() ->> 'email'))
$$;
revoke all on function public.papan_admin_check() from public, anon, authenticated;

-- for the admin page: is the signed-in user an admin? (only decides what the page shows)
create or replace function public.papan_is_admin() returns boolean
language sql stable security definer set search_path = public as $$ select public.papan_admin_check() $$;
revoke all on function public.papan_is_admin() from public, anon;
grant execute on function public.papan_is_admin() to authenticated;

-- ── 2026-12-28-papan.sql ────────────────────────────────────────
-- Papan (/ + /admin/): live PDF / blank whiteboard rooms for tutoring.
--
-- A room (papan_board) has a permanent token link. Its current material (material_id) is one board: an ordered page list of
--   file pages  {id: p<8 hex>, kind: 'pdf'|'image', src: <file id>, n: <page in file>}  — files live in the public
--               'papan-board' bucket under random <uuid>.<ext> names, listed in papan_board.files
--   blank pages {id: b<8 hex>, kind: 'blank'}   note pages {id: n<8 hex>, kind: 'note'} (inserted after any page)
-- Only the admin starts a board (from a PDF, an image or blank) or adds PDFs/images to it; anyone with the link adds
-- blank/note pages and marks. Marks (strokes / text boxes) belong to one material.
-- Every add/change/erase bumps last_edit_at; papan_board_sweep() (pg_cron, supabase/cron.sql)
-- removes material + marks 7 days after the last edit. SQL cannot delete Storage files, so old PDF paths are
-- queued in papan_board_trash and the admin page removes them through the Storage API (papan_board_storage()
-- → storage.remove → papan_board_trash_done()).
-- Anonymous access only through the token-scoped functions below; the tables themselves are closed.

begin;

create table if not exists public.papan_board (
  id            uuid primary key default gen_random_uuid(),
  token         text not null unique default replace(gen_random_uuid()::text, '-', ''),
  name          text not null,
  material_id   uuid,
  files         jsonb not null default '[]'::jsonb,   -- [{id, path, name, kind, pages, bytes}]
  pages         jsonb not null default '[]'::jsonb,
  paper         text not null default 'plain' check (paper in ('plain', 'lined', 'grid', 'dots', 'black', 'black-lined', 'black-grid', 'black-dots')),  -- default for new blank/note pages + margins
  last_edit_at  timestamptz,
  last_seen_at  timestamptz,
  swept_at      timestamptz,
  created_at    timestamptz not null default now()
);

create table if not exists public.papan_board_marks (
  board_id    uuid not null references public.papan_board (id) on delete cascade,
  material_id uuid not null,
  id          text not null,
  page        text not null,
  author      text not null,
  name        text not null default '',
  kind        text not null check (kind in ('stroke', 'text')),
  data        jsonb not null,
  deleted     boolean not null default false,
  updated_at  timestamptz not null default now(),
  primary key (material_id, id)
);
create index if not exists papan_board_marks_board_idx on public.papan_board_marks (board_id);

create table if not exists public.papan_board_trash (
  path      text primary key,
  queued_at timestamptz not null default now()
);

alter table public.papan_board enable row level security;
alter table public.papan_board_marks enable row level security;
alter table public.papan_board_trash enable row level security;
revoke all on public.papan_board, public.papan_board_marks, public.papan_board_trash from anon, authenticated;

-- ── storage bucket ──────────────────────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('papan-board', 'papan-board', true, 26214400, array['application/pdf', 'image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit,
                               allowed_mime_types = excluded.allowed_mime_types;

-- papan_admin_check() is revoked from clients; storage policies run as the caller, so they need a callable wrapper.
create or replace function public.papan_board_is_admin() returns boolean
language sql stable security definer set search_path = public as $$ select public.papan_admin_check() $$;

drop policy if exists papan_board_pdf_insert on storage.objects;
create policy papan_board_pdf_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'papan-board' and public.papan_board_is_admin());
drop policy if exists papan_board_pdf_select on storage.objects;
create policy papan_board_pdf_select on storage.objects for select to authenticated
  using (bucket_id = 'papan-board' and public.papan_board_is_admin());
drop policy if exists papan_board_pdf_delete on storage.objects;
create policy papan_board_pdf_delete on storage.objects for delete to authenticated
  using (bucket_id = 'papan-board' and public.papan_board_is_admin());

-- ── helpers ─────────────────────────────────────────────────────────
create or replace function public.papan_board_rand(p_prefix text) returns text
language sql volatile as $$ select p_prefix || substr(md5(random()::text || clock_timestamp()::text), 1, 8) $$;

-- raises 'bad:mark'
create or replace function public.papan_board_check_mark(p jsonb, p_pages jsonb) returns void
language plpgsql immutable as $$
declare d jsonb; k text; n int; ok boolean;
begin
  if p is null or jsonb_typeof(p) <> 'object' or length(p::text) > 48000   -- bytes, not just points: a full stroke at 4 decimals is ~36 kB
     or exists (select 1 from jsonb_object_keys(p) x where x not in ('id', 'page', 'author', 'name', 'kind', 'data', 'deleted'))
     or length(coalesce(p ->> 'id', '')) not between 1 and 40
     or length(coalesce(p ->> 'author', '')) not between 1 and 40
     or length(coalesce(p ->> 'name', '')) > 60
     or jsonb_typeof(p -> 'data') is distinct from 'object'
     or not exists (select 1 from jsonb_array_elements(p_pages) e where e ->> 'id' = p ->> 'page') then
    raise exception 'bad:mark';
  end if;
  d := p -> 'data'; k := p ->> 'kind';
  if coalesce(d ->> 'color', '') !~ '^#[0-9a-fA-F]{6}$' then raise exception 'bad:mark'; end if;
  if k = 'stroke' then
    if exists (select 1 from jsonb_object_keys(d) x where x not in ('tool', 'color', 'w', 'pts'))
       or coalesce(d ->> 'tool', '') not in ('pen', 'hl')
       or jsonb_typeof(d -> 'w') is distinct from 'number' or (d ->> 'w')::numeric not between 0.001 and 0.05
       or jsonb_typeof(d -> 'pts') is distinct from 'array' then
      raise exception 'bad:mark';
    end if;
    n := jsonb_array_length(d -> 'pts');
    if n < 4 or n > 4000 or n % 2 <> 0 then raise exception 'bad:mark'; end if;
    select bool_and(jsonb_typeof(v) = 'number' and case when o % 2 = 1
                      then (v #>> '{}')::numeric between -0.05 and 1.55
                      else (v #>> '{}')::numeric between -0.05 and 3.05 end)
      into ok from jsonb_array_elements(d -> 'pts') with ordinality t(v, o);
    if not ok then raise exception 'bad:mark'; end if;
  elsif k = 'text' then
    if exists (select 1 from jsonb_object_keys(d) x where x not in ('x', 'y', 'text', 'color', 'size'))
       or jsonb_typeof(d -> 'x') is distinct from 'number' or (d ->> 'x')::numeric not between -0.05 and 1.55
       or jsonb_typeof(d -> 'y') is distinct from 'number' or (d ->> 'y')::numeric not between -0.05 and 3.05
       or jsonb_typeof(d -> 'size') is distinct from 'number' or (d ->> 'size')::numeric not between 0.01 and 0.08
       or jsonb_typeof(d -> 'text') is distinct from 'string' or length(d ->> 'text') not between 1 and 500 then
      raise exception 'bad:mark';
    end if;
  else
    raise exception 'bad:mark';
  end if;
end $$;

-- validate an uploaded file description; returns it normalised with a fresh id. raises 'bad:file'
create or replace function public.papan_board_check_file(p jsonb) returns jsonb
language plpgsql volatile as $$
declare v_kind text := p ->> 'kind'; v_path text := coalesce(p ->> 'path', ''); v_pages int; v_bytes bigint;
begin
  if jsonb_typeof(p) is distinct from 'object' or jsonb_typeof(p -> 'pages') is distinct from 'number'
     or jsonb_typeof(p -> 'bytes') is distinct from 'number' then raise exception 'bad:file'; end if;
  v_pages := (p ->> 'pages')::int; v_bytes := (p ->> 'bytes')::bigint;
  if not ((v_kind = 'pdf' and v_path ~ '^[0-9a-f-]{36}\.pdf$' and v_pages between 1 and 300 and v_bytes between 1 and 26214400)
       or (v_kind = 'image' and v_path ~ '^[0-9a-f-]{36}\.(png|jpg|webp)$' and v_pages = 1 and v_bytes between 1 and 5242880))
     or length(coalesce(p ->> 'name', '')) > 200 then
    raise exception 'bad:file';
  end if;
  return jsonb_build_object('id', public.papan_board_rand('f'), 'path', v_path, 'name', nullif(btrim(coalesce(p ->> 'name', '')), ''),
                            'kind', v_kind, 'pages', v_pages, 'bytes', v_bytes);
end $$;

-- the pages a file contributes
create or replace function public.papan_board_file_pages(f jsonb) returns jsonb[]
language sql volatile as $$
  select array_agg(jsonb_build_object('id', public.papan_board_rand('p'), 'kind', f ->> 'kind', 'src', f ->> 'id', 'n', g) order by g)
    from generate_series(1, (f ->> 'pages')::int) g
$$;

-- start a new board (p_start: a checked file, or null = one blank page), or clear (p_clear). Queues every old file, drops old marks.
create or replace function public.papan_board_replace(p_board uuid, p_clear boolean, p_start jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_mat uuid := case when p_clear then null else gen_random_uuid() end;
begin
  insert into public.papan_board_trash (path)
    select f ->> 'path' from public.papan_board b, jsonb_array_elements(b.files) f where b.id = p_board
  on conflict do nothing;
  delete from public.papan_board_marks where board_id = p_board;
  update public.papan_board
     set material_id = v_mat,
         files = case when p_start is null then '[]'::jsonb else jsonb_build_array(p_start) end,
         pages = case when p_clear then '[]'::jsonb
                      when p_start is null then jsonb_build_array(jsonb_build_object('id', public.papan_board_rand('b'), 'kind', 'blank', 'paper', paper))
                      else to_jsonb(public.papan_board_file_pages(p_start)) end,
         last_edit_at = case when p_clear then null else now() end, swept_at = null
   where id = p_board;
  return v_mat;
end $$;

create or replace function public.papan_board_admin_row(p_token text) returns public.papan_board
language plpgsql security definer set search_path = public as $$
declare b public.papan_board;
begin
  if not public.papan_admin_check() then raise exception 'not_admin'; end if;
  select * into b from public.papan_board where token = p_token for update;
  if not found then raise exception 'gone'; end if;
  return b;
end $$;

-- ── anonymous (token-scoped) ────────────────────────────────────────
create or replace function public.papan_board_get(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
           'name', b.name,
           'material', case when b.material_id is null then null else jsonb_build_object('id', b.material_id, 'files', b.files) end,
           'swept', b.swept_at is not null,
           'paper', b.paper,
           'pages', b.pages,
           'marks', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'page', m.page, 'author', m.author, 'name', m.name,
                                                 'kind', m.kind, 'data', m.data, 'deleted', false) order by m.updated_at, m.id)
                                from public.papan_board_marks m where m.material_id = b.material_id and not m.deleted), '[]'::jsonb),
           'last_edit_at', b.last_edit_at,
           'expires_at', case when b.material_id is null then null else b.last_edit_at + interval '7 days' end,
           'server_now', now())
    from public.papan_board b where b.token = p_token
$$;

create or replace function public.papan_board_put(p_token text, p_material uuid, p_mark jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.papan_board;
begin
  select * into b from public.papan_board where token = p_token and material_id = p_material for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
  perform public.papan_board_check_mark(p_mark, b.pages);
  if not exists (select 1 from public.papan_board_marks where material_id = p_material and id = p_mark ->> 'id')
     and (select count(*) from public.papan_board_marks where material_id = p_material) >= 5000 then
    raise exception 'too_many:marks';
  end if;
  -- ~10 MB of marks per board keeps one link from filling the shared free-tier database
  if (select coalesce(sum(length(data::text)), 0) from public.papan_board_marks
       where material_id = p_material and id <> p_mark ->> 'id') + length((p_mark -> 'data')::text) > 10000000 then
    raise exception 'too_many:marks';
  end if;
  insert into public.papan_board_marks (board_id, material_id, id, page, author, name, kind, data)
  values (b.id, p_material, p_mark ->> 'id', p_mark ->> 'page', p_mark ->> 'author', coalesce(p_mark ->> 'name', ''),
          p_mark ->> 'kind', p_mark -> 'data')
  on conflict (material_id, id) do update
     set page = excluded.page, author = excluded.author, name = excluded.name, kind = excluded.kind,
         data = excluded.data, deleted = false, updated_at = now();
  update public.papan_board set last_edit_at = now() where id = b.id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.papan_board_erase(p_token text, p_material uuid, p_ids text[], p_deleted boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.papan_board;
begin
  select * into b from public.papan_board where token = p_token and material_id = p_material for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
  if coalesce(array_length(p_ids, 1), 0) > 5000 then raise exception 'bad:mark'; end if;
  update public.papan_board_marks set deleted = coalesce(p_deleted, true), updated_at = now()
   where material_id = p_material and id = any (p_ids);
  update public.papan_board set last_edit_at = now() where id = b.id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.papan_board_add_page(p_token text, p_material uuid, p_after text, p_kind text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.papan_board; arr jsonb[]; i int; n int; v_new jsonb;
begin
  select * into b from public.papan_board where token = p_token and material_id = p_material for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
  select coalesce(array_agg(e order by o), '{}') into arr from jsonb_array_elements(b.pages) with ordinality t(e, o);
  n := coalesce(array_length(arr, 1), 0);
  if n >= 300 then raise exception 'too_many:pages'; end if;
  if p_kind = 'note' then
    select o into i from unnest(arr) with ordinality t(e, o) where e ->> 'id' = p_after;
    if i is null then raise exception 'bad:page'; end if;
    while i < n and arr[i + 1] ->> 'kind' = 'note' loop i := i + 1; end loop;
    v_new := jsonb_build_object('id', public.papan_board_rand('n'), 'kind', 'note', 'paper', b.paper);
    arr := arr[1:i] || v_new || arr[i + 1:n];
  elsif p_kind = 'blank' then
    arr := arr || jsonb_build_object('id', public.papan_board_rand('b'), 'kind', 'blank', 'paper', b.paper);
  else
    raise exception 'bad:page';
  end if;
  update public.papan_board set pages = to_jsonb(arr), last_edit_at = now() where id = b.id;
  return jsonb_build_object('ok', true, 'pages', to_jsonb(arr));
end $$;

create or replace function public.papan_board_remove_page(p_token text, p_material uuid, p_page text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.papan_board; v_kind text; v_pages jsonb;
begin
  select * into b from public.papan_board where token = p_token and material_id = p_material for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
  select e ->> 'kind' into v_kind from jsonb_array_elements(b.pages) e where e ->> 'id' = p_page;
  if v_kind is null then raise exception 'bad:page'; end if;
  if v_kind in ('pdf', 'image') or jsonb_array_length(b.pages) <= 1 then
    return jsonb_build_object('ok', false, 'reason', 'not_removable');
  end if;
  if exists (select 1 from public.papan_board_marks where material_id = p_material and page = p_page and not deleted) then
    return jsonb_build_object('ok', false, 'reason', 'not_empty');
  end if;
  select coalesce(jsonb_agg(e order by o), '[]'::jsonb) into v_pages
    from jsonb_array_elements(b.pages) with ordinality t(e, o) where e ->> 'id' <> p_page;
  update public.papan_board set pages = v_pages, last_edit_at = now() where id = b.id;
  return jsonb_build_object('ok', true, 'pages', v_pages);
end $$;

-- anyone in the room can fold pages away (and back); their marks stay
create or replace function public.papan_board_hide_pages(p_token text, p_material uuid, p_ids text[], p_hidden boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.papan_board; v_pages jsonb;
begin
  select * into b from public.papan_board where token = p_token and material_id = p_material for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
  if coalesce(array_length(p_ids, 1), 0) = 0 or coalesce(array_length(p_ids, 1), 0) > 300
     or exists (select 1 from unnest(p_ids) i where not exists (select 1 from jsonb_array_elements(b.pages) e where e ->> 'id' = i)) then
    raise exception 'bad:page';
  end if;
  select jsonb_agg(case when e ->> 'id' = any (p_ids)
                        then case when coalesce(p_hidden, true) then e || '{"hidden": true}'::jsonb else e - 'hidden' end
                        else e end order by o) into v_pages
    from jsonb_array_elements(b.pages) with ordinality t(e, o);
  update public.papan_board set pages = v_pages, last_edit_at = now() where id = b.id;
  return jsonb_build_object('ok', true, 'pages', v_pages);
end $$;

create or replace function public.papan_board_seen(p_token text) returns void
language sql security definer set search_path = public as $$
  update public.papan_board set last_seen_at = now() where token = p_token
$$;

-- ── admin ───────────────────────────────────────────────────────────
create or replace function public.papan_board_create(p_name text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_name text := btrim(coalesce(p_name, '')); v_token text;
begin
  if not public.papan_admin_check() then raise exception 'not_admin'; end if;
  if v_name = '' then raise exception 'bad:name'; end if;
  if length(v_name) > 80 then raise exception 'too_long:name'; end if;
  insert into public.papan_board (name) values (v_name) returning token into v_token;
  return jsonb_build_object('token', v_token);
end $$;

create or replace function public.papan_board_list() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.papan_admin_check() then raise exception 'not_admin'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'token', token, 'name', name, 'has_material', material_id is not null,
      'files', (select coalesce(jsonb_agg(jsonb_build_object('name', f ->> 'name', 'kind', f ->> 'kind')), '[]'::jsonb) from jsonb_array_elements(files) f),
      'last_edit_at', last_edit_at, 'last_seen_at', last_seen_at,
      'expires_at', case when material_id is null then null else last_edit_at + interval '7 days' end,
      'created_at', created_at)
    order by greatest(coalesce(last_seen_at, created_at), coalesce(last_edit_at, created_at)) desc)
    from public.papan_board), '[]'::jsonb);
end $$;

create or replace function public.papan_board_delete(p_token text) returns void
language plpgsql security definer set search_path = public as $$
declare b public.papan_board := public.papan_board_admin_row(p_token);
begin
  insert into public.papan_board_trash (path) select f ->> 'path' from jsonb_array_elements(b.files) f on conflict do nothing;
  delete from public.papan_board where id = b.id;
end $$;

-- start a new board from a file (p_file) or blank (p_file null); replaces whatever was there
create or replace function public.papan_board_start(p_token text, p_file jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.papan_board := public.papan_board_admin_row(p_token);
begin
  return jsonb_build_object('material', public.papan_board_replace(b.id, false,
    case when p_file is null then null else public.papan_board_check_file(p_file) end));
end $$;

-- add a PDF / image to the current board, after page p_after and its note pages (null = at the end)
create or replace function public.papan_board_add_file(p_token text, p_material uuid, p_after text, p_file jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.papan_board := public.papan_board_admin_row(p_token); f jsonb; arr jsonb[]; add jsonb[]; i int; n int;
begin
  if b.material_id is distinct from p_material then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
  f := public.papan_board_check_file(p_file);
  if jsonb_array_length(b.files) >= 50 then raise exception 'too_many:files'; end if;
  select coalesce(array_agg(e order by o), '{}') into arr from jsonb_array_elements(b.pages) with ordinality t(e, o);
  n := coalesce(array_length(arr, 1), 0);
  add := public.papan_board_file_pages(f);
  if n + array_length(add, 1) > 300 then raise exception 'too_many:pages'; end if;
  if p_after is null then i := n;
  else
    select o into i from unnest(arr) with ordinality t(e, o) where e ->> 'id' = p_after;
    if i is null then raise exception 'bad:page'; end if;
    while i < n and arr[i + 1] ->> 'kind' = 'note' loop i := i + 1; end loop;
  end if;
  arr := arr[1:i] || add || arr[i + 1:n];
  update public.papan_board set files = files || jsonb_build_array(f), pages = to_jsonb(arr), last_edit_at = now() where id = b.id;
  return jsonb_build_object('ok', true, 'pages', to_jsonb(arr), 'files', b.files || jsonb_build_array(f));
end $$;

-- paper style: p_page null = the room default (new blank/note pages, margins); else that page only
create or replace function public.papan_board_set_paper(p_token text, p_page text, p_paper text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.papan_board := public.papan_board_admin_row(p_token); v_pages jsonb;
begin
  if coalesce(p_paper, '') not in ('plain', 'lined', 'grid', 'dots', 'black', 'black-lined', 'black-grid', 'black-dots') then raise exception 'bad:paper'; end if;
  if p_page is null then
    update public.papan_board set paper = p_paper where id = b.id;
    return jsonb_build_object('paper', p_paper, 'pages', b.pages);
  end if;
  if not exists (select 1 from jsonb_array_elements(b.pages) e where e ->> 'id' = p_page) then raise exception 'bad:page'; end if;
  select jsonb_agg(case when e ->> 'id' = p_page then e || jsonb_build_object('paper', p_paper) else e end order by o) into v_pages
    from jsonb_array_elements(b.pages) with ordinality t(e, o);
  update public.papan_board set pages = v_pages, last_edit_at = now() where id = b.id;
  return jsonb_build_object('paper', b.paper, 'pages', v_pages);
end $$;

create or replace function public.papan_board_clear(p_token text) returns void
language plpgsql security definer set search_path = public as $$
declare b public.papan_board := public.papan_board_admin_row(p_token);
begin
  perform public.papan_board_replace(b.id, true, null);
end $$;

create or replace function public.papan_board_storage() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.papan_admin_check() then raise exception 'not_admin'; end if;
  return jsonb_build_object(
    'bytes', (select coalesce(sum((metadata ->> 'size')::bigint), 0) from storage.objects where bucket_id = 'papan-board'),
    'trash', coalesce((select jsonb_agg(path order by queued_at) from public.papan_board_trash), '[]'::jsonb));
end $$;

create or replace function public.papan_board_trash_done(p_paths text[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.papan_admin_check() then raise exception 'not_admin'; end if;
  delete from public.papan_board_trash where path = any (p_paths);
end $$;

-- ── cron ────────────────────────────────────────────────────────────
create or replace function public.papan_board_sweep() returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select id from public.papan_board
            where material_id is not null and last_edit_at < now() - interval '7 days' for update loop
    perform public.papan_board_replace(r.id, true, null);
    update public.papan_board set swept_at = now() where id = r.id;
    n := n + 1;
  end loop;
  return n;
end $$;

revoke execute on function
  public.papan_board_is_admin(), public.papan_board_rand(text), public.papan_board_check_mark(jsonb, jsonb),
  public.papan_board_check_file(jsonb), public.papan_board_file_pages(jsonb),
  public.papan_board_replace(uuid, boolean, jsonb), public.papan_board_admin_row(text),
  public.papan_board_get(text), public.papan_board_put(text, uuid, jsonb), public.papan_board_erase(text, uuid, text[], boolean),
  public.papan_board_add_page(text, uuid, text, text), public.papan_board_remove_page(text, uuid, text), public.papan_board_hide_pages(text, uuid, text[], boolean), public.papan_board_seen(text),
  public.papan_board_create(text), public.papan_board_list(), public.papan_board_delete(text),
  public.papan_board_start(text, jsonb), public.papan_board_add_file(text, uuid, text, jsonb), public.papan_board_set_paper(text, text, text), public.papan_board_clear(text),
  public.papan_board_storage(), public.papan_board_trash_done(text[]), public.papan_board_sweep()
  from public, anon, authenticated;
grant execute on function
  public.papan_board_get(text), public.papan_board_put(text, uuid, jsonb), public.papan_board_erase(text, uuid, text[], boolean),
  public.papan_board_add_page(text, uuid, text, text), public.papan_board_remove_page(text, uuid, text), public.papan_board_hide_pages(text, uuid, text[], boolean), public.papan_board_seen(text),
  public.papan_board_create(text), public.papan_board_list(), public.papan_board_delete(text),
  public.papan_board_start(text, jsonb), public.papan_board_add_file(text, uuid, text, jsonb), public.papan_board_set_paper(text, text, text), public.papan_board_clear(text),
  public.papan_board_storage(), public.papan_board_trash_done(text[])
  to anon, authenticated;
grant execute on function public.papan_board_is_admin() to authenticated;

commit;

notify pgrst, 'reload schema';

-- ── 2026-12-28-papan-v2.sql ────────────────────────────────────────
-- Papan v2 (run after supabase/schema.sql):
--  1. a shared board title (papan_board.title, ≤ 80 chars; anyone with the link sets it; a new board / clear resets it)
--  2. "whole board" paper applies to every page — setting the room default (p_page null) now also drops each
-- page's own paper, so pages that copied the old default (blank/note pages) follow the new one. Run after supabase/schema.sql.
begin;
alter table public.papan_board add column if not exists title text check (char_length(title) <= 80);

create or replace function public.papan_board_get(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
           'name', b.name,
           'title', b.title,
           'material', case when b.material_id is null then null else jsonb_build_object('id', b.material_id, 'files', b.files) end,
           'swept', b.swept_at is not null,
           'paper', b.paper,
           'pages', b.pages,
           'marks', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'page', m.page, 'author', m.author, 'name', m.name,
                                                 'kind', m.kind, 'data', m.data, 'deleted', false) order by m.updated_at, m.id)
                                from public.papan_board_marks m where m.material_id = b.material_id and not m.deleted), '[]'::jsonb),
           'last_edit_at', b.last_edit_at,
           'expires_at', case when b.material_id is null then null else b.last_edit_at + interval '7 days' end,
           'server_now', now())
    from public.papan_board b where b.token = p_token
$$;

create or replace function public.papan_board_replace(p_board uuid, p_clear boolean, p_start jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_mat uuid := case when p_clear then null else gen_random_uuid() end;
begin
  insert into public.papan_board_trash (path)
    select f ->> 'path' from public.papan_board b, jsonb_array_elements(b.files) f where b.id = p_board
  on conflict do nothing;
  delete from public.papan_board_marks where board_id = p_board;
  update public.papan_board
     set material_id = v_mat,
         files = case when p_start is null then '[]'::jsonb else jsonb_build_array(p_start) end,
         pages = case when p_clear then '[]'::jsonb
                      when p_start is null then jsonb_build_array(jsonb_build_object('id', public.papan_board_rand('b'), 'kind', 'blank', 'paper', paper))
                      else to_jsonb(public.papan_board_file_pages(p_start)) end,
         last_edit_at = case when p_clear then null else now() end, swept_at = null, title = null
   where id = p_board;
  return v_mat;
end $$;

create or replace function public.papan_board_set_title(p_token text, p_material uuid, p_title text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.papan_board; v text := nullif(btrim(coalesce(p_title, '')), '');
begin
  if char_length(v) > 80 then raise exception 'too_long:title'; end if;
  select * into b from public.papan_board where token = p_token and material_id = p_material for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
  update public.papan_board set title = v, last_edit_at = now() where id = b.id;
  return jsonb_build_object('ok', true, 'title', v);
end $$;
revoke execute on function public.papan_board_set_title(text, uuid, text) from public, anon, authenticated;
grant execute on function public.papan_board_set_title(text, uuid, text) to anon, authenticated;

create or replace function public.papan_board_set_paper(p_token text, p_page text, p_paper text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.papan_board := public.papan_board_admin_row(p_token); v_pages jsonb;
begin
  if coalesce(p_paper, '') not in ('plain', 'lined', 'grid', 'dots', 'black', 'black-lined', 'black-grid', 'black-dots') then raise exception 'bad:paper'; end if;
  if p_page is null then
    select coalesce(jsonb_agg(e - 'paper' order by o), '[]'::jsonb) into v_pages from jsonb_array_elements(b.pages) with ordinality t(e, o);
    update public.papan_board set paper = p_paper, pages = v_pages, last_edit_at = case when material_id is null then last_edit_at else now() end where id = b.id;
    return jsonb_build_object('paper', p_paper, 'pages', v_pages);
  end if;
  if not exists (select 1 from jsonb_array_elements(b.pages) e where e ->> 'id' = p_page) then raise exception 'bad:page'; end if;
  select jsonb_agg(case when e ->> 'id' = p_page then e || jsonb_build_object('paper', p_paper) else e end order by o) into v_pages
    from jsonb_array_elements(b.pages) with ordinality t(e, o);
  update public.papan_board set pages = v_pages, last_edit_at = now() where id = b.id;
  return jsonb_build_object('paper', b.paper, 'pages', v_pages);
end $$;
commit;
notify pgrst, 'reload schema';

-- ── 2026-12-29-papan-v3.sql ────────────────────────────────────────
-- Papan v3 (run after supabase/schema.sql): the Wide margin.
-- A board's margin is 0.5 units (normal; a page is 1.5 units wide) or 1 unit (wide; 2 units). Only the tutor switches it.
-- Ink may sit up to 2.05 units across on a wide board; switching back to normal is refused while live ink is past 1.55.
begin;
alter table public.papan_board add column if not exists wide boolean not null default false;

-- the furthest-right x of a mark's data (stroke points or text position)
create or replace function public.papan_board_mark_max_x(d jsonb) returns numeric
language sql immutable as $$
  select case when d ? 'pts'
              then (select max((v #>> '{}')::numeric) from jsonb_array_elements(d -> 'pts') with ordinality t(v, o) where o % 2 = 1)
              else (d ->> 'x')::numeric end
$$;

create or replace function public.papan_board_check_mark(p jsonb, p_pages jsonb) returns void
language plpgsql immutable as $$
declare d jsonb; k text; n int; ok boolean;
begin
  if p is null or jsonb_typeof(p) <> 'object' or length(p::text) > 48000   -- bytes, not just points: a full stroke at 4 decimals is ~36 kB
     or exists (select 1 from jsonb_object_keys(p) x where x not in ('id', 'page', 'author', 'name', 'kind', 'data', 'deleted'))
     or length(coalesce(p ->> 'id', '')) not between 1 and 40
     or length(coalesce(p ->> 'author', '')) not between 1 and 40
     or length(coalesce(p ->> 'name', '')) > 60
     or jsonb_typeof(p -> 'data') is distinct from 'object'
     or not exists (select 1 from jsonb_array_elements(p_pages) e where e ->> 'id' = p ->> 'page') then
    raise exception 'bad:mark';
  end if;
  d := p -> 'data'; k := p ->> 'kind';
  if coalesce(d ->> 'color', '') !~ '^#[0-9a-fA-F]{6}$' then raise exception 'bad:mark'; end if;
  if k = 'stroke' then
    if exists (select 1 from jsonb_object_keys(d) x where x not in ('tool', 'color', 'w', 'pts'))
       or coalesce(d ->> 'tool', '') not in ('pen', 'hl')
       or jsonb_typeof(d -> 'w') is distinct from 'number' or (d ->> 'w')::numeric not between 0.001 and 0.05
       or jsonb_typeof(d -> 'pts') is distinct from 'array' then
      raise exception 'bad:mark';
    end if;
    n := jsonb_array_length(d -> 'pts');
    if n < 4 or n > 4000 or n % 2 <> 0 then raise exception 'bad:mark'; end if;
    select bool_and(jsonb_typeof(v) = 'number' and case when o % 2 = 1
                      then (v #>> '{}')::numeric between -0.05 and 2.05
                      else (v #>> '{}')::numeric between -0.05 and 3.05 end)
      into ok from jsonb_array_elements(d -> 'pts') with ordinality t(v, o);
    if not ok then raise exception 'bad:mark'; end if;
  elsif k = 'text' then
    if exists (select 1 from jsonb_object_keys(d) x where x not in ('x', 'y', 'text', 'color', 'size'))
       or jsonb_typeof(d -> 'x') is distinct from 'number' or (d ->> 'x')::numeric not between -0.05 and 2.05
       or jsonb_typeof(d -> 'y') is distinct from 'number' or (d ->> 'y')::numeric not between -0.05 and 3.05
       or jsonb_typeof(d -> 'size') is distinct from 'number' or (d ->> 'size')::numeric not between 0.01 and 0.08
       or jsonb_typeof(d -> 'text') is distinct from 'string' or length(d ->> 'text') not between 1 and 500 then
      raise exception 'bad:mark';
    end if;
  else
    raise exception 'bad:mark';
  end if;
end $$;

create or replace function public.papan_board_put(p_token text, p_material uuid, p_mark jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.papan_board;
begin
  select * into b from public.papan_board where token = p_token and material_id = p_material for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'gone'); end if;
  perform public.papan_board_check_mark(p_mark, b.pages);
  -- past the normal margin (1.5 units) only while the board has the wide margin (2 units)
  if not b.wide and public.papan_board_mark_max_x(p_mark -> 'data') > 1.55 then raise exception 'bad:mark'; end if;
  if not exists (select 1 from public.papan_board_marks where material_id = p_material and id = p_mark ->> 'id')
     and (select count(*) from public.papan_board_marks where material_id = p_material) >= 5000 then
    raise exception 'too_many:marks';
  end if;
  -- ~10 MB of marks per board keeps one link from filling the shared free-tier database
  if (select coalesce(sum(length(data::text)), 0) from public.papan_board_marks
       where material_id = p_material and id <> p_mark ->> 'id') + length((p_mark -> 'data')::text) > 10000000 then
    raise exception 'too_many:marks';
  end if;
  insert into public.papan_board_marks (board_id, material_id, id, page, author, name, kind, data)
  values (b.id, p_material, p_mark ->> 'id', p_mark ->> 'page', p_mark ->> 'author', coalesce(p_mark ->> 'name', ''),
          p_mark ->> 'kind', p_mark -> 'data')
  on conflict (material_id, id) do update
     set page = excluded.page, author = excluded.author, name = excluded.name, kind = excluded.kind,
         data = excluded.data, deleted = false, updated_at = now();
  update public.papan_board set last_edit_at = now() where id = b.id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.papan_board_get(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
           'name', b.name,
           'title', b.title,
           'material', case when b.material_id is null then null else jsonb_build_object('id', b.material_id, 'files', b.files) end,
           'swept', b.swept_at is not null,
           'paper', b.paper,
           'wide', b.wide,
           'pages', b.pages,
           'marks', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'page', m.page, 'author', m.author, 'name', m.name,
                                                 'kind', m.kind, 'data', m.data, 'deleted', false) order by m.updated_at, m.id)
                                from public.papan_board_marks m where m.material_id = b.material_id and not m.deleted), '[]'::jsonb),
           'last_edit_at', b.last_edit_at,
           'expires_at', case when b.material_id is null then null else b.last_edit_at + interval '7 days' end,
           'server_now', now())
    from public.papan_board b where b.token = p_token
$$;

create or replace function public.papan_board_set_wide(p_token text, p_wide boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare b public.papan_board := public.papan_board_admin_row(p_token); n int;
begin
  if p_wide is null then raise exception 'bad:wide'; end if;
  if not p_wide then
    select count(*) into n from public.papan_board_marks
     where material_id = b.material_id and not deleted and public.papan_board_mark_max_x(data) > 1.55;
    if n > 0 then return jsonb_build_object('ok', false, 'reason', 'ink', 'count', n); end if;
  end if;
  update public.papan_board set wide = p_wide, last_edit_at = case when material_id is null then last_edit_at else now() end where id = b.id;
  return jsonb_build_object('ok', true, 'wide', p_wide);
end $$;

revoke all on function public.papan_board_mark_max_x(jsonb), public.papan_board_set_wide(text, boolean) from public, anon, authenticated;
grant execute on function public.papan_board_set_wide(text, boolean) to anon, authenticated;
commit;
notify pgrst, 'reload schema';

-- ── 2026-12-29-papan-v4.sql ────────────────────────────────────────
-- Papan v4 (run after supabase/schema.sql): new rooms start as a black board with the Wide margin.
-- Existing rooms keep their own settings; the tutor can still switch any room in the Board menu.
begin;
alter table public.papan_board alter column paper set default 'black';
alter table public.papan_board alter column wide set default true;
commit;
notify pgrst, 'reload schema';

-- ── 2026-12-29-papan-v5.sql ────────────────────────────────────────
-- Papan v5 (run after supabase/schema.sql): the admin storage meter shows the whole project, not only Papan.
-- bytes = Papan's own bucket (as before); files_bytes = every Storage bucket (the 1 GB is shared); db_bytes = database size (500 MB on the free plan).
begin;
create or replace function public.papan_board_storage() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.papan_admin_check() then raise exception 'not_admin'; end if;
  return jsonb_build_object(
    'bytes', (select coalesce(sum((metadata ->> 'size')::bigint), 0) from storage.objects where bucket_id = 'papan-board'),
    'files_bytes', (select coalesce(sum((metadata ->> 'size')::bigint), 0) from storage.objects),
    'db_bytes', pg_database_size(current_database()),
    'trash', coalesce((select jsonb_agg(path order by queued_at) from public.papan_board_trash), '[]'::jsonb));
end $$;
commit;
notify pgrst, 'reload schema';
