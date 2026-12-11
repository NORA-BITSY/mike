-- Migration date: 2026-12-11

-- NORA: quote-checked enrichment of case passages, and the rows a per-case
-- JSONL export reads (docs/nora-case-enrichment.md).
--
-- An enrichment item is one finding (a person, court, date, case number,
-- citation, statute, document type or key fact) in one search passage. It
-- carries the exact quote it rests on and where in the passage the quote
-- starts. A trigger refuses any item whose quote is not the passage's text
-- at that offset, so no path can store an unquoted finding. Items hang off
-- their passage: when a document is indexed again its passages are
-- replaced and its items go with them, until enrichment runs again.
--
-- Service-role only. Readers reach items through nora_case_enrichment_for,
-- which applies the same rule as nora_search_case_passages. The export
-- functions keep to shared documents, plus the reader's own side's private
-- documents only when the reader opts in; never another side's.

create table if not exists public.nora_case_enrichment_items (
  id bigint generated always as identity primary key,
  case_id uuid not null,
  case_document_id uuid not null
    references public.nora_case_documents(id) on delete cascade,
  passage_id bigint not null
    references public.nora_case_document_passages(id) on delete cascade,
  page integer not null,
  kind text not null
    constraint nora_case_enrichment_items_kind
      check (kind in ('person', 'court', 'date', 'case_number', 'citation', 'statute', 'document_type', 'key_fact')),
  value text not null
    constraint nora_case_enrichment_items_value check (char_length(value) between 1 and 500),
  detail jsonb not null default '{}'::jsonb,
  quote text not null
    constraint nora_case_enrichment_items_quote check (char_length(quote) between 1 and 1000),
  quote_start integer not null
    constraint nora_case_enrichment_items_quote_start check (quote_start >= 0),
  source text not null
    constraint nora_case_enrichment_items_source check (source in ('rules', 'model')),
  method text not null
    constraint nora_case_enrichment_items_method check (char_length(method) between 1 and 80),
  model text,
  created_at timestamptz not null default now()
);

create index if not exists nora_case_enrichment_items_case_idx
  on public.nora_case_enrichment_items (case_id, case_document_id);
create index if not exists nora_case_enrichment_items_passage_idx
  on public.nora_case_enrichment_items (passage_id);

-- The quote check, in the database. The item takes its case, document and
-- page from its passage, so they cannot disagree.
create or replace function public.nora_case_enrichment_items_check_quote()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_passage record;
begin
  select case_id, case_document_id, page_start, body into v_passage
  from public.nora_case_document_passages where id = new.passage_id;
  if not found then
    raise exception 'enrichment passage not found' using errcode = '23503';
  end if;
  if v_passage.case_document_id <> new.case_document_id then
    raise exception 'enrichment item names another document than its passage' using errcode = '23514';
  end if;
  if substr(v_passage.body, new.quote_start + 1, char_length(new.quote)) is distinct from new.quote then
    raise exception 'enrichment quote is not in its passage' using errcode = '23514';
  end if;
  new.case_id := v_passage.case_id;
  new.page := v_passage.page_start;
  return new;
end;
$$;

drop trigger if exists nora_case_enrichment_items_check_quote on public.nora_case_enrichment_items;
create trigger nora_case_enrichment_items_check_quote
  before insert or update on public.nora_case_enrichment_items
  for each row execute function public.nora_case_enrichment_items_check_quote();

alter table public.nora_case_enrichment_items enable row level security;
revoke all on public.nora_case_enrichment_items from public, anon, authenticated;
grant select, insert, update, delete on public.nora_case_enrichment_items to service_role;
revoke all on function public.nora_case_enrichment_items_check_quote() from public, anon, authenticated;

-- One row per document and pass: what was enriched, from which bytes, and
-- how many findings were kept and refused.
create table if not exists public.nora_case_document_enrichment_index (
  case_document_id uuid not null
    references public.nora_case_documents(id) on delete cascade,
  source text not null
    constraint nora_case_document_enrichment_index_source check (source in ('rules', 'model')),
  case_id uuid not null,
  content_sha256 text not null,
  version text not null,
  model text,
  accepted integer not null default 0,
  rejected integer not null default 0,
  enriched_at timestamptz not null default now(),
  primary key (case_document_id, source)
);

create index if not exists nora_case_document_enrichment_index_case_idx
  on public.nora_case_document_enrichment_index (case_id);

alter table public.nora_case_document_enrichment_index enable row level security;
revoke all on public.nora_case_document_enrichment_index from public, anon, authenticated;
grant select, insert, update, delete on public.nora_case_document_enrichment_index to service_role;

-- New passages make old findings stale: replacing a document's passages
-- drops its items (by cascade) and its enrichment index rows (here), so the
-- next enrichment run does the work again instead of skipping it.
create or replace function public.nora_case_passages_drop_enrichment_index()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  delete from public.nora_case_document_enrichment_index e
  using (select distinct case_document_id from gone) g
  where e.case_document_id = g.case_document_id;
  return null;
end;
$$;

drop trigger if exists nora_case_passages_drop_enrichment_index on public.nora_case_document_passages;
create trigger nora_case_passages_drop_enrichment_index
  after delete on public.nora_case_document_passages
  referencing old table as gone
  for each statement execute function public.nora_case_passages_drop_enrichment_index();
revoke all on function public.nora_case_passages_drop_enrichment_index() from public, anon, authenticated;

-- Replace one document's items from one pass. p_items is a JSON array of
-- {passage_id, kind, value, detail?, quote, quote_start, method}. Items
-- whose passage is not this document's, or whose quote is not in it, are
-- left out and counted with p_rejected (what the caller already refused).
-- Returns the number kept.
create or replace function public.nora_replace_case_document_enrichment(
  p_case_document_id uuid,
  p_source text,
  p_content_sha256 text,
  p_version text,
  p_model text,
  p_rejected integer,
  p_items jsonb
)
returns integer
language plpgsql
set search_path = public
as $$
declare
  v_case_id uuid;
  v_total integer;
  v_count integer;
begin
  select case_id into v_case_id
  from public.nora_case_documents where id = p_case_document_id;
  if v_case_id is null then
    raise exception 'case document not found' using errcode = '23503';
  end if;

  delete from public.nora_case_enrichment_items
  where case_document_id = p_case_document_id and source = p_source;

  select count(*) into v_total from jsonb_array_elements(coalesce(p_items, '[]'::jsonb));

  insert into public.nora_case_enrichment_items
    (case_id, case_document_id, passage_id, page, kind, value, detail, quote, quote_start, source, method, model)
  select v_case_id, p_case_document_id, p.id, p.page_start,
         i->>'kind', i->>'value', coalesce(i->'detail', '{}'::jsonb),
         i->>'quote', (i->>'quote_start')::integer, p_source, i->>'method',
         case when p_source = 'model' then p_model end
  from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) as t(i)
  join public.nora_case_document_passages p
    on p.id = (i->>'passage_id')::bigint
   and p.case_document_id = p_case_document_id
  where i->>'kind' in ('person', 'court', 'date', 'case_number', 'citation', 'statute', 'document_type', 'key_fact')
    and char_length(coalesce(i->>'value', '')) between 1 and 500
    and char_length(coalesce(i->>'quote', '')) between 1 and 1000
    and (i->>'quote_start')::integer >= 0
    and substr(p.body, (i->>'quote_start')::integer + 1, char_length(i->>'quote')) = i->>'quote';
  get diagnostics v_count = row_count;

  insert into public.nora_case_document_enrichment_index
    (case_document_id, source, case_id, content_sha256, version, model, accepted, rejected, enriched_at)
  values (p_case_document_id, p_source, v_case_id, p_content_sha256, p_version, p_model,
          v_count, coalesce(p_rejected, 0) + (v_total - v_count), now())
  on conflict (case_document_id, source) do update
    set case_id = excluded.case_id,
        content_sha256 = excluded.content_sha256,
        version = excluded.version,
        model = excluded.model,
        accepted = excluded.accepted,
        rejected = excluded.rejected,
        enriched_at = excluded.enriched_at;
  return v_count;
end;
$$;

-- The documents one reader may see on one case: the rule of
-- nora_case_documents_for and nora_search_case_passages. With p_shared_only,
-- only shared documents, whichever side filed them.
create or replace function public.nora_case_visible_documents(
  p_case_id uuid,
  p_user_id uuid,
  p_shared_only boolean
)
returns table (id uuid)
language sql
stable
set search_path = public
as $$
  select cd.id
  from public.nora_case_documents cd
  join public.nora_case_members m
    on m.case_id = cd.case_id
   and m.user_id = p_user_id
   and m.removed_at is null
  where cd.case_id = p_case_id
    and cd.withdrawn_at is null
    and (cd.visibility = 'shared' or (not coalesce(p_shared_only, true) and cd.side_id = m.side_id))
    and not exists (
      select 1 from public.nora_case_documents part
      where part.case_id = cd.case_id
        and part.source = 'split'
        and part.withdrawn_at is null
        and part.source_ref like cd.id::text || '#pages=%'
    );
$$;

-- Enrichment items one reader may see.
create or replace function public.nora_case_enrichment_for(
  p_case_id uuid,
  p_user_id uuid,
  p_shared_only boolean
)
returns table (
  id bigint,
  case_document_id uuid,
  passage_id bigint,
  page integer,
  kind text,
  value text,
  detail jsonb,
  quote text,
  quote_start integer,
  source text,
  method text,
  model text
)
language sql
stable
set search_path = public
as $$
  select i.id, i.case_document_id, i.passage_id, i.page, i.kind, i.value, i.detail,
         i.quote, i.quote_start, i.source, i.method, i.model
  from public.nora_case_enrichment_items i
  join public.nora_case_visible_documents(p_case_id, p_user_id, p_shared_only) v
    on v.id = i.case_document_id
  where i.case_id = p_case_id
  order by i.case_document_id, i.page, i.quote_start, i.id;
$$;

-- For the export: the documents one reader may export, and their passages.
-- Shared documents always; the reader's own side's private documents only
-- when p_include_own_private is true (the person ticks it at export time).
-- Another side's private documents never.
create or replace function public.nora_case_export_documents(
  p_case_id uuid,
  p_user_id uuid,
  p_include_own_private boolean
)
returns table (
  id uuid,
  title text,
  filed_on date,
  side_id uuid,
  visibility text,
  content_sha256 text
)
language sql
stable
set search_path = public
as $$
  select cd.id, cd.title, cd.filed_on, cd.side_id, cd.visibility::text, cd.content_sha256
  from public.nora_case_documents cd
  join public.nora_case_visible_documents(p_case_id, p_user_id, not coalesce(p_include_own_private, false)) v
    on v.id = cd.id
  order by cd.id;
$$;

create or replace function public.nora_case_export_passages(
  p_case_id uuid,
  p_user_id uuid,
  p_include_own_private boolean
)
returns table (
  id bigint,
  case_document_id uuid,
  page_start integer,
  page_end integer,
  passage_index integer,
  body text
)
language sql
stable
set search_path = public
as $$
  select p.id, p.case_document_id, p.page_start, p.page_end, p.passage_index, p.body
  from public.nora_case_document_passages p
  join public.nora_case_visible_documents(p_case_id, p_user_id, not coalesce(p_include_own_private, false)) v
    on v.id = p.case_document_id
  where p.case_id = p_case_id
  order by p.id;
$$;

revoke all on function public.nora_replace_case_document_enrichment(uuid, text, text, text, text, integer, jsonb) from public, anon, authenticated;
revoke all on function public.nora_case_visible_documents(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.nora_case_enrichment_for(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.nora_case_export_documents(uuid, uuid, boolean) from public, anon, authenticated;
revoke all on function public.nora_case_export_passages(uuid, uuid, boolean) from public, anon, authenticated;
grant execute on function public.nora_replace_case_document_enrichment(uuid, text, text, text, text, integer, jsonb) to service_role;
grant execute on function public.nora_case_visible_documents(uuid, uuid, boolean) to service_role;
grant execute on function public.nora_case_enrichment_for(uuid, uuid, boolean) to service_role;
grant execute on function public.nora_case_export_documents(uuid, uuid, boolean) to service_role;
grant execute on function public.nora_case_export_passages(uuid, uuid, boolean) to service_role;
