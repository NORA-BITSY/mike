-- Migration date: 2026-12-10

-- NORA jurisdiction-pack editor (phase 6). Design: docs/jurisdiction-pack-editor.md.
--
-- A bundled pack version is immutable and lives in the repository
-- (backend/src/lib/jurisdictionPacks/packs/<id>/<version>/). The editor never
-- changes the rules a case runs on. It keeps a DRAFT of the next version: a
-- base version plus an append-only list of edits. The draft's files are
-- derived by replaying the edits over the base on every read and are never
-- stored, the same way the case record keeps statements and derives state.
-- A finished draft is exported as files and shipped as a new version
-- directory through a pull request.
--
--   nora_pack_drafts        who started a draft of which pack, from which
--                           base version, toward which new version
--   nora_pack_draft_edits   one change to one of the three pack files, at a
--                           JSON pointer, with the reason for it; a revert is
--                           a new edit naming the one it takes back
--
-- Drafts are private to the user who started them. Only the backend (service
-- role) reads or writes these tables, and it filters by that user.

create table if not exists public.nora_pack_drafts (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  pack_id text not null
    constraint nora_pack_drafts_pack_format
      check (pack_id ~ '^[a-z]{2}(-[a-z0-9]{2,12}){0,3}$'),
  base_version text not null
    constraint nora_pack_drafts_base_version_format
      check (base_version ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$'),
  version text not null
    constraint nora_pack_drafts_version_format
      check (version ~ '^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$'),
  note text not null default ''
    constraint nora_pack_drafts_note_length check (char_length(note) <= 2000),
  discarded_at timestamptz,
  created_at timestamptz not null default now(),
  constraint nora_pack_drafts_new_version check (version <> base_version)
);

create index if not exists idx_nora_pack_drafts_owner
  on public.nora_pack_drafts(owner_user_id, created_at desc);

create table if not exists public.nora_pack_draft_edits (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid not null references public.nora_pack_drafts(id) on delete cascade,
  author_user_id uuid references auth.users(id) on delete set null,
  file text not null
    constraint nora_pack_draft_edits_file_check
      check (file in ('pack', 'manifest', 'flags')),
  op text not null
    constraint nora_pack_draft_edits_op_check
      check (op in ('set', 'remove', 'revert')),
  -- RFC 6901 JSON pointer into the file; '' only for a revert.
  path text not null
    constraint nora_pack_draft_edits_path_format
      check (char_length(path) <= 300 and (path = '' or path like '/%')),
  value jsonb
    constraint nora_pack_draft_edits_value_size
      check (value is null or pg_column_size(value) <= 65536),
  reverts_id uuid references public.nora_pack_draft_edits(id) on delete cascade,
  reason text not null
    constraint nora_pack_draft_edits_reason_length
      check (char_length(reason) between 1 and 2000),
  created_at timestamptz not null default now(),
  constraint nora_pack_draft_edits_shape check (
    (op = 'set' and path <> '' and value is not null and reverts_id is null)
    or (op = 'remove' and path <> '' and value is null and reverts_id is null)
    or (op = 'revert' and path = '' and value is null and reverts_id is not null)
  )
);

create index if not exists idx_nora_pack_draft_edits_draft
  on public.nora_pack_draft_edits(draft_id, created_at, id);
create unique index if not exists nora_pack_draft_edits_one_revert
  on public.nora_pack_draft_edits(reverts_id) where reverts_id is not null;

alter table public.nora_pack_drafts enable row level security;
revoke all on public.nora_pack_drafts from public, anon, authenticated;
grant all on public.nora_pack_drafts to service_role;

alter table public.nora_pack_draft_edits enable row level security;
revoke all on public.nora_pack_draft_edits from public, anon, authenticated;
grant all on public.nora_pack_draft_edits to service_role;

-- A draft's identity is write-once; only discarding it is a change.
create or replace function public.nora_pack_drafts_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.id is distinct from old.id
     or new.owner_user_id is distinct from old.owner_user_id
     or new.pack_id is distinct from old.pack_id
     or new.base_version is distinct from old.base_version
     or new.version is distinct from old.version
     or new.note is distinct from old.note
     or new.created_at is distinct from old.created_at
     or old.discarded_at is not null then
    raise exception 'pack drafts are write-once; only discarding is allowed'
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists nora_pack_drafts_guard on public.nora_pack_drafts;
create trigger nora_pack_drafts_guard
  before update on public.nora_pack_drafts
  for each row execute procedure public.nora_pack_drafts_guard();

revoke all on function public.nora_pack_drafts_guard() from public, anon, authenticated;

-- Edits are append-only: a change of mind is a revert, not an update. A
-- revert must name an earlier edit of the same draft that is not itself a
-- revert, and no edit is added to a discarded draft.
create or replace function public.nora_pack_draft_edits_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_target public.nora_pack_draft_edits%rowtype;
begin
  if tg_op = 'UPDATE' then
    raise exception 'pack draft edits are append-only' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.nora_pack_drafts
             where id = new.draft_id and discarded_at is not null) then
    raise exception 'the draft was discarded' using errcode = 'P0001';
  end if;
  if new.op = 'revert' then
    select * into v_target from public.nora_pack_draft_edits where id = new.reverts_id;
    if v_target.id is null or v_target.draft_id <> new.draft_id or v_target.op = 'revert' then
      raise exception 'a revert must name an edit of the same draft' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists nora_pack_draft_edits_guard on public.nora_pack_draft_edits;
create trigger nora_pack_draft_edits_guard
  before insert or update on public.nora_pack_draft_edits
  for each row execute procedure public.nora_pack_draft_edits_guard();

revoke all on function public.nora_pack_draft_edits_guard() from public, anon, authenticated;
