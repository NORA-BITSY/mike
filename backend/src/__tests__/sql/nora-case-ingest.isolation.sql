-- Behavioural proof for backend/migrations/20261211_10_nora_case_ingest_hygiene.sql.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-ingest.isolation.sql
--
-- One transaction, rolled back. Reaching "nora-case-ingest.isolation: ok"
-- means every expectation held. Made-up people and documents only.
--
-- The cast: a parent and a caseworker on one case, and an outsider with a
-- case of their own. Every document gets a signature, so a leak of another
-- side's private document would show up as a readable signature.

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
  ('00000000-0000-4000-8000-0000000000f1', 'parent@example.test'),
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

create function pg_temp.sign(p_case_document uuid) returns void language sql as $$
  insert into public.nora_case_document_signatures (case_document_id, case_id, content_sha256, method, page_count, pages)
  select id, case_id, content_sha256, 'minhash-test', 1,
         jsonb_build_array(jsonb_build_object('page', 1, 'shingles', 40, 'sig', to_jsonb(array(select g from generate_series(1, 64) g))))
  from public.nora_case_documents where id = p_case_document;
$$;

create function pg_temp.signed(p_case uuid, p_user uuid) returns integer language sql as $$
  select count(*)::integer from public.nora_case_document_signatures_for(p_case, p_user);
$$;

-- 1. A case with two sides, and another case. --------------------------------
insert into t values ('case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000000f1', 'In re Example', 'us-wi', '2099JC000123', 'parent', 'Parent', 'party'));
select public.nora_accept_case_invitation(
  public.nora_invite_to_case(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    'worker@example.test', 'staff', false, null, 'agency', 'Department'),
  '00000000-0000-4000-8000-0000000000a1', 'worker@example.test');
insert into t values ('other_case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000000c1', 'In re Other', 'us-wi', '2099JC000999', 'parent', 'Parent', 'party'));

insert into t values
  ('shared', public.nora_file_case_document(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'order.pdf', 'case_file'), 'shared', 'Order', null, 'dropbox', 'id:aaa')),
  ('private', public.nora_file_case_document(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'notes.pdf'), 'side', 'Parent notes', null, 'upload', null)),
  ('agency_private', public.nora_file_case_document(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000a1', 'memo.pdf'), 'side', 'Agency memo', null, 'upload', null)),
  ('withdrawn', public.nora_file_case_document(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'old.pdf'), 'shared', 'Old filing', null, 'upload', null)),
  ('foreign', public.nora_file_case_document(pg_temp.v('other_case'), '00000000-0000-4000-8000-0000000000c1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000c1', 'foreign.pdf'), 'shared', 'Foreign filing', null, 'upload', null));

select pg_temp.sign(pg_temp.v(k))
from unnest(array['shared', 'private', 'agency_private', 'withdrawn', 'foreign']) k;
select public.nora_withdraw_case_document(pg_temp.v('withdrawn'), '00000000-0000-4000-8000-0000000000f1');

-- 2. Signatures follow the document list's visibility rule. ------------------
select pg_temp.expect(pg_temp.signed(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1') = 2,
  'the parent sees signatures of the shared order and their own notes only');
select pg_temp.expect(
  (select array_agg(case_document_id order by case_document_id) from public.nora_case_document_signatures_for(
     pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1'))
    = (select array_agg(x order by x) from unnest(array[pg_temp.v('shared'), pg_temp.v('agency_private')]) x),
  'the agency never sees the parent''s private signature');
select pg_temp.expect(pg_temp.signed(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000c1') = 0,
  'an outsider sees nothing on a case they are not on');
select pg_temp.expect(pg_temp.signed(pg_temp.v('other_case'), '00000000-0000-4000-8000-0000000000f1') = 0,
  'the parent sees nothing on another user''s case');
select pg_temp.expect(
  not exists (select 1 from public.nora_case_document_signatures_for(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1')
              where case_document_id = pg_temp.v('withdrawn')),
  'a withdrawn document is never compared');

-- A signature made from other bytes than the filing's is not served.
update public.nora_case_document_signatures set content_sha256 = repeat('0', 64)
where case_document_id = pg_temp.v('private');
select pg_temp.expect(pg_temp.signed(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1') = 1,
  'a signature of other bytes is ignored');

-- 3. Input hashes are well-formed or absent. ---------------------------------
do $$
begin
  begin
    insert into public.nora_case_document_checks (case_document_id, case_number_status, engine, input_hash)
    values ((select v from t where k = 'shared'), 'matched', 'text_layer', 'not-a-hash');
    raise exception 'EXPECTATION FAILED (a malformed input hash is refused)';
  exception when check_violation then null;
  end;
end;
$$;
insert into public.nora_case_document_checks (case_document_id, case_number_status, engine, input_hash)
values (pg_temp.v('shared'), 'matched', 'text_layer', repeat('a', 64));
select pg_temp.expect(
  (select input_hash = repeat('a', 64) from public.nora_case_document_checks where case_document_id = pg_temp.v('shared')),
  'a check keeps its input hash');

-- 4. A Dropbox source must match its own Dropbox filing. ---------------------
insert into public.nora_case_document_sources (case_document_id, case_id, side_id, dropbox_content_hash)
select id, case_id, side_id, repeat('d', 64) from public.nora_case_documents where id = pg_temp.v('shared');
select pg_temp.expect(
  (select count(*) = 1 from public.nora_case_document_sources where dropbox_content_hash = repeat('d', 64)),
  'a Dropbox filing keeps its Dropbox content hash');
do $$
declare
  v_other_side uuid := (select side_id from public.nora_case_documents where id = (select v from t where k = 'agency_private'));
begin
  begin
    -- An upload is not a Dropbox filing.
    insert into public.nora_case_document_sources (case_document_id, case_id, side_id, dropbox_content_hash)
    select id, case_id, side_id, repeat('e', 64) from public.nora_case_documents where id = (select v from t where k = 'private');
    raise exception 'EXPECTATION FAILED (a source on an upload is refused)';
  exception when check_violation then null;
  end;
  begin
    -- Another side cannot claim the parent's filing.
    update public.nora_case_document_sources set side_id = v_other_side
    where case_document_id = (select v from t where k = 'shared');
    raise exception 'EXPECTATION FAILED (a source cannot move to another side)';
  exception when check_violation then null;
  end;
  begin
    insert into public.nora_case_document_sources (case_document_id, case_id, side_id, dropbox_content_hash)
    select id, case_id, side_id, 'XYZ' from public.nora_case_documents where id = (select v from t where k = 'shared');
    raise exception 'EXPECTATION FAILED (a malformed Dropbox hash is refused)';
  exception when check_violation or unique_violation then null;
  end;
end;
$$;

-- 5. Client roles cannot reach the tables or functions. -----------------------
reset role;
select pg_temp.expect(
  not has_table_privilege(r, 'public.nora_case_document_signatures', 'select')
  and not has_table_privilege(r, 'public.nora_case_document_sources', 'select')
  and not has_function_privilege(r, 'public.nora_case_document_signatures_for(uuid, uuid)', 'execute'),
  r || ' cannot read signatures or sources')
from unnest(array['anon', 'authenticated']) r;

select 'nora-case-ingest.isolation: ok' as result;
rollback;
