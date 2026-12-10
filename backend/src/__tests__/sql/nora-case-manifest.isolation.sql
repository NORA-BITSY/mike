-- Behavioural proof for backend/migrations/20261210_05_nora_case_manifest.sql.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-manifest.isolation.sql
--
-- One transaction, rolled back. Reaching "nora-case-manifest.isolation: ok"
-- means every expectation held.
--
-- The cast: a father, a caseworker on the agency side, and an outsider.

begin;

create function pg_temp.expect_error(p_sql text, p_state text, p_what text)
returns void language plpgsql as $$
declare
  v_state text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state = p_state then
      return;
    end if;
    raise exception 'EXPECTATION FAILED (%): wanted sqlstate %, got %',
      p_what, p_state, v_state;
  end;
  raise exception 'EXPECTATION FAILED (%): wanted sqlstate %, but it succeeded',
    p_what, p_state;
end;
$$;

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

create function pg_temp.upload(p_user uuid, p_name text)
returns uuid language plpgsql as $$
declare
  v_doc uuid := gen_random_uuid();
  v_ver uuid := gen_random_uuid();
begin
  insert into public.documents (id, user_id, status, library_kind)
  values (v_doc, p_user, 'processing', 'file');
  insert into public.document_versions
    (id, document_id, storage_path, source, version_number, filename, file_type, content_sha256)
  values
    (v_ver, v_doc, 'documents/' || p_user || '/' || v_doc || '/' || p_name, 'upload', 1,
     p_name, 'pdf', encode(sha256(convert_to(p_name, 'utf8')), 'hex'));
  update public.documents set current_version_id = v_ver, status = 'ready' where id = v_doc;
  return v_doc;
end;
$$;

-- 1. A case with two sides and three filed documents. ------------------------
insert into t values ('case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000000f1', 'In re G.N.W.', 'us-wi', '2024JC000051',
  'parent', 'Father', 'party'));
select public.nora_accept_case_invitation(
  public.nora_invite_to_case(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    'worker@example.test', 'staff', false, null, 'agency', 'Department'),
  '00000000-0000-4000-8000-0000000000a1', 'worker@example.test');

insert into t values
  ('doc_shared', public.nora_file_case_document(pg_temp.v('case'),
    '00000000-0000-4000-8000-0000000000f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'petition.pdf'),
    'shared', 'Petition', '2024-03-04', 'upload', null)),
  ('doc_private', public.nora_file_case_document(pg_temp.v('case'),
    '00000000-0000-4000-8000-0000000000f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'notes.pdf'),
    'side', 'Notes', null, 'upload', null)),
  ('doc_agency', public.nora_file_case_document(pg_temp.v('case'),
    '00000000-0000-4000-8000-0000000000a1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000a1', 'tpc.pdf'),
    'side', 'TPC order draft', null, 'upload', null));

-- 2. Document types. ----------------------------------------------------------
insert into t
  select 'type1', entry_id from public.nora_classify_case_document(
    pg_temp.v('doc_shared'), '00000000-0000-4000-8000-0000000000f1', 'shared',
    'us-wi-chips', 'chips_petition', '', '{"text":"CHIPS petition (JC-1610)"}', null);
select pg_temp.expect(
  (select count(*) = 1 from public.nora_case_document_types_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000a1')),
  'the department sees the father''s shared document type');
select pg_temp.expect(
  (select body->>'document_type_id' = 'chips_petition'
     and body->>'case_document_id' = pg_temp.v('doc_shared')::text
   from public.nora_case_entries where id = pg_temp.v('type1')),
  'the entry carries what it says, set by the function, not the caller');

select pg_temp.expect_error(format(
  $q$select * from public.nora_classify_case_document(%L, %L, 'shared', 'us-wi-chips', 'tpc_order', '', '{}', null)$q$,
  pg_temp.v('doc_private'), '00000000-0000-4000-8000-0000000000f1'),
  '23514', 'a shared statement cannot type a private document');
select pg_temp.expect_error(format(
  $q$select * from public.nora_classify_case_document(%L, %L, 'side', 'us-wi-chips', 'tpc_order', '', '{}', null)$q$,
  pg_temp.v('doc_agency'), '00000000-0000-4000-8000-0000000000f1'),
  '42501', 'another side''s private document cannot be typed');
select pg_temp.expect_error(format(
  $q$select * from public.nora_classify_case_document(%L, %L, 'shared', 'us-wi-chips', 'tpc_order', '', '{}', null)$q$,
  pg_temp.v('doc_shared'), '00000000-0000-4000-8000-0000000000c1'),
  '42501', 'an outsider cannot type a document');

insert into t
  select 'type_draft', entry_id from public.nora_classify_case_document(
    pg_temp.v('doc_agency'), '00000000-0000-4000-8000-0000000000a1', 'side',
    'us-wi-chips', 'tpc_order', '', '{}', null);
select pg_temp.expect(
  (select count(*) = 1 from public.nora_case_document_types_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000f1')),
  'the department''s private type on its private document does not reach the father');
select pg_temp.expect(
  (select count(*) = 2 from public.nora_case_document_types_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000a1')),
  'the department sees its own draft');

-- Corrections: same document, own side, same visibility.
select pg_temp.expect_error(format(
  $q$select * from public.nora_classify_case_document(%L, %L, 'shared', 'us-wi-chips', 'tpc_order', '', '{}', %L)$q$,
  pg_temp.v('doc_shared'), '00000000-0000-4000-8000-0000000000a1', pg_temp.v('type1')),
  '23514', 'one side cannot correct another side''s document type');
select pg_temp.expect_error(format(
  $q$select * from public.nora_classify_case_document(%L, %L, 'side', 'us-wi-chips', 'tpc_order', '', '{}', %L)$q$,
  pg_temp.v('doc_private'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('type1')),
  '23514', 'a correction is about the same document');
insert into t
  select 'type2', entry_id from public.nora_classify_case_document(
    pg_temp.v('doc_shared'), '00000000-0000-4000-8000-0000000000f1', 'shared',
    'us-wi-chips', 'tpc_request', '', '{}', pg_temp.v('type1'));
select pg_temp.expect(
  (select supersedes_id = pg_temp.v('type1') from public.nora_case_entries where id = pg_temp.v('type2')),
  'a corrected type supersedes the earlier statement');

-- The generic route cannot write a document type, and the rows are write-once.
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_entry(%L, %L, 'shared', 'document_type', '{"text":"x"}', null);
     set constraints public.nora_case_entries_link_check immediate$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1'),
  '23514', 'the generic route cannot write a document type');
set constraints public.nora_case_entries_link_check deferred;
select pg_temp.expect_error(format(
  $q$update public.nora_case_document_types set document_type_id = 'tpc_order' where entry_id = %L$q$,
  pg_temp.v('type2')),
  '23514', 'a document type row cannot be edited');
select pg_temp.expect_error(format(
  $q$delete from public.nora_case_document_types where entry_id = %L$q$,
  pg_temp.v('type2')),
  '23514', 'a document type row cannot be deleted');

-- 3. Facts, resolutions and requests. -----------------------------------------
insert into t values ('fact1', public.nora_add_case_statement(pg_temp.v('case'),
  '00000000-0000-4000-8000-0000000000f1', 'shared', 'case_fact',
  '{"text":"Removed","fact":"removedOn","value":"2024-03-01"}', null));
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'case_fact', '{"text":"x","fact":"removedOn"}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1'),
  '23514', 'a fact has a value');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_entry(%L, %L, 'shared', 'case_fact', '{"text":"x","fact":"bad name","value":1}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1'),
  '23514', 'the generic route cannot write a malformed fact either');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'case_fact', '{"text":"x","fact":"petitionFiled","value":true}', %L)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('fact1')),
  '23514', 'a fact is corrected only by the same fact');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'note', '{"text":"x"}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1'),
  '22023', 'the statement function writes only phase 3 kinds');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'case_fact', '{"text":"x","fact":"removedOn","value":"2024-03-02","evidence":[{"case_document_id":"%s"}]}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('doc_private')),
  '23514', 'a shared fact cannot cite a private document');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'case_fact', '{"text":"x","fact":"removedOn","value":"2024-03-02"}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000c1'),
  '42501', 'an outsider cannot state a fact');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'flag_resolution', '{"text":"x","flag_key":"missing:document:tpc_order","state":"resolved","reason":"  "}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1'),
  '23514', 'a resolution needs a reason');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'request', '{"text":"x"}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1'),
  '23514', 'a request needs a title');
insert into t values ('res1', public.nora_add_case_statement(pg_temp.v('case'),
  '00000000-0000-4000-8000-0000000000f1', 'shared', 'flag_resolution',
  '{"text":"Oral notice","flag_key":"missing:document:notice_of_rights","state":"not_applicable","reason":"Given orally on the record"}', null));
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'flag_resolution', '{"text":"x","flag_key":"missing:document:tpc_order","state":"resolved","reason":"x"}', %L)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('res1')),
  '23514', 'a resolution is corrected only for the same flag');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'request', '{"text":"x","title":"Records"}', %L)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('fact1')),
  '23514', 'supersession keeps its kind');

-- The department can dispute any of them, through the phase 0 route.
select public.nora_respond_to_case_entry(pg_temp.v('fact1'),
  '00000000-0000-4000-8000-0000000000a1', 'dispute', '{"text":"Removed on 2024-03-04"}');
select pg_temp.expect_error(format(
  $q$select public.nora_respond_to_case_entry(%L, %L, 'confirm', '{}')$q$,
  pg_temp.v('res1'), '00000000-0000-4000-8000-0000000000f1'),
  '23514', 'a side cannot confirm its own resolution');

-- 4. Leaving, closing, and client roles. --------------------------------------
reset role;
update public.nora_cases set status = 'closed' where id = pg_temp.v('case');
set local role service_role;
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'request', '{"text":"x","title":"Records"}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1'),
  '55000', 'a closed case takes no new statements');
select pg_temp.expect_error(format(
  $q$select * from public.nora_classify_case_document(%L, %L, 'shared', 'us-wi-chips', 'tpc_order', '', '{}', null)$q$,
  pg_temp.v('doc_shared'), '00000000-0000-4000-8000-0000000000a1'),
  '55000', 'a closed case takes no new document types');

select public.nora_remove_case_member(pg_temp.v('case'),
  '00000000-0000-4000-8000-0000000000a1',
  (select member_id from public.nora_case_memberships('00000000-0000-4000-8000-0000000000a1')));
select pg_temp.expect(
  (select count(*) = 0 from public.nora_case_document_types_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000a1')),
  'a removed member reads nothing');

reset role;
select pg_temp.expect(
  not has_table_privilege('authenticated', 'public.nora_case_document_types', 'select')
  and not has_table_privilege('anon', 'public.nora_case_document_types', 'select')
  and not has_function_privilege('authenticated',
    'public.nora_case_document_types_for(uuid, uuid)', 'execute')
  and not has_function_privilege('anon',
    'public.nora_add_case_statement(uuid, uuid, text, text, jsonb, uuid)', 'execute')
  and not has_function_privilege('authenticated',
    'public.nora_classify_case_document(uuid, uuid, text, text, text, text, jsonb, uuid)', 'execute'),
  'client roles can neither read the table nor call the functions');

-- 5. Deleting a case still takes its whole record with it. -------------------
delete from public.nora_cases where id = pg_temp.v('case');
set constraints all immediate;
select pg_temp.expect(
  not exists (select 1 from public.nora_case_document_types where case_id = pg_temp.v('case'))
  and not exists (select 1 from public.nora_case_entries where case_id = pg_temp.v('case')),
  'a deleted case leaves no document types or entries behind');

select 'nora-case-manifest.isolation: ok';

rollback;
