-- Migration date: 2026-12-11

-- NORA ingestion hygiene. Design: docs/nora-ingest-hygiene.md.
--
-- 1. Input hashes. Each derived row (a document's search index, its
--    case-number check, each enrichment pass) records one hash of every
--    input that decided it: the bytes, the settings that mattered and the
--    version of the code (src/lib/ingest/inputHash.ts). A job compares the
--    hash before doing any work, so re-running a stage, re-importing a
--    docket or backfilling touches only rows whose inputs changed. Rows made
--    before this migration have no hash and count as stale once.
--
-- 2. Page signatures. The search index job also stores a MinHash signature
--    per page with text (src/lib/ingest/nearDuplicates.ts). Near-duplicate
--    and attached-copy findings are computed when read, over the documents
--    the reader may see, so they never reveal another side's private
--    documents and never go stale.
--
-- 3. Dropbox sources. The Dropbox content hash of the bytes each document
--    was imported from, kept beside the append-only filing record. An
--    import of a file the side already holds, unchanged, is then answered
--    without downloading it, and a dry run can say what an import would do.
--
-- All three are derived and service-role only; none changes the record.

alter table public.nora_case_document_search_index
  add column if not exists input_hash text;
alter table public.nora_case_document_checks
  add column if not exists input_hash text;
alter table public.nora_case_document_enrichment_index
  add column if not exists input_hash text;

alter table public.nora_case_document_search_index
  drop constraint if exists nora_case_document_search_index_input_hash;
alter table public.nora_case_document_search_index
  add constraint nora_case_document_search_index_input_hash
    check (input_hash is null or input_hash ~ '^[0-9a-f]{64}$');
alter table public.nora_case_document_checks
  drop constraint if exists nora_case_document_checks_input_hash;
alter table public.nora_case_document_checks
  add constraint nora_case_document_checks_input_hash
    check (input_hash is null or input_hash ~ '^[0-9a-f]{64}$');
alter table public.nora_case_document_enrichment_index
  drop constraint if exists nora_case_document_enrichment_index_input_hash;
alter table public.nora_case_document_enrichment_index
  add constraint nora_case_document_enrichment_index_input_hash
    check (input_hash is null or input_hash ~ '^[0-9a-f]{64}$');

-- ---------------------------------------------------------------------------
-- Page signatures
-- ---------------------------------------------------------------------------

create table if not exists public.nora_case_document_signatures (
  case_document_id uuid primary key
    references public.nora_case_documents(id) on delete cascade,
  case_id uuid not null,
  content_sha256 text not null,
  method text not null
    constraint nora_case_document_signatures_method_length
      check (char_length(method) between 1 and 80),
  page_count integer not null default 0
    constraint nora_case_document_signatures_page_count check (page_count >= 0),
  -- [{"page": 1, "shingles": 120, "sig": [64 unsigned 32-bit integers]}, ...]
  -- for the pages with enough text to compare.
  pages jsonb not null default '[]'::jsonb
    constraint nora_case_document_signatures_pages_array
      check (jsonb_typeof(pages) = 'array'),
  signed_at timestamptz not null default now()
);

create index if not exists nora_case_document_signatures_case_idx
  on public.nora_case_document_signatures (case_id);

alter table public.nora_case_document_signatures enable row level security;
revoke all on public.nora_case_document_signatures from public, anon, authenticated;
grant select, insert, update, delete on public.nora_case_document_signatures to service_role;

-- The signatures of the live documents a reader may see: the same rule as
-- the document list (nora_case_documents_for).
create or replace function public.nora_case_document_signatures_for(
  p_case_id uuid,
  p_user_id uuid
)
returns table (
  case_document_id uuid,
  content_sha256 text,
  method text,
  page_count integer,
  pages jsonb
)
language sql
stable
set search_path = public
as $$
  select s.case_document_id, d.content_sha256, s.method, s.page_count, s.pages
  from public.nora_case_documents_for(p_case_id, p_user_id) d
  join public.nora_case_document_signatures s
    on s.case_document_id = d.id and s.content_sha256 = d.content_sha256
  where d.withdrawn_at is null;
$$;

revoke all on function public.nora_case_document_signatures_for(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.nora_case_document_signatures_for(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Dropbox sources
-- ---------------------------------------------------------------------------

create table if not exists public.nora_case_document_sources (
  case_document_id uuid primary key
    references public.nora_case_documents(id) on delete cascade,
  case_id uuid not null,
  side_id uuid not null,
  -- Dropbox's own content hash (SHA-256 over 4 MiB block digests), checked
  -- against the bytes when they were downloaded.
  dropbox_content_hash text not null
    constraint nora_case_document_sources_hash_format
      check (dropbox_content_hash ~ '^[0-9a-f]{64}$'),
  recorded_at timestamptz not null default now()
);

create index if not exists nora_case_document_sources_side_idx
  on public.nora_case_document_sources (case_id, side_id, dropbox_content_hash);

alter table public.nora_case_document_sources enable row level security;
revoke all on public.nora_case_document_sources from public, anon, authenticated;
grant select, insert, update, delete on public.nora_case_document_sources to service_role;

-- A source row belongs to its document's own case and side.
create or replace function public.nora_case_document_sources_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not exists (
    select 1 from public.nora_case_documents d
    where d.id = new.case_document_id
      and d.case_id = new.case_id
      and d.side_id = new.side_id
      and d.source = 'dropbox'
  ) then
    raise exception 'a Dropbox source must match its Dropbox case document'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.nora_case_document_sources_guard() from public, anon, authenticated;

drop trigger if exists nora_case_document_sources_guard on public.nora_case_document_sources;
create trigger nora_case_document_sources_guard
  before insert or update on public.nora_case_document_sources
  for each row execute function public.nora_case_document_sources_guard();
