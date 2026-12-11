-- Behavioural proof for backend/migrations/20261211_09_nora_case_request_gaps.sql.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-request-gaps.isolation.sql
--
-- One transaction, rolled back. Reaching "nora-case-request-gaps.isolation: ok"
-- means every expectation held. Made-up people and a made-up case only.
--
-- The cast: a tenant, a housing office worker on the other side, an outsider.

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
  ('00000000-0000-4000-8000-0000000009f1', 'tenant@example.test'),
  ('00000000-0000-4000-8000-0000000009a1', 'office@example.test'),
  ('00000000-0000-4000-8000-0000000009c1', 'outsider@example.test');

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
     p_name, 'pdf', encode(sha256(convert_to(p_name || v_doc::text, 'utf8')), 'hex'));
  update public.documents set current_version_id = v_ver, status = 'ready' where id = v_doc;
  return v_doc;
end;
$$;

-- 1. A case with two sides, a shared document and a private one. -------------
insert into t values ('case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000009f1', 'Tenant v. Example Housing', 'us-wi', 'TEST-RG-0001',
  'parent', 'Tenant', 'party', 'general_civil'));
select public.nora_accept_case_invitation(
  public.nora_invite_to_case(pg_temp.v('case'), '00000000-0000-4000-8000-0000000009f1',
    'office@example.test', 'staff', false, null, 'agency', 'Housing office'),
  '00000000-0000-4000-8000-0000000009a1', 'office@example.test');
insert into t values
  ('doc_shared', public.nora_file_case_document(pg_temp.v('case'),
    '00000000-0000-4000-8000-0000000009f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000009f1', 'ledger.pdf'),
    'shared', 'Rent ledger', '2026-02-03', 'upload', null)),
  ('doc_private', public.nora_file_case_document(pg_temp.v('case'),
    '00000000-0000-4000-8000-0000000009f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000009f1', 'own-notes.pdf'),
    'side', 'Own notes', null, 'upload', null)),
  ('doc_office', public.nora_file_case_document(pg_temp.v('case'),
    '00000000-0000-4000-8000-0000000009a1',
    pg_temp.upload('00000000-0000-4000-8000-0000000009a1', 'office-draft.pdf'),
    'side', 'Office draft', null, 'upload', null));

-- 2. Requests with expected items. --------------------------------------------
insert into t values ('req', public.nora_add_case_statement(pg_temp.v('case'),
  '00000000-0000-4000-8000-0000000009f1', 'shared', 'request',
  '{"text":"Records","title":"Records","expected":[{"category":"rent_ledger","label":"Rent ledger"},{"category":"inspection_reports","label":"Inspection reports"}]}', null));
insert into t values ('req_private', public.nora_add_case_statement(pg_temp.v('case'),
  '00000000-0000-4000-8000-0000000009f1', 'side', 'request',
  '{"text":"Draft ask","title":"Draft ask","expected":[{"category":"emails","label":"Emails"}]}', null));
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'request', '{"text":"x","title":"x","expected":[{"category":"Bad Category","label":"x"}]}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009f1'),
  '23514', 'an expected category is a lower-case key');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'request', '{"text":"x","title":"x","expected":[{"category":"a","label":"A"},{"category":"a","label":"A again"}]}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009f1'),
  '23514', 'each expected category is listed once');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_entry(%L, %L, 'shared', 'request', '{"text":"x","title":"x","expected":"everything"}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009f1'),
  '23514', 'the generic route cannot write malformed expected items either');

-- 3. Receipts. ----------------------------------------------------------------
insert into t values ('rcpt', public.nora_add_case_statement(pg_temp.v('case'),
  '00000000-0000-4000-8000-0000000009f1', 'shared', 'request_receipt',
  format('{"text":"Received","request_entry_id":"%s","received_on":"2026-02-03","completeness":"said_complete","items":[{"category":"rent_ledger","case_document_id":"%s"}]}',
    pg_temp.v('req'), pg_temp.v('doc_shared'))::jsonb, null));
select pg_temp.expect(
  (select count(*) = 1 from public.nora_case_entries_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000009a1') where kind = 'request_receipt'),
  'the other side sees a shared receipt');
-- The responding side may record what it sent, for a shared request.
insert into t values ('rcpt_office', public.nora_add_case_statement(pg_temp.v('case'),
  '00000000-0000-4000-8000-0000000009a1', 'shared', 'request_receipt',
  format('{"text":"Sent","request_entry_id":"%s","received_on":"2026-02-02","completeness":"said_complete","items":[{"category":"inspection_reports","description":"Two reports"}]}',
    pg_temp.v('req'))::jsonb, null));
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'request_receipt', '{"text":"x","request_entry_id":"%s","received_on":"2026-02-03","completeness":"not_said","items":[{"category":"rent_ledger","case_document_id":"%s"}]}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009f1', pg_temp.v('req'), pg_temp.v('doc_private')),
  '23514', 'a shared receipt cannot cite a private document');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'side', 'request_receipt', '{"text":"x","request_entry_id":"%s","received_on":"2026-02-03","completeness":"not_said","items":[{"category":"rent_ledger","case_document_id":"%s"}]}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009f1', pg_temp.v('req'), pg_temp.v('doc_office')),
  '42501', 'a receipt cannot cite another side''s private document');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_entry(%L, %L, 'shared', 'request_receipt', '{"text":"x","request_entry_id":"%s","received_on":"2026-02-03","completeness":"not_said","items":[{"category":"x","case_document_id":"%s"}]}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009a1', pg_temp.v('req'), pg_temp.v('doc_private')),
  '42501', 'the generic route cannot cite another side''s private document either');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'side', 'request_receipt', '{"text":"x","request_entry_id":"%s","received_on":"2026-02-03","completeness":"not_said","items":[]}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009a1', pg_temp.v('req_private')),
  '23514', 'another side cannot record a receipt for a private request');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'request_receipt', '{"text":"x","request_entry_id":"%s","received_on":"2026-02-03","completeness":"not_said","items":[]}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009f1', pg_temp.v('req_private')),
  '23514', 'a private request takes only private receipts');
insert into t values ('rcpt_private', public.nora_add_case_statement(pg_temp.v('case'),
  '00000000-0000-4000-8000-0000000009f1', 'side', 'request_receipt',
  format('{"text":"Got","request_entry_id":"%s","received_on":"2026-02-04","completeness":"not_said","items":[{"category":"emails","case_document_id":"%s"}]}',
    pg_temp.v('req_private'), pg_temp.v('doc_private'))::jsonb, null));
select pg_temp.expect(
  (select count(*) = 2 from public.nora_case_entries_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000009a1') where kind = 'request_receipt')
  and (select count(*) = 0 from public.nora_case_entries_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000009a1') where id in (pg_temp.v('req_private'), pg_temp.v('rcpt_private'))),
  'the other side reads neither the private request nor its private receipt');
select pg_temp.expect(
  (select count(*) = 3 from public.nora_case_entries_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000009f1') where kind = 'request_receipt'),
  'the tenant reads its own private receipt beside the shared ones');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'request_receipt', '{"text":"x","request_entry_id":"%s","received_on":"2026-02-03","completeness":"not_said","items":[]}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009f1', pg_temp.v('doc_shared')),
  '23514', 'a receipt answers a request entry');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'request_receipt', '{"text":"x","request_entry_id":"%s","received_on":"soon","completeness":"not_said","items":[]}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009f1', pg_temp.v('req')),
  '23514', 'a receipt has a day');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'request_receipt', '{"text":"x","request_entry_id":"%s","received_on":"2026-02-03","completeness":"maybe","items":[]}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009f1', pg_temp.v('req')),
  '23514', 'completeness is one of three words');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'request_receipt', '{"text":"x","request_entry_id":"%s","received_on":"2026-02-03","completeness":"not_said","items":[]}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009c1', pg_temp.v('req')),
  '42501', 'an outsider cannot record a receipt');

-- Corrections keep the kind and the request.
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'request_receipt', '{"text":"x","request_entry_id":"%s","received_on":"2026-02-03","completeness":"not_said","items":[]}', %L)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009f1', pg_temp.v('req_private'), pg_temp.v('rcpt')),
  '23514', 'a receipt is corrected by a receipt for the same request');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'request', '{"text":"x","title":"x"}', %L)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009f1', pg_temp.v('rcpt')),
  '23514', 'a receipt is not superseded by a request');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'request_receipt', '{"text":"x","request_entry_id":"%s","received_on":"2026-02-03","completeness":"not_said","items":[]}', %L)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009a1', pg_temp.v('req'), pg_temp.v('rcpt')),
  '23514', 'one side cannot correct another side''s receipt');
insert into t values ('rcpt2', public.nora_add_case_statement(pg_temp.v('case'),
  '00000000-0000-4000-8000-0000000009f1', 'shared', 'request_receipt',
  format('{"text":"Received","request_entry_id":"%s","received_on":"2026-02-03","completeness":"said_partial","items":[{"category":"rent_ledger"}]}',
    pg_temp.v('req'))::jsonb, pg_temp.v('rcpt')));
select pg_temp.expect(
  (select supersedes_id = pg_temp.v('rcpt') from public.nora_case_entries where id = pg_temp.v('rcpt2')),
  'a corrected receipt supersedes the earlier one');
-- The tenant disputes the office's account of what it sent, through phase 0.
select public.nora_respond_to_case_entry(pg_temp.v('rcpt_office'),
  '00000000-0000-4000-8000-0000000009f1', 'dispute', '{"text":"Only one report arrived"}');

-- 4. Closing, leaving, and client roles. --------------------------------------
reset role;
update public.nora_cases set status = 'closed' where id = pg_temp.v('case');
set local role service_role;
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_statement(%L, %L, 'shared', 'request_receipt', '{"text":"x","request_entry_id":"%s","received_on":"2026-02-03","completeness":"not_said","items":[]}', null)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009a1', pg_temp.v('req')),
  '55000', 'a closed case takes no new receipts');
select public.nora_remove_case_member(pg_temp.v('case'),
  '00000000-0000-4000-8000-0000000009a1',
  (select member_id from public.nora_case_memberships('00000000-0000-4000-8000-0000000009a1')));
select pg_temp.expect(
  (select count(*) = 0 from public.nora_case_entries_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000009a1')),
  'a removed member reads nothing');

reset role;
select pg_temp.expect(
  not has_function_privilege('authenticated',
    'public.nora_add_case_statement(uuid, uuid, text, text, jsonb, uuid)', 'execute')
  and not has_function_privilege('anon',
    'public.nora_add_case_statement(uuid, uuid, text, text, jsonb, uuid)', 'execute')
  and not has_function_privilege('authenticated',
    'public.nora_case_entries_request_gap_guard()', 'execute'),
  'client roles cannot write statements or call the guard');

-- 5. Deleting a case still takes its whole record with it. -------------------
delete from public.nora_cases where id = pg_temp.v('case');
set constraints all immediate;
select pg_temp.expect(
  not exists (select 1 from public.nora_case_entries where case_id = pg_temp.v('case')),
  'a deleted case leaves no entries behind');

select 'nora-case-request-gaps.isolation: ok';

rollback;
