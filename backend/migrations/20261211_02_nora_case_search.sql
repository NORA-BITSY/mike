-- Migration date: 2026-12-11

-- NORA: page-cited search over a case's documents (docs/nora-case-search.md).
-- A job (src/modules/cases/cases.search.ts) reads each filed PDF page by
-- page and stores short passages, each with its case, document and page.
-- Keyword matching uses Postgres full text search; when the local embedding
-- model is switched on, each passage also carries a 384-number vector from
-- that model and results are ranked by both (reciprocal rank fusion).
--
-- Passages are derived from the file and can be rebuilt, so a document's
-- passages are replaced, never edited. Service-role only. A reader sees a
-- passage only through nora_search_case_passages, which applies the same
-- rule as nora_case_documents_for: the reader is a current member, and the
-- document is shared or filed by the reader's own side, and not withdrawn.

create extension if not exists vector;

create table if not exists public.nora_case_document_passages (
  id bigint generated always as identity primary key,
  case_id uuid not null,
  case_document_id uuid not null
    references public.nora_case_documents(id) on delete cascade,
  -- 1-based page numbers in the document as filed.
  page_start integer not null
    constraint nora_case_document_passages_page_start check (page_start >= 1),
  page_end integer not null,
  passage_index integer not null,
  body text not null
    constraint nora_case_document_passages_body_length
      check (char_length(body) between 1 and 4000),
  body_tsv tsvector generated always as (to_tsvector('english', body)) stored,
  embedding vector(384),
  -- The model that made the embedding; a query only compares embeddings
  -- from the model it was itself embedded with.
  embedding_model text,
  constraint nora_case_document_passages_pages check (page_end >= page_start),
  constraint nora_case_document_passages_embedding
    check ((embedding is null) = (embedding_model is null)),
  constraint nora_case_document_passages_unique
    unique (case_document_id, passage_index)
);

create index if not exists nora_case_document_passages_case_idx
  on public.nora_case_document_passages (case_id, case_document_id);
create index if not exists nora_case_document_passages_tsv_idx
  on public.nora_case_document_passages using gin (body_tsv);

alter table public.nora_case_document_passages enable row level security;
revoke all on public.nora_case_document_passages from public, anon, authenticated;
grant select, insert, update, delete on public.nora_case_document_passages to service_role;

-- One row per indexed document: what was indexed and how.
create table if not exists public.nora_case_document_search_index (
  case_document_id uuid primary key
    references public.nora_case_documents(id) on delete cascade,
  case_id uuid not null,
  content_sha256 text not null,
  status text not null
    constraint nora_case_document_search_index_status
      check (status in ('indexed', 'no_text', 'failed')),
  passage_count integer not null default 0,
  embedding_model text,
  error_kind text
    constraint nora_case_document_search_index_error_kind
      check (error_kind is null or char_length(error_kind) <= 80),
  indexed_at timestamptz not null default now()
);

create index if not exists nora_case_document_search_index_case_idx
  on public.nora_case_document_search_index (case_id);

alter table public.nora_case_document_search_index enable row level security;
revoke all on public.nora_case_document_search_index from public, anon, authenticated;
grant select, insert, update, delete on public.nora_case_document_search_index to service_role;

-- Replace one document's passages in a single transaction. p_passages is a
-- JSON array of {page_start, page_end, body, embedding?} where embedding is
-- a JSON array of numbers or null.
create or replace function public.nora_replace_case_document_passages(
  p_case_document_id uuid,
  p_content_sha256 text,
  p_status text,
  p_embedding_model text,
  p_error_kind text,
  p_passages jsonb
)
returns integer
language plpgsql
set search_path = public, extensions
as $$
declare
  v_case_id uuid;
  v_count integer;
begin
  select case_id into v_case_id
  from public.nora_case_documents where id = p_case_document_id;
  if v_case_id is null then
    raise exception 'case document not found' using errcode = '23503';
  end if;

  delete from public.nora_case_document_passages
  where case_document_id = p_case_document_id;

  insert into public.nora_case_document_passages
    (case_id, case_document_id, page_start, page_end, passage_index, body,
     embedding, embedding_model)
  select v_case_id, p_case_document_id,
         (p->>'page_start')::integer, (p->>'page_end')::integer,
         (ord - 1)::integer, p->>'body',
         case when jsonb_typeof(p->'embedding') = 'array'
              then (p->>'embedding')::vector end,
         case when jsonb_typeof(p->'embedding') = 'array'
              then p_embedding_model end
  from jsonb_array_elements(coalesce(p_passages, '[]'::jsonb)) with ordinality as t(p, ord);
  get diagnostics v_count = row_count;

  insert into public.nora_case_document_search_index
    (case_document_id, case_id, content_sha256, status, passage_count,
     embedding_model, error_kind, indexed_at)
  values (p_case_document_id, v_case_id, p_content_sha256, p_status, v_count,
          p_embedding_model, p_error_kind, now())
  on conflict (case_document_id) do update
    set content_sha256 = excluded.content_sha256,
        status = excluded.status,
        passage_count = excluded.passage_count,
        embedding_model = excluded.embedding_model,
        error_kind = excluded.error_kind,
        indexed_at = excluded.indexed_at;
  return v_count;
end;
$$;

-- Search one case as one reader. Keyword ranks come from full text search;
-- meaning ranks, when p_embedding is given, from cosine distance to
-- passages embedded by p_embedding_model. The two lists are fused with
-- reciprocal rank fusion (k = 60). A bundle that has been split into parts
-- is left out in favour of its parts, so a page is not found twice.
-- Per-case passage counts are small enough that an exact scan, narrowed by
-- the case index, is used instead of an approximate vector index.
create or replace function public.nora_search_case_passages(
  p_case_id uuid,
  p_user_id uuid,
  p_query text,
  p_embedding text,
  p_embedding_model text,
  p_limit integer
)
returns table (
  passage_id bigint,
  case_document_id uuid,
  title text,
  filed_on date,
  page_start integer,
  page_end integer,
  snippet text,
  keyword_rank integer,
  meaning_rank integer,
  score double precision
)
language sql
stable
set search_path = public, extensions
as $$
  with visible as (
    select cd.id
    from public.nora_case_documents cd
    join public.nora_case_members m
      on m.case_id = cd.case_id
     and m.user_id = p_user_id
     and m.removed_at is null
    where cd.case_id = p_case_id
      and cd.withdrawn_at is null
      and (cd.visibility = 'shared' or cd.side_id = m.side_id)
      and not exists (
        select 1 from public.nora_case_documents part
        where part.case_id = cd.case_id
          and part.source = 'split'
          and part.withdrawn_at is null
          and part.source_ref like cd.id::text || '#pages=%'
      )
  ),
  q as (
    -- tsq: every word (websearch syntax: "phrases", -exclusions). any_tsq:
    -- any of them, used when there is no query embedding, so a question in
    -- plain words still finds passages without the model. With the model,
    -- the keyword list stays strict and meaning covers the loose matches
    -- (measured better on scripts/case-search-eval).
    select websearch_to_tsquery('english', coalesce(p_query, '')) as tsq,
           coalesce(to_tsquery('english', nullif(array_to_string(array(
             select quote_literal(lexeme)
             from unnest(to_tsvector('english', coalesce(p_query, '')))
           ), ' | '), '')), ''::tsquery) as any_tsq,
           case when p_embedding is not null then p_embedding::vector end as qv
  ),
  keyword as (
    select p.id,
           row_number() over (
             order by (p.body_tsv @@ q.tsq) desc,
                      ts_rank_cd(p.body_tsv, q.any_tsq, 32) desc, p.id
           )::integer as rnk
    from public.nora_case_document_passages p
    join visible v on v.id = p.case_document_id
    cross join q
    where p.case_id = p_case_id
      and (p.body_tsv @@ q.tsq or (q.qv is null and p.body_tsv @@ q.any_tsq))
    order by rnk
    limit 100
  ),
  meaning as (
    select p.id,
           row_number() over (order by p.embedding <=> q.qv, p.id)::integer as rnk
    from public.nora_case_document_passages p
    join visible v on v.id = p.case_document_id
    cross join q
    where p.case_id = p_case_id
      and q.qv is not null
      and p.embedding_model = p_embedding_model
      and p.embedding is not null
    order by rnk
    limit 100
  ),
  fused as (
    select coalesce(k.id, mn.id) as id,
           k.rnk as keyword_rank,
           mn.rnk as meaning_rank,
           coalesce(1.0 / (60 + k.rnk), 0) + coalesce(1.0 / (60 + mn.rnk), 0) as score
    from keyword k
    full join meaning mn on mn.id = k.id
  )
  select p.id, p.case_document_id, cd.title, cd.filed_on,
         p.page_start, p.page_end,
         ts_headline('english', p.body, q.any_tsq,
           'MaxWords=40, MinWords=15, MaxFragments=2, FragmentDelimiter=" … ", StartSel=<<, StopSel=>>'),
         f.keyword_rank, f.meaning_rank, f.score::double precision
  from fused f
  join public.nora_case_document_passages p on p.id = f.id
  join public.nora_case_documents cd on cd.id = p.case_document_id
  cross join q
  order by f.score desc, p.id
  limit greatest(1, least(coalesce(p_limit, 20), 50));
$$;

-- Index coverage for one reader: documents they can see, and how many of
-- those are indexed, have no text, failed, or wait.
create or replace function public.nora_case_search_coverage(
  p_case_id uuid,
  p_user_id uuid
)
returns table (
  visible integer,
  indexed integer,
  embedded integer,
  no_text integer,
  failed integer
)
language sql
stable
set search_path = public
as $$
  select count(*)::integer,
         count(*) filter (where i.status = 'indexed' and i.content_sha256 = cd.content_sha256)::integer,
         count(*) filter (where i.status = 'indexed' and i.embedding_model is not null)::integer,
         count(*) filter (where i.status = 'no_text')::integer,
         count(*) filter (where i.status = 'failed')::integer
  from public.nora_case_documents cd
  join public.nora_case_members m
    on m.case_id = cd.case_id
   and m.user_id = p_user_id
   and m.removed_at is null
  left join public.nora_case_document_search_index i on i.case_document_id = cd.id
  where cd.case_id = p_case_id
    and cd.withdrawn_at is null
    and (cd.visibility = 'shared' or cd.side_id = m.side_id);
$$;

revoke all on function public.nora_replace_case_document_passages(uuid, text, text, text, text, jsonb)
  from public, anon, authenticated;
revoke all on function public.nora_search_case_passages(uuid, uuid, text, text, text, integer)
  from public, anon, authenticated;
revoke all on function public.nora_case_search_coverage(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.nora_replace_case_document_passages(uuid, text, text, text, text, jsonb) to service_role;
grant execute on function public.nora_search_case_passages(uuid, uuid, text, text, text, integer) to service_role;
grant execute on function public.nora_case_search_coverage(uuid, uuid) to service_role;
