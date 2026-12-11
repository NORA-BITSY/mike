-- Migration date: 2026-12-10

-- NORA shared case workspace, phase 3: the document manifest and flags.
-- Design: docs/phase3-manifest-flags.md.
--
-- A case's jurisdiction pack (backend/src/lib/jurisdictionPacks) says which
-- documents the case must hold, which clocks run and which conditions raise a
-- flag. The pack reads facts ("the child was removed on 2024-03-01"), which
-- documents on file are which kind of document, and whether anyone has said a
-- flag does not apply. Each of those is a statement one side makes and the
-- others can confirm or dispute, so each is an ordinary entry:
--
--   case_fact        one fact the pack reads, about the case or about one
--                    item of a collection (a hearing, a placement change)
--   document_type    "this filed document is the JD-1711 custody order"
--   flag_resolution  "this flag does not apply / is resolved, because ..."
--   request          "we asked the department for the ICPC record on ..."
--
-- Nothing derived is stored. The manifest, the clocks and the flags are
-- computed on every read (src/modules/cases/cases.manifest.ts) from the
-- entries the reader may see. Only document_type needs a structure row: it
-- points at a filed document, and that link has to be a foreign key.

-- ---------------------------------------------------------------------------
-- Entry kinds
-- ---------------------------------------------------------------------------

alter table public.nora_case_entries
  drop constraint if exists nora_case_entries_kind_check;
alter table public.nora_case_entries
  add constraint nora_case_entries_kind_check
    check (kind in ('note', 'statement', 'event', 'requirement', 'barrier',
                    'assistance', 'finding', 'order_version', 'stage_claim',
                    'case_fact', 'document_type', 'flag_resolution', 'request'));

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------

-- One side's statement that a filed case document is a given document type
-- of the case's pack (and, for a per-item type, which item it belongs to).
create table if not exists public.nora_case_document_types (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null
    references public.nora_cases(id) on delete cascade,
  case_document_id uuid not null
    references public.nora_case_documents(id) on delete cascade,
  entry_id uuid not null
    references public.nora_case_entries(id) on delete cascade,
  pack_id text not null
    constraint nora_case_document_types_pack_format
      check (pack_id ~ '^[a-z]{2}(-[a-z0-9]{2,12}){0,3}$'),
  document_type_id text not null
    constraint nora_case_document_types_type_format
      check (document_type_id ~ '^[a-z0-9_]{1,80}$'),
  -- '' for a case-level document type.
  instance_key text not null default ''
    constraint nora_case_document_types_instance_length
      check (char_length(instance_key) <= 120),
  created_at timestamptz not null default now(),
  constraint nora_case_document_types_entry_unique unique (entry_id)
);

create index if not exists idx_nora_case_document_types_case
  on public.nora_case_document_types(case_id, created_at, id);
create index if not exists idx_nora_case_document_types_document
  on public.nora_case_document_types(case_document_id);

alter table public.nora_case_document_types enable row level security;
revoke all on public.nora_case_document_types from public, anon, authenticated;
grant all on public.nora_case_document_types to service_role;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

-- Write-once, like every phase 2 structure row.
drop trigger if exists nora_case_document_types_structure_guard on public.nora_case_document_types;
create trigger nora_case_document_types_structure_guard
  before update or delete on public.nora_case_document_types
  for each row execute procedure public.nora_case_structure_guard();

-- The phase 2 entry guard, extended to the new table.
create or replace function public.nora_case_structure_entry_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_entry public.nora_case_entries%rowtype;
  v_entry_id uuid;
  v_kind text;
begin
  case tg_table_name
    when 'nora_case_orders' then
      v_entry_id := new.entry_id; v_kind := 'order_version';
    when 'nora_case_order_versions' then
      v_entry_id := new.entry_id; v_kind := 'order_version';
    when 'nora_case_requirements' then
      v_entry_id := new.origin_entry_id; v_kind := 'requirement';
    when 'nora_case_requirement_terms' then
      v_entry_id := new.entry_id; v_kind := 'requirement';
    when 'nora_case_stage_claims' then
      v_entry_id := new.entry_id; v_kind := 'stage_claim';
    when 'nora_case_document_types' then
      v_entry_id := new.entry_id; v_kind := 'document_type';
  end case;
  select * into v_entry from public.nora_case_entries where id = v_entry_id;
  if not found or v_entry.case_id <> new.case_id or v_entry.kind <> v_kind
     or v_entry.withdrawn_at is not null then
    raise exception 'a % row needs a live % entry of the same case',
      tg_table_name, v_kind using errcode = '23514';
  end if;
  -- Nested, not "and": plpgsql would read new.case_document_id on tables
  -- that have no such column.
  if tg_table_name = 'nora_case_document_types' then
    if not exists (
      select 1 from public.nora_case_documents d
      where d.id = new.case_document_id and d.case_id = new.case_id
    ) then
      raise exception 'a document type names a document of the same case'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists nora_case_document_types_entry_guard on public.nora_case_document_types;
create trigger nora_case_document_types_entry_guard
  before insert on public.nora_case_document_types
  for each row execute procedure public.nora_case_structure_entry_guard();

-- Supersession keeps its kind (phase 2), and now also its subject: a fact is
-- corrected by the same fact about the same item. The bodies of the phase 3
-- kinds are shape-checked here so the generic entry route cannot write a
-- malformed one; the service validates them in full before any query.
create or replace function public.nora_case_entries_kind_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_prior public.nora_case_entries%rowtype;
begin
  if new.kind = 'case_fact' then
    if coalesce(new.body->>'fact', '') !~ '^[A-Za-z][A-Za-z0-9]{0,63}$'
       or not (new.body ? 'value')
       or (new.body ? 'collection'
           and (coalesce(new.body->>'collection', '') !~ '^[A-Za-z][A-Za-z0-9]{0,63}$'
                or coalesce(new.body->>'item_key', '') !~ '^[A-Za-z0-9._-]{1,80}$')) then
      raise exception 'a fact names the fact, its value and, for an item, the collection and key'
        using errcode = '23514';
    end if;
  elsif new.kind = 'flag_resolution' then
    if char_length(coalesce(new.body->>'flag_key', '')) not between 1 and 400
       or coalesce(new.body->>'state', '') not in ('not_applicable', 'resolved')
       or char_length(btrim(coalesce(new.body->>'reason', ''))) not between 1 and 10000 then
      raise exception 'a flag resolution names the flag, a state and a reason'
        using errcode = '23514';
    end if;
  elsif new.kind = 'request' then
    if char_length(btrim(coalesce(new.body->>'title', ''))) not between 1 and 300 then
      raise exception 'a request has a title' using errcode = '23514';
    end if;
  end if;

  if new.supersedes_id is null then
    return new;
  end if;
  select * into v_prior
  from public.nora_case_entries where id = new.supersedes_id;
  if new.kind = 'order_version' or v_prior.kind = 'order_version' then
    raise exception 'an order version is withdrawn, not superseded'
      using errcode = '23514';
  end if;
  if v_prior.kind in ('requirement', 'stage_claim', 'case_fact', 'document_type',
                      'flag_resolution', 'request')
     or new.kind in ('requirement', 'stage_claim', 'case_fact', 'document_type',
                     'flag_resolution', 'request') then
    if v_prior.kind is distinct from new.kind then
      raise exception 'an entry is superseded by an entry of the same kind'
        using errcode = '23514';
    end if;
  end if;
  if new.kind = 'case_fact' and (
       v_prior.body->>'fact' is distinct from new.body->>'fact'
       or v_prior.body->>'collection' is distinct from new.body->>'collection'
       or v_prior.body->>'item_key' is distinct from new.body->>'item_key') then
    raise exception 'a fact is corrected by the same fact about the same item'
      using errcode = '23514';
  end if;
  if new.kind = 'flag_resolution'
     and v_prior.body->>'flag_key' is distinct from new.body->>'flag_key' then
    raise exception 'a resolution is corrected by a resolution of the same flag'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

-- At commit (phase 2): an order version, stage claim or document type entry
-- has its structure row, and an entry that supersedes requirement terms is
-- itself linked as terms.
create or replace function public.nora_case_entries_link_check()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not exists (select 1 from public.nora_case_entries where id = new.id) then
    return null;
  end if;
  if new.kind = 'order_version' and not exists (
    select 1 from public.nora_case_order_versions where entry_id = new.id
  ) then
    raise exception 'an order version entry is written with its version'
      using errcode = '23514';
  end if;
  if new.kind = 'stage_claim' and not exists (
    select 1 from public.nora_case_stage_claims where entry_id = new.id
  ) then
    raise exception 'a stage claim entry is written with its claim'
      using errcode = '23514';
  end if;
  if new.kind = 'document_type' and not exists (
    select 1 from public.nora_case_document_types where entry_id = new.id
  ) then
    raise exception 'a document type entry is written with its document link'
      using errcode = '23514';
  end if;
  if new.kind = 'requirement' and new.supersedes_id is not null
     and exists (
       select 1 from public.nora_case_requirement_terms
       where entry_id = new.supersedes_id
     )
     and not exists (
       select 1 from public.nora_case_requirement_terms where entry_id = new.id
     ) then
    raise exception 'new terms of a requirement are written through the requirement'
      using errcode = '23514';
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------
-- Operations
-- ---------------------------------------------------------------------------

-- Say which document type of the pack a filed document is. A correction
-- supersedes the side's earlier statement about the same document.
create or replace function public.nora_classify_case_document(
  p_case_document_id uuid,
  p_user_id uuid,
  p_visibility text,
  p_pack_id text,
  p_document_type_id text,
  p_instance_key text,
  p_body jsonb,
  p_supersedes_id uuid
)
returns table (document_type_row_id uuid, entry_id uuid)
language plpgsql
set search_path = public
as $$
declare
  v_doc public.nora_case_documents%rowtype;
  v_prior public.nora_case_document_types%rowtype;
  v_entry uuid;
  v_row uuid;
begin
  select * into v_doc from public.nora_case_documents where id = p_case_document_id;
  if not found then
    raise exception 'no such document on this case' using errcode = '42501';
  end if;
  -- Visible to the caller, and shared if the statement is shared.
  perform public.nora_case_check_document(v_doc.case_id, p_visibility,
                                          p_case_document_id, p_user_id);
  if v_doc.withdrawn_at is not null then
    raise exception 'the document is withdrawn' using errcode = '55000';
  end if;
  if p_supersedes_id is not null then
    select t.* into v_prior from public.nora_case_document_types t
    where t.entry_id = p_supersedes_id;
    if not found or v_prior.case_document_id <> p_case_document_id then
      raise exception 'a document type is corrected for the same document'
        using errcode = '23514';
    end if;
  end if;
  v_entry := public.nora_add_case_entry(
    v_doc.case_id, p_user_id, p_visibility, 'document_type',
    coalesce(p_body, '{}'::jsonb) || jsonb_build_object(
      'case_document_id', p_case_document_id,
      'pack_id', p_pack_id,
      'document_type_id', p_document_type_id,
      'instance_key', coalesce(p_instance_key, '')),
    p_supersedes_id);
  insert into public.nora_case_document_types
    (case_id, case_document_id, entry_id, pack_id, document_type_id, instance_key)
  values (v_doc.case_id, p_case_document_id, v_entry, p_pack_id,
          p_document_type_id, coalesce(p_instance_key, ''))
  returning id into v_row;
  return query select v_row, v_entry;
end;
$$;

-- Write a fact, a flag resolution or a request. Like a stage claim, a shared
-- one may cite only shared documents of the case.
create or replace function public.nora_add_case_statement(
  p_case_id uuid,
  p_user_id uuid,
  p_visibility text,
  p_kind text,
  p_body jsonb,
  p_supersedes_id uuid
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_doc text;
begin
  if p_kind not in ('case_fact', 'flag_resolution', 'request') then
    raise exception 'not a phase 3 statement kind' using errcode = '22023';
  end if;
  if public.nora_case_seat(p_case_id, p_user_id) is null then
    raise exception 'not on this case' using errcode = '42501';
  end if;
  for v_doc in
    select value->>'case_document_id'
    from jsonb_array_elements(coalesce(p_body->'evidence', '[]'::jsonb))
  loop
    if v_doc is null or v_doc !~ '^[0-9a-f-]{36}$' then
      raise exception 'evidence names a case document' using errcode = '22023';
    end if;
    perform public.nora_case_check_document(p_case_id, p_visibility,
                                            v_doc::uuid, p_user_id);
  end loop;
  return public.nora_add_case_entry(p_case_id, p_user_id, p_visibility, p_kind,
                                    p_body, p_supersedes_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Read path
-- ---------------------------------------------------------------------------

-- Document types whose entry the reader may see, on documents the reader may
-- see. A removed member reads nothing.
create or replace function public.nora_case_document_types_for(p_case_id uuid, p_user_id uuid)
returns setof public.nora_case_document_types
language sql
stable
set search_path = public
as $$
  select t.* from public.nora_case_document_types t
  join public.nora_case_entries e on e.id = t.entry_id
  join public.nora_case_documents d on d.id = t.case_document_id
  join public.nora_case_members m
    on m.case_id = t.case_id and m.user_id = p_user_id and m.removed_at is null
  where t.case_id = p_case_id
    and (e.visibility = 'shared' or e.side_id = m.side_id)
    and (d.visibility = 'shared' or d.side_id = m.side_id)
  order by t.case_document_id, t.created_at, t.id;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

revoke all on function public.nora_case_structure_entry_guard() from public, anon, authenticated;
revoke all on function public.nora_case_entries_kind_guard() from public, anon, authenticated;
revoke all on function public.nora_case_entries_link_check() from public, anon, authenticated;
revoke all on function public.nora_classify_case_document(uuid, uuid, text, text, text, text, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.nora_case_document_types_for(uuid, uuid) from public, anon, authenticated;
revoke all on function public.nora_add_case_statement(uuid, uuid, text, text, jsonb, uuid) from public, anon, authenticated;

grant execute on function public.nora_classify_case_document(uuid, uuid, text, text, text, text, jsonb, uuid) to service_role;
grant execute on function public.nora_case_document_types_for(uuid, uuid) to service_role;
grant execute on function public.nora_add_case_statement(uuid, uuid, text, text, jsonb, uuid) to service_role;
