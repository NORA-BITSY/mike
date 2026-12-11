-- Behavioural proof for backend/migrations/20261211_03_nora_case_enrichment.sql.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-enrichment.isolation.sql
--
-- One transaction, rolled back. Reaching "nora-case-enrichment.isolation: ok"
-- means every expectation held.
--
-- The cast (as in the search proof): a father and a caseworker on one case,
-- and an outsider with a case of their own. Every document carries the same
-- text and the same finding, so a leak of findings or of export rows across
-- cases or sides would show up by title.

begin;

create function pg_temp.expect(p_ok boolean, p_what text)
returns void language plpgsql as $$
begin
  if p_ok is not true then
    raise exception 'EXPECTATION FAILED (%)', p_what;
  end if;
end;
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000f1', 'father@example.test'),
  ('00000000-0000-4000-8000-0000000000a1', 'worker@example.test'),
  ('00000000-0000-4000-8000-0000000000c1', 'outsider@example.test');

create temporary table t (k text primary key, v uuid) on commit drop;
grant all on t to service_role;

set local role service_role;

create function pg_temp.v(p_key text) returns uuid language sql as $$
  select v from t where k = p_key;
$$;

create function pg_temp.upload(p_user uuid, p_name text, p_kind text default 'file')
returns uuid language plpgsql as $$
declare
  v_doc uuid := gen_random_uuid();
  v_ver uuid := gen_random_uuid();
begin
  insert into public.documents (id, user_id, status, library_kind)
  values (v_doc, p_user, 'processing', p_kind);
  insert into public.document_versions
    (id, document_id, storage_path, source, version_number, filename, file_type, content_sha256)
  values
    (v_ver, v_doc, 'documents/' || p_user || '/' || v_doc || '/' || p_name, 'upload', 1,
     p_name, 'pdf', encode(sha256(convert_to(p_name, 'utf8')), 'hex'));
  update public.documents set current_version_id = v_ver, status = 'ready' where id = v_doc;
  return v_doc;
end;
$$;

-- The same unit vector for everything: meaning ranks every passage alike.
create function pg_temp.vec() returns jsonb language sql as $$
  select to_jsonb(array(select case when g = 1 then 1.0 else 0.0 end from generate_series(1, 384) g));
$$;

create function pg_temp.vec_text() returns text language sql as $$
  select '[' || array_to_string(array(select case when g = 1 then '1' else '0' end from generate_series(1, 384) g), ',') || ']';
$$;

create function pg_temp.index(p_case_document uuid, p_text text) returns integer language sql as $$
  select public.nora_replace_case_document_passages(
    p_case_document,
    (select content_sha256 from public.nora_case_documents where id = p_case_document),
    'indexed', 'test-model', null,
    jsonb_build_array(
      jsonb_build_object('page_start', 1, 'page_end', 1, 'body', p_text, 'embedding', pg_temp.vec()),
      jsonb_build_object('page_start', 3, 'page_end', 3, 'body', p_text || ' on page three', 'embedding', pg_temp.vec())));
$$;

-- What a reader finds, as a sorted array of document titles.
create function pg_temp.found(p_case uuid, p_user uuid, p_query text, p_meaning boolean)
returns text[] language sql as $$
  select coalesce(array_agg(distinct title order by title), '{}')
  from public.nora_search_case_passages(
    p_case, p_user, p_query,
    case when p_meaning then pg_temp.vec_text() end,
    case when p_meaning then 'test-model' end, 50);
$$;

-- 1. Two cases. The father's case has two sides; the outsider has their own.
insert into t values ('case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000000f1', 'In re A.Q.E.', 'us-wi', '2099JC000123', 'parent', 'Father', 'party'));
select public.nora_accept_case_invitation(
  public.nora_invite_to_case(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    'worker@example.test', 'staff', false, null, 'agency', 'Department'),
  '00000000-0000-4000-8000-0000000000a1', 'worker@example.test');
insert into t values ('other_case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000000c1', 'In re Z.Z.Z.', 'us-wi', '2099JC000999', 'parent', 'Mother', 'party'));

insert into t values
  ('shared', public.nora_file_case_document(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'order.pdf'), 'shared', 'Visitation order', null, 'upload', null)),
  ('private', public.nora_file_case_document(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'notes.pdf'), 'side', 'Father notes', null, 'upload', null)),
  ('agency_private', public.nora_file_case_document(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000a1', 'memo.pdf'), 'side', 'Agency memo', null, 'upload', null)),
  ('withdrawn', public.nora_file_case_document(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'old.pdf'), 'shared', 'Withdrawn filing', null, 'upload', null)),
  ('bundle', public.nora_file_case_document(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'packet.pdf'), 'shared', 'Packet', null, 'upload', null)),
  ('foreign', public.nora_file_case_document(pg_temp.v('other_case'), '00000000-0000-4000-8000-0000000000c1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000c1', 'foreign.pdf'), 'shared', 'Foreign case filing', null, 'upload', null));
insert into t values ('part', public.nora_file_case_document(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
  pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'packet p1.pdf', 'case_file'), 'shared', 'Packet (pages 1-2)', null,
  'split', pg_temp.v('bundle') || '#pages=1-2'));

select pg_temp.index(pg_temp.v(k), 'The court ordered supervised visitation every week.')
from unnest(array['shared', 'private', 'agency_private', 'withdrawn', 'bundle', 'part', 'foreign']) k;

-- Every document gets the same finding on each of its passages.
create function pg_temp.enrich(p_case_document uuid) returns integer language sql as $$
  select public.nora_replace_case_document_enrichment(
    p_case_document, 'rules',
    (select content_sha256 from public.nora_case_documents where id = p_case_document),
    'test-rules', null, 0,
    (select jsonb_agg(jsonb_build_object(
       'passage_id', p.id, 'kind', 'key_fact', 'value', 'Visits are supervised',
       'quote', 'supervised visitation', 'quote_start', position('supervised visitation' in p.body) - 1,
       'method', 'test'))
     from public.nora_case_document_passages p where p.case_document_id = p_case_document));
$$;

select pg_temp.expect(pg_temp.enrich(pg_temp.v(k)) = 2, 'enriching ' || k || ' keeps both findings')
from unnest(array['shared', 'private', 'agency_private', 'withdrawn', 'bundle', 'part', 'foreign']) k;
select public.nora_withdraw_case_document(pg_temp.v('withdrawn'), '00000000-0000-4000-8000-0000000000f1');

-- Titles of the documents behind what a reader gets.
create function pg_temp.enriched(p_case uuid, p_user uuid, p_shared_only boolean)
returns text[] language sql as $$
  select coalesce(array_agg(distinct cd.title order by cd.title), '{}')
  from public.nora_case_enrichment_for(p_case, p_user, p_shared_only) e
  join public.nora_case_documents cd on cd.id = e.case_document_id;
$$;
-- An export's documents, passages and findings, as the service reads them.
create function pg_temp.exported(p_case uuid, p_user uuid, p_own_private boolean default false)
returns text[] language sql as $$
  select coalesce(array_agg(distinct cd.title order by cd.title), '{}')
  from (
    select id from public.nora_case_export_documents(p_case, p_user, p_own_private)
    union all
    select case_document_id from public.nora_case_export_passages(p_case, p_user, p_own_private)
    union all
    select case_document_id from public.nora_case_enrichment_for(p_case, p_user, not p_own_private)
  ) x
  join public.nora_case_documents cd on cd.id = x.id;
$$;

-- 2. The quote check holds in the database. ----------------------------------
select pg_temp.expect(
  (select count(*) = 2 and bool_and(case_id = pg_temp.v('case') and page in (1, 3))
   from public.nora_case_enrichment_items where case_document_id = pg_temp.v('shared')),
  'items keep their case and page from their passage');
select pg_temp.expect(
  public.nora_replace_case_document_enrichment(pg_temp.v('shared'), 'rules', 'x', 'v', null, 0, jsonb_build_array(
    jsonb_build_object('passage_id', (select min(id) from public.nora_case_document_passages where case_document_id = pg_temp.v('shared')),
      'kind', 'key_fact', 'value', 'Made up', 'quote', 'unsupervised visitation', 'quote_start', 0, 'method', 't'),
    jsonb_build_object('passage_id', (select min(id) from public.nora_case_document_passages where case_document_id = pg_temp.v('foreign')),
      'kind', 'key_fact', 'value', 'Other case', 'quote', 'The court', 'quote_start', 0, 'method', 't'),
    jsonb_build_object('passage_id', (select min(id) from public.nora_case_document_passages where case_document_id = pg_temp.v('shared')),
      'kind', 'key_fact', 'value', 'Real', 'quote', 'The court', 'quote_start', 0, 'method', 't'))) = 1,
  'the replace function keeps only quotes found in this document''s own passages');
select pg_temp.expect(
  (select rejected = 2 and accepted = 1 from public.nora_case_document_enrichment_index
   where case_document_id = pg_temp.v('shared') and source = 'rules'),
  'refused findings are counted');
do $$
begin
  begin
    insert into public.nora_case_enrichment_items
      (case_id, case_document_id, passage_id, page, kind, value, quote, quote_start, source, method)
    select pg_temp.v('case'), pg_temp.v('shared'), p.id, 1, 'key_fact', 'Forged', 'no such words', 0, 'rules', 't'
    from public.nora_case_document_passages p where p.case_document_id = pg_temp.v('shared') limit 1;
    raise exception 'EXPECTATION FAILED (a direct insert with a false quote was stored)';
  exception when check_violation then null;
  end;
  begin
    update public.nora_case_enrichment_items set quote_start = quote_start + 1
    where case_document_id = pg_temp.v('shared');
    raise exception 'EXPECTATION FAILED (moving a quote off its text was stored)';
  exception when check_violation then null;
  end;
  begin
    insert into public.nora_case_enrichment_items
      (case_id, case_document_id, passage_id, page, kind, value, quote, quote_start, source, method)
    select pg_temp.v('case'), pg_temp.v('shared'), p.id, 1, 'key_fact', 'Cross', 'The court', 0, 'rules', 't'
    from public.nora_case_document_passages p where p.case_document_id = pg_temp.v('foreign') limit 1;
    raise exception 'EXPECTATION FAILED (an item on another document''s passage was stored)';
  exception when check_violation then null;
  end;
end;
$$;
select pg_temp.enrich(pg_temp.v('shared'));
select pg_temp.index(pg_temp.v('private'), 'The court ordered supervised visitation every week.');
select pg_temp.expect(
  (select count(*) = 0 from public.nora_case_enrichment_items where case_document_id = pg_temp.v('private')),
  'indexing again drops the old findings with the old passages');
select pg_temp.expect(
  not exists (select 1 from public.nora_case_document_enrichment_index where case_document_id = pg_temp.v('private')),
  'indexing again marks the document as not enriched');
select pg_temp.enrich(pg_temp.v('private'));

-- 3. Findings: each reader sees only documents they may see. ----------------
select pg_temp.expect(
  pg_temp.enriched(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', false)
    = array['Father notes', 'Packet (pages 1-2)', 'Visitation order'],
  'the father sees findings on shared filings and his own side''s');
select pg_temp.expect(
  pg_temp.enriched(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', false)
    = array['Agency memo', 'Packet (pages 1-2)', 'Visitation order'],
  'the agency never sees findings on the father''s private notes');
select pg_temp.expect(
  pg_temp.enriched(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000c1', false) = '{}'
  and pg_temp.enriched(pg_temp.v('other_case'), '00000000-0000-4000-8000-0000000000f1', false) = '{}',
  'nobody sees findings on a case they are not on');
select pg_temp.expect(
  pg_temp.enriched(pg_temp.v('other_case'), '00000000-0000-4000-8000-0000000000c1', false) = array['Foreign case filing'],
  'the outsider sees their own case''s findings');

-- 4. Export by default: shared documents only; even the reader's own private ones stay out. ---
select pg_temp.expect(
  pg_temp.exported(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1') = array['Packet (pages 1-2)', 'Visitation order'],
  'the father''s export holds shared filings only, not his own private notes');
select pg_temp.expect(
  pg_temp.exported(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1') = array['Packet (pages 1-2)', 'Visitation order'],
  'the agency''s export holds the same shared filings and not its memo');
select pg_temp.expect(
  pg_temp.exported(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000c1') = '{}'
  and pg_temp.exported(pg_temp.v('other_case'), '00000000-0000-4000-8000-0000000000f1') = '{}',
  'an export of a case the reader is not on is empty');
select pg_temp.expect(
  pg_temp.exported(pg_temp.v('other_case'), '00000000-0000-4000-8000-0000000000c1') = array['Foreign case filing'],
  'each case exports only its own documents');

-- 4b. Opting in adds the exporter's own side's private documents, never another side's.
select pg_temp.expect(
  pg_temp.exported(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', true)
    = array['Father notes', 'Packet (pages 1-2)', 'Visitation order'],
  'the father''s opt-in export adds his own private notes and nothing of the agency''s');
select pg_temp.expect(
  pg_temp.exported(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', true)
    = array['Agency memo', 'Packet (pages 1-2)', 'Visitation order'],
  'the agency''s opt-in export adds its own memo and never the father''s notes');
select pg_temp.expect(
  (select bool_and(visibility = 'shared' or side_id = (select side_id from public.nora_case_members
     where case_id = pg_temp.v('case') and user_id = '00000000-0000-4000-8000-0000000000f1'))
   from public.nora_case_export_documents(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', true)),
  'every private document in an opt-in export is the exporter''s own side''s, and is marked private');
select pg_temp.expect(
  pg_temp.exported(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000c1', true) = '{}'
  and pg_temp.exported(pg_temp.v('other_case'), '00000000-0000-4000-8000-0000000000f1', true) = '{}',
  'opting in gives an outsider nothing');

-- 5. A removed member loses findings and export with membership. -------------
update public.nora_case_members set removed_at = now()
where case_id = pg_temp.v('case') and user_id = '00000000-0000-4000-8000-0000000000a1';
select pg_temp.expect(
  pg_temp.enriched(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', false) = '{}'
  and pg_temp.exported(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1') = '{}'
  and pg_temp.exported(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', true) = '{}',
  'a removed member gets nothing, opted in or not');

-- 6. Client roles cannot reach the tables or functions. -----------------------
reset role;
select pg_temp.expect(
  not has_table_privilege(r, 'public.nora_case_enrichment_items', 'select')
  and not has_table_privilege(r, 'public.nora_case_document_enrichment_index', 'select')
  and not has_function_privilege(r, 'public.nora_replace_case_document_enrichment(uuid, text, text, text, text, integer, jsonb)', 'execute')
  and not has_function_privilege(r, 'public.nora_case_visible_documents(uuid, uuid, boolean)', 'execute')
  and not has_function_privilege(r, 'public.nora_case_enrichment_for(uuid, uuid, boolean)', 'execute')
  and not has_function_privilege(r, 'public.nora_case_export_documents(uuid, uuid, boolean)', 'execute')
  and not has_function_privilege(r, 'public.nora_case_export_passages(uuid, uuid, boolean)', 'execute'),
  r || ' cannot read findings or call enrichment and export functions')
from unnest(array['anon', 'authenticated']) r;

select 'nora-case-enrichment.isolation: ok';
rollback;
