-- Migration date: 2026-12-10

-- NORA shared case workspace, phase 1: documents on a case.
--
-- A case document follows the same rule as a record entry: it is filed by
-- one side, and it is either 'shared' (every side on the case can open it) or
-- 'side' (only the filing side can). See docs/cases.md.
--
-- The file itself is an ordinary row in public.documents, so the existing
-- upload worker, OCR step, PDF rendition and text index all apply to it. What
-- is different is who owns it. A document in a project is readable by the
-- whole project, and a personal document by its uploader, through every
-- generic document route. Neither fits a case, so filing a document hands it
-- to the case:
--
--   * nora_file_case_document takes a ready document the caller uploaded
--     and has not put in a project or workflow, and makes it case-owned:
--     user_id, org_id and folders go null and library_kind becomes
--     'case_file'. No generic route grants access to such a row (no project,
--     no workflow, no creator, no organization), so the only way to it is the
--     case, through nora_case_documents_for.
--   * the filed file cannot be replaced, re-pointed or deleted while its case
--     exists. A correction is a new filing; a mistake is withdrawn, and the
--     withdrawal stays on the record, exactly like an entry.

-- ---------------------------------------------------------------------------
-- documents: a fourth kind
-- ---------------------------------------------------------------------------

alter table public.documents
  drop constraint if exists documents_library_kind_check;

alter table public.documents
  add constraint documents_library_kind_check
  check (library_kind in ('file', 'template', 'workflow_asset', 'case_file'));

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------

create table if not exists public.nora_case_documents (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null,
  side_id uuid not null,
  -- restrict: a filed document is not deleted out from under the record.
  document_id uuid not null
    references public.documents(id) on delete restrict,
  added_by uuid references auth.users(id) on delete set null,
  visibility text not null
    constraint nora_case_documents_visibility_check
      check (visibility in ('shared', 'side')),
  title text not null
    constraint nora_case_documents_title_length
      check (char_length(btrim(title)) between 1 and 300),
  -- The date the document says it was filed or made, when known. Not the
  -- date it was added here, which is created_at.
  filed_on date,
  source text not null
    constraint nora_case_documents_source_check
      check (source in ('upload', 'dropbox')),
  -- Where it came from, for provenance: a Dropbox file id ("id:..."), never
  -- a link that grants access.
  source_ref text
    constraint nora_case_documents_source_ref_length
      check (source_ref is null or char_length(source_ref) <= 512),
  -- SHA-256 of the bytes as filed, copied from the document's version so the
  -- record keeps it even if the version row is ever reworked.
  content_sha256 text not null
    constraint nora_case_documents_sha256_format
      check (content_sha256 ~ '^[0-9a-f]{64}$'),
  withdrawn_at timestamptz,
  withdrawn_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint nora_case_documents_document_unique unique (document_id),
  constraint nora_case_documents_side_fk
    foreign key (case_id, side_id)
    references public.nora_case_sides(case_id, id) on delete cascade,
  constraint nora_case_documents_case_fk
    foreign key (case_id) references public.nora_cases(id) on delete cascade
);

create index if not exists idx_nora_case_documents_case
  on public.nora_case_documents(case_id, created_at, id);
create index if not exists idx_nora_case_documents_added_by
  on public.nora_case_documents(added_by) where added_by is not null;
create index if not exists idx_nora_case_documents_withdrawn_by
  on public.nora_case_documents(withdrawn_by) where withdrawn_by is not null;
-- One side files the same bytes once (an import that is run twice, or the
-- same PDF uploaded and imported). Another side may file the same bytes:
-- that two sides hold the same document is itself a fact on the record.
create unique index if not exists nora_case_documents_side_sha256
  on public.nora_case_documents(case_id, side_id, content_sha256)
  where withdrawn_at is null;

alter table public.nora_case_documents enable row level security;
revoke all on public.nora_case_documents from public, anon, authenticated;
grant all on public.nora_case_documents to service_role;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

-- Filed documents: written under the filer's own side, for a case-owned
-- document; append-only except a one-time withdrawal.
create or replace function public.nora_case_documents_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_doc public.documents%rowtype;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.nora_cases where id = old.case_id) then
      return old;
    end if;
    raise exception 'a filed document cannot be deleted; withdraw it instead'
      using errcode = '23514';
  end if;

  if tg_op = 'INSERT' then
    if new.added_by is null or not exists (
      select 1 from public.nora_case_members m
      where m.case_id = new.case_id
        and m.side_id = new.side_id
        and m.user_id = new.added_by
        and m.removed_at is null
    ) then
      raise exception 'a document is filed by a current member of its side'
        using errcode = '42501';
    end if;
    if new.withdrawn_at is not null or new.withdrawn_by is not null then
      raise exception 'a document cannot be filed already withdrawn'
        using errcode = '23514';
    end if;
    select * into v_doc from public.documents where id = new.document_id;
    if not found
       or v_doc.library_kind <> 'case_file'
       or v_doc.user_id is not null
       or v_doc.org_id is not null
       or v_doc.project_id is not null
       or v_doc.workflow_id is not null then
      raise exception 'only a case-owned document can be filed'
        using errcode = '23514';
    end if;
    return new;
  end if;

  if new.id is distinct from old.id
     or new.case_id is distinct from old.case_id
     or new.side_id is distinct from old.side_id
     or new.document_id is distinct from old.document_id
     or new.visibility is distinct from old.visibility
     or new.title is distinct from old.title
     or new.filed_on is distinct from old.filed_on
     or new.source is distinct from old.source
     or new.source_ref is distinct from old.source_ref
     or new.content_sha256 is distinct from old.content_sha256
     or new.created_at is distinct from old.created_at
     or (new.added_by is distinct from old.added_by
         and new.added_by is not null) then
    raise exception 'a filed document cannot be edited; file a new one instead'
      using errcode = '23514';
  end if;
  if old.withdrawn_at is not null
     and new.withdrawn_at is distinct from old.withdrawn_at then
    raise exception 'a withdrawal cannot be changed or undone'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists nora_case_documents_guard on public.nora_case_documents;
create trigger nora_case_documents_guard
  before insert or update or delete on public.nora_case_documents
  for each row execute procedure public.nora_case_documents_guard();

-- A case-owned document stays case-owned, and once filed its bytes are
-- fixed. Generic code paths cannot reach these rows (no access rule grants
-- them), so this is the second lock, for a missed filter or a future job.
create or replace function public.nora_case_file_document_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.library_kind <> 'case_file' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    if exists (
      select 1 from public.nora_case_documents cd
      join public.nora_cases c on c.id = cd.case_id
      where cd.document_id = old.id
    ) then
      raise exception 'a filed case document cannot be deleted'
        using errcode = '23514';
    end if;
    return old;
  end if;
  if new.library_kind is distinct from old.library_kind
     or new.project_id is not null
     or new.workflow_id is not null
     or (new.user_id is not null and new.user_id is distinct from old.user_id)
     or (new.org_id is not null and new.org_id is distinct from old.org_id) then
    raise exception 'a case document cannot be moved out of its case'
      using errcode = '23514';
  end if;
  if new.current_version_id is distinct from old.current_version_id
     and exists (select 1 from public.nora_case_documents where document_id = old.id) then
    raise exception 'a filed case document cannot change version'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists nora_case_file_document_guard on public.documents;
create trigger nora_case_file_document_guard
  before update or delete on public.documents
  for each row execute procedure public.nora_case_file_document_guard();

-- The filed bytes: no new version, no swapped storage object, no soft
-- delete. A searchable rendition (pdf_storage_path) may still be added or
-- rebuilt, because it is derived from the bytes and does not replace them.
create or replace function public.nora_case_file_version_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_document_id uuid := case when tg_op = 'INSERT' then new.document_id else old.document_id end;
begin
  if not exists (
    select 1 from public.nora_case_documents where document_id = v_document_id
  ) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    if exists (
      select 1 from public.nora_case_documents cd
      join public.nora_cases c on c.id = cd.case_id
      where cd.document_id = old.document_id
    ) then
      raise exception 'the version of a filed case document cannot be deleted'
        using errcode = '23514';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    raise exception 'a filed case document cannot take a new version'
      using errcode = '23514';
  end if;
  if new.document_id is distinct from old.document_id
     or new.storage_path is distinct from old.storage_path
     or new.content_sha256 is distinct from old.content_sha256
     or new.file_type is distinct from old.file_type
     or new.deleted_at is distinct from old.deleted_at then
    raise exception 'the bytes of a filed case document cannot change'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists nora_case_file_version_guard on public.document_versions;
create trigger nora_case_file_version_guard
  before insert or update or delete on public.document_versions
  for each row execute procedure public.nora_case_file_version_guard();

-- ---------------------------------------------------------------------------
-- Operations
-- ---------------------------------------------------------------------------

-- File a document the caller uploaded (or that an import made for them) on
-- the case, under the caller's own side. Takes ownership of the document.
-- p_source 'upload' expects one of the caller's personal library files;
-- 'dropbox' expects a 'case_file' row the import wrote for the caller.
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

  select * into v_doc from public.documents where id = p_document_id for update;
  if not found
     or v_doc.user_id is distinct from p_user_id
     or v_doc.project_id is not null
     or v_doc.workflow_id is not null
     or v_doc.archived_at is not null
     or v_doc.library_kind <> (case when p_source = 'dropbox' then 'case_file' else 'file' end) then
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

-- THE read path for a case's documents: shared ones, plus the reader's own
-- side's. A removed member reads nothing. Carries the file facts a grid needs
-- so callers never read public.documents for a case file by id alone.
create or replace function public.nora_case_documents_for(
  p_case_id uuid,
  p_user_id uuid
)
returns table (
  id uuid,
  case_id uuid,
  side_id uuid,
  document_id uuid,
  added_by uuid,
  visibility text,
  title text,
  filed_on date,
  source text,
  source_ref text,
  content_sha256 text,
  withdrawn_at timestamptz,
  withdrawn_by uuid,
  created_at timestamptz,
  version_id uuid,
  filename text,
  file_type text,
  size_bytes integer,
  page_count integer,
  textless_page_count integer,
  storage_path text,
  pdf_storage_path text
)
language sql
stable
set search_path = public
as $$
  select cd.id, cd.case_id, cd.side_id, cd.document_id, cd.added_by,
         cd.visibility, cd.title, cd.filed_on, cd.source, cd.source_ref,
         cd.content_sha256, cd.withdrawn_at, cd.withdrawn_by, cd.created_at,
         v.id, v.filename, v.file_type, v.size_bytes, v.page_count,
         v.textless_page_count, v.storage_path, v.pdf_storage_path
  from public.nora_case_documents cd
  join public.nora_case_members m
    on m.case_id = cd.case_id
   and m.user_id = p_user_id
   and m.removed_at is null
  join public.documents d on d.id = cd.document_id
  left join public.document_versions v on v.id = d.current_version_id
  where cd.case_id = p_case_id
    and (cd.visibility = 'shared' or cd.side_id = m.side_id)
  order by cd.filed_on nulls last, cd.created_at, cd.id;
$$;

create or replace function public.nora_withdraw_case_document(
  p_case_document_id uuid,
  p_user_id uuid
)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_filed public.nora_case_documents%rowtype;
begin
  select * into v_filed
  from public.nora_case_documents where id = p_case_document_id for update;
  if not found or not exists (
    select 1 from public.nora_case_members m
    where m.case_id = v_filed.case_id
      and m.side_id = v_filed.side_id
      and m.user_id = p_user_id
      and m.removed_at is null
  ) then
    raise exception 'no such document on your side' using errcode = '42501';
  end if;
  if v_filed.withdrawn_at is not null then
    raise exception 'the document is already withdrawn' using errcode = '55000';
  end if;
  update public.nora_case_documents
  set withdrawn_at = now(), withdrawn_by = p_user_id
  where id = p_case_document_id;
  update public.nora_cases set updated_at = now() where id = v_filed.case_id;
end;
$$;

revoke all on function public.nora_case_documents_guard()
  from public, anon, authenticated;
revoke all on function public.nora_case_file_document_guard()
  from public, anon, authenticated;
revoke all on function public.nora_case_file_version_guard()
  from public, anon, authenticated;
revoke all on function public.nora_file_case_document(uuid, uuid, uuid, text, text, date, text, text)
  from public, anon, authenticated;
revoke all on function public.nora_case_documents_for(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.nora_withdraw_case_document(uuid, uuid)
  from public, anon, authenticated;

grant execute on function public.nora_file_case_document(uuid, uuid, uuid, text, text, date, text, text) to service_role;
grant execute on function public.nora_case_documents_for(uuid, uuid) to service_role;
grant execute on function public.nora_withdraw_case_document(uuid, uuid) to service_role;
