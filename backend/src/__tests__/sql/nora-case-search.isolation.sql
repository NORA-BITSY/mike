-- Behavioural proof for backend/migrations/20261211_02_nora_case_search.sql.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-search.isolation.sql
--
-- One transaction, rolled back. Reaching "nora-case-search.isolation: ok"
-- means every expectation held.
--
-- The cast: a father and a caseworker on one case, and an outsider who has
-- a case of their own. Every passage below says "visitation", and every
-- embedding is the same vector, so any leak would show up in the results
-- by keywords or by meaning.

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
select public.nora_withdraw_case_document(pg_temp.v('withdrawn'), '00000000-0000-4000-8000-0000000000f1');

-- 2. Passages keep their case, document and page. ----------------------------
select pg_temp.expect(
  (select count(*) = 2 and min(page_start) = 1 and max(page_start) = 3
          and bool_and(case_id = pg_temp.v('case')) and bool_and(embedding_model = 'test-model')
   from public.nora_case_document_passages where case_document_id = pg_temp.v('shared')),
  'each passage keeps its case, page and model');
select pg_temp.expect(
  (select status = 'indexed' and passage_count = 2
   from public.nora_case_document_search_index where case_document_id = pg_temp.v('shared')),
  'the index row records what was stored');
select pg_temp.expect(pg_temp.index(pg_temp.v('shared'), 'Replaced visitation text.') = 2
  and (select count(*) = 2 from public.nora_case_document_passages where case_document_id = pg_temp.v('shared')),
  'indexing again replaces passages instead of adding to them');

-- 3. Each reader finds only what nora_case_documents_for shows them. ----------
select pg_temp.expect(
  pg_temp.found(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'visitation', m)
    = array['Father notes', 'Packet (pages 1-2)', 'Visitation order'],
  'the father finds shared filings and his own side''s, by ' || case when m then 'words and meaning' else 'words' end)
from unnest(array[false, true]) m;
select pg_temp.expect(
  pg_temp.found(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', 'visitation', m)
    = array['Agency memo', 'Packet (pages 1-2)', 'Visitation order'],
  'the agency never finds the father''s private notes, by ' || case when m then 'words and meaning' else 'words' end)
from unnest(array[false, true]) m;
select pg_temp.expect(
  pg_temp.found(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000c1', 'visitation', m) = '{}',
  'an outsider finds nothing on a case they are not on, by ' || case when m then 'words and meaning' else 'words' end)
from unnest(array[false, true]) m;
select pg_temp.expect(
  pg_temp.found(pg_temp.v('other_case'), '00000000-0000-4000-8000-0000000000f1', 'visitation', m) = '{}',
  'the father finds nothing on another user''s case, by ' || case when m then 'words and meaning' else 'words' end)
from unnest(array[false, true]) m;
select pg_temp.expect(
  not ('Foreign case filing' = any(pg_temp.found(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'visitation', true))),
  'another case''s passages are never candidates, even with an identical embedding');
select pg_temp.expect(
  pg_temp.found(pg_temp.v('other_case'), '00000000-0000-4000-8000-0000000000c1', 'visitation', true) = array['Foreign case filing'],
  'the outsider finds their own case''s filing');

-- 4. Withdrawn filings and split bundles drop out; meaning needs the model. --
select pg_temp.expect(
  not ('Withdrawn filing' = any(pg_temp.found(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'visitation', true))),
  'a withdrawn filing is not found');
select pg_temp.expect(
  not ('Packet' = any(pg_temp.found(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'visitation', true))),
  'a bundle that was split is found through its parts only');
select pg_temp.expect(
  (select count(*) = 0 from public.nora_search_case_passages(
     pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'zebra', pg_temp.vec_text(), 'another-model', 50)),
  'embeddings from another model are never compared');
select pg_temp.expect(
  (select count(*) > 0 and bool_and(meaning_rank is not null and keyword_rank is null)
   from public.nora_search_case_passages(
     pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'zebra', pg_temp.vec_text(), 'test-model', 50)),
  'meaning finds passages with none of the query''s words');
select pg_temp.expect(
  (select bool_and(snippet like '%<<visitation>>%' and page_start in (1, 3))
   from public.nora_search_case_passages(
     pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'visitation', null, null, 50)),
  'keyword results mark the matched words and cite their page');

-- 5. Coverage counts only what the reader may see. ---------------------------
select pg_temp.expect(
  (select visible = 4 and indexed = 4 and embedded = 4
   from public.nora_case_search_coverage(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1')),
  'coverage for the agency counts the shared filings, the part, the bundle and its own memo');
select pg_temp.expect(
  (select visible = 0 from public.nora_case_search_coverage(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000c1')),
  'coverage tells an outsider nothing');

-- 6. A removed member loses search with membership. ---------------------------
update public.nora_case_members set removed_at = now()
where case_id = pg_temp.v('case') and user_id = '00000000-0000-4000-8000-0000000000a1';
select pg_temp.expect(
  pg_temp.found(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', 'visitation', true) = '{}',
  'a removed member finds nothing');

-- 7. Client roles cannot reach the tables or functions. -----------------------
reset role;
select pg_temp.expect(
  not has_table_privilege(r, 'public.nora_case_document_passages', 'select')
  and not has_table_privilege(r, 'public.nora_case_document_search_index', 'select')
  and not has_function_privilege(r, 'public.nora_search_case_passages(uuid, uuid, text, text, text, integer)', 'execute')
  and not has_function_privilege(r, 'public.nora_replace_case_document_passages(uuid, text, text, text, text, jsonb)', 'execute')
  and not has_function_privilege(r, 'public.nora_case_search_coverage(uuid, uuid)', 'execute'),
  r || ' cannot read passages or call search')
from unnest(array['anon', 'authenticated']) r;

select 'nora-case-search.isolation: ok';
rollback;
