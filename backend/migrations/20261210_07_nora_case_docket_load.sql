-- Migration date: 2026-12-10

-- NORA shared case workspace, phase 5: loading a docket in bulk. Design:
-- docs/phase5-docket-loading.md.
--
-- A loader job reads each filed document, splits a bundle into the
-- documents it holds, says which pack document type each is and which facts
-- it states. Nothing it finds counts until a person adopts it:
--
--   * a bundle's parts are filed as their own case documents, source
--     'split', with source_ref naming the bundle and the pages
--     ("<case document id>#pages=3-7"), under the same side and visibility;
--   * what a part is and what it says are written as the side's private
--     (visibility 'side') document_type and case_fact entries whose body
--     carries "proposed": who proposed it and on what evidence. Private
--     entries are shown to their side and never counted (phase 3), and a
--     proposal can never be shared as it is;
--   * nora_adopt_case_proposal writes the shared statement in one
--     transaction and withdraws the proposal, which stays on the record.
--
-- No analysis result is stored: it is computed from the file each time.

alter table public.nora_case_documents
  drop constraint if exists nora_case_documents_source_check;
alter table public.nora_case_documents
  add constraint nora_case_documents_source_check
    check (source in ('upload', 'dropbox', 'split'));

alter table public.nora_case_documents
  drop constraint if exists nora_case_documents_split_ref;
alter table public.nora_case_documents
  add constraint nora_case_documents_split_ref
    check (source <> 'split'
           or source_ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}#pages=[1-9][0-9]{0,4}-[1-9][0-9]{0,4}$');

-- File a document on the case under the caller's side. As phase 1, plus
-- 'split': a part of a bundle the caller's side filed, made by the loader as
-- a 'case_file' row, filed with the bundle's visibility.
create or replace function public.nora_file_case_document(
  p_case_id uuid,
  p_user_id uuid,
  p_document_id uuid,
  p_visibility text,
  p_title text,
  p_filed_on date,
  p_source text,
  p_source_ref text
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_side uuid;
  v_doc public.documents%rowtype;
  v_sha text;
  v_filed uuid;
  v_parent public.nora_case_documents%rowtype;
begin
  select m.side_id into v_side
  from public.nora_case_members m
  join public.nora_cases c on c.id = m.case_id
  where m.case_id = p_case_id and m.user_id = p_user_id
    and m.removed_at is null
  for update of c;
  if not found then
    raise exception 'not on this case' using errcode = '42501';
  end if;
  if (select status from public.nora_cases where id = p_case_id) <> 'active' then
    raise exception 'the case is closed' using errcode = '55000';
  end if;

  if p_source = 'split' then
    if p_source_ref is null
       or p_source_ref !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}#pages=[1-9][0-9]{0,4}-[1-9][0-9]{0,4}$' then
      raise exception 'a part names its bundle and pages' using errcode = '22023';
    end if;
    select * into v_parent from public.nora_case_documents
    where id = split_part(p_source_ref, '#', 1)::uuid;
    if not found
       or v_parent.case_id <> p_case_id
       or v_parent.side_id <> v_side
       or v_parent.withdrawn_at is not null then
      raise exception 'a part is cut from a live bundle your side filed'
        using errcode = '42501';
    end if;
    if v_parent.visibility <> p_visibility then
      raise exception 'a part keeps its bundle''s visibility' using errcode = '22023';
    end if;
  end if;

  select * into v_doc from public.documents where id = p_document_id for update;
  if not found
     or v_doc.user_id is distinct from p_user_id
     or v_doc.project_id is not null
     or v_doc.workflow_id is not null
     or v_doc.archived_at is not null
     or v_doc.library_kind <> (case when p_source in ('dropbox', 'split') then 'case_file' else 'file' end) then
    -- Not the caller's to file: the same answer as a document that does not
    -- exist, so this is not an oracle for other people's documents.
    raise exception 'no such document of yours' using errcode = '42501';
  end if;
  if v_doc.status <> 'ready' or v_doc.current_version_id is null then
    raise exception 'the document is still being processed' using errcode = '55000';
  end if;

  select content_sha256 into v_sha
  from public.document_versions
  where id = v_doc.current_version_id and deleted_at is null;
  if v_sha is null then
    raise exception 'the document has no verified content' using errcode = '55000';
  end if;

  update public.documents
  set user_id = null,
      org_id = null,
      folder_id = null,
      library_folder_id = null,
      library_kind = 'case_file',
      updated_at = now()
  where id = p_document_id;

  insert into public.nora_case_documents
    (case_id, side_id, document_id, added_by, visibility, title, filed_on,
     source, source_ref, content_sha256)
  values
    (p_case_id, v_side, p_document_id, p_user_id, p_visibility, btrim(p_title),
     p_filed_on, p_source, p_source_ref, v_sha)
  returning id into v_filed;

  update public.nora_cases set updated_at = now() where id = p_case_id;
  return v_filed;
end;
$$;

-- A proposal is a private fact or document type with its provenance, and
-- only that. Checked on insert only: entries are never edited.
create or replace function public.nora_case_entries_proposal_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not (new.body ? 'proposed') then
    return new;
  end if;
  if new.kind not in ('case_fact', 'document_type')
     or new.visibility <> 'side'
     or jsonb_typeof(new.body->'proposed') <> 'object'
     or coalesce(new.body->'proposed'->>'by', '') <> 'docket_load'
     or coalesce(new.body->'proposed'->>'case_document_id', '')
          !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'a proposal is a private fact or document type that says where it came from'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists nora_case_entries_proposal_guard on public.nora_case_entries;
create trigger nora_case_entries_proposal_guard
  before insert on public.nora_case_entries
  for each row execute procedure public.nora_case_entries_proposal_guard();

-- Adopt a proposal: write what it says as the caller's side's shared
-- statement, citing the proposal, and withdraw the proposal. Any member of
-- the proposing side may adopt; the new statement is the caller's.
create or replace function public.nora_adopt_case_proposal(
  p_entry_id uuid,
  p_user_id uuid
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_entry public.nora_case_entries%rowtype;
  v_type public.nora_case_document_types%rowtype;
  v_body jsonb;
  v_new uuid;
begin
  select * into v_entry from public.nora_case_entries where id = p_entry_id for update;
  if not found or not exists (
    select 1 from public.nora_case_members m
    where m.case_id = v_entry.case_id
      and m.side_id = v_entry.side_id
      and m.user_id = p_user_id
      and m.removed_at is null
  ) then
    raise exception 'no such proposal on your side' using errcode = '42501';
  end if;
  if not (v_entry.body ? 'proposed') then
    raise exception 'that entry is not a proposal' using errcode = '22023';
  end if;
  if v_entry.withdrawn_at is not null or exists (
    select 1 from public.nora_case_entries s where s.supersedes_id = v_entry.id
  ) then
    raise exception 'the proposal is no longer open' using errcode = '55000';
  end if;

  v_body := (v_entry.body - 'proposed')
            || jsonb_build_object('adopted_from', v_entry.id);

  if v_entry.kind = 'case_fact' then
    v_new := public.nora_add_case_statement(
      v_entry.case_id, p_user_id, 'shared', 'case_fact', v_body, null);
  else
    select * into v_type from public.nora_case_document_types where entry_id = v_entry.id;
    if not found then
      raise exception 'the proposal has no document link' using errcode = '23514';
    end if;
    select t.entry_id into v_new
    from public.nora_classify_case_document(
      v_type.case_document_id, p_user_id, 'shared', v_type.pack_id,
      v_type.document_type_id, v_type.instance_key,
      v_body - 'case_document_id' - 'pack_id' - 'document_type_id' - 'instance_key',
      null) t;
  end if;

  perform public.nora_withdraw_case_entry(v_entry.id, p_user_id);
  return v_new;
end;
$$;

revoke all on function public.nora_case_entries_proposal_guard() from public, anon, authenticated;
revoke all on function public.nora_adopt_case_proposal(uuid, uuid) from public, anon, authenticated;
revoke all on function public.nora_file_case_document(uuid, uuid, uuid, text, text, date, text, text)
  from public, anon, authenticated;

grant execute on function public.nora_adopt_case_proposal(uuid, uuid) to service_role;
grant execute on function public.nora_file_case_document(uuid, uuid, uuid, text, text, date, text, text) to service_role;
