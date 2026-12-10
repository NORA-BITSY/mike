-- Behavioural proof for backend/migrations/20261210_01_nora_case_documents.sql.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-documents.isolation.sql
--
-- One transaction, rolled back. Reaching "nora-case-documents.isolation: ok"
-- means every expectation held.
--
-- The cast: a father on one side, a caseworker on the agency side, and an
-- outsider on none. Each has uploaded files to their own library.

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

-- A ready personal upload: a documents row with one verified version.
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

-- 1. A case with two sides. ---------------------------------------------------
insert into t values ('case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000000f1', 'In re G.N.W.', 'us-wi', '2024JC000051',
  'parent', 'Father', 'party'));
select public.nora_accept_case_invitation(
  public.nora_invite_to_case(
    (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1',
    'worker@example.test', 'staff', false, null, 'agency', 'Department'),
  '00000000-0000-4000-8000-0000000000a1', 'worker@example.test');

insert into t values
  ('petition', pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'petition.pdf')),
  ('notes', pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'my-notes.pdf')),
  ('report', pg_temp.upload('00000000-0000-4000-8000-0000000000a1', 'court-report.pdf')),
  ('outsider_doc', pg_temp.upload('00000000-0000-4000-8000-0000000000c1', 'x.pdf')),
  ('imported', pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'imported.pdf', 'case_file'));

-- 2. Filing: own documents only, under one's own side. -----------------------
insert into t values ('f_petition', public.nora_file_case_document(
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1',
  (select v from t where k = 'petition'), 'shared', 'Petition', '2024-03-01', 'upload', null));
insert into t values ('f_notes', public.nora_file_case_document(
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1',
  (select v from t where k = 'notes'), 'side', 'Father''s notes', null, 'upload', null));
insert into t values ('f_report', public.nora_file_case_document(
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000a1',
  (select v from t where k = 'report'), 'shared', 'Court report', '2024-05-02', 'upload', null));
insert into t values ('f_imported', public.nora_file_case_document(
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1',
  (select v from t where k = 'imported'), 'side', 'Imported', null, 'dropbox', 'id:abc'));

select pg_temp.expect(
  (select user_id is null and org_id is null and library_kind = 'case_file'
   from public.documents where id = (select v from t where k = 'petition')),
  'filing hands the document to the case: no owner, no organization');
select pg_temp.expect(
  (select content_sha256 = encode(sha256(convert_to('petition.pdf', 'utf8')), 'hex')
   from public.nora_case_documents where id = (select v from t where k = 'f_petition')),
  'the record keeps the hash of the bytes as filed');

select pg_temp.expect_error(format(
  $q$select public.nora_file_case_document(%L, %L, %L, 'shared', 'x', null, 'upload', null)$q$,
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000c1',
  (select v from t where k = 'outsider_doc')),
  '42501', 'an outsider cannot file on the case');
select pg_temp.expect_error(format(
  $q$select public.nora_file_case_document(%L, %L, %L, 'shared', 'x', null, 'upload', null)$q$,
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1',
  (select v from t where k = 'outsider_doc')),
  '42501', 'a member cannot file someone else''s document');
select pg_temp.expect_error(format(
  $q$select public.nora_file_case_document(%L, %L, %L, 'shared', 'again', null, 'upload', null)$q$,
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000a1',
  (select v from t where k = 'petition')),
  '42501', 'a filed document cannot be filed again by anyone');
select pg_temp.expect_error(format(
  $q$select public.nora_file_case_document(%L, %L, %L, 'shared', 'x', null, 'dropbox', null)$q$,
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000c1',
  (select v from t where k = 'outsider_doc')),
  '42501', 'an import source does not turn a library file into a filing');
select pg_temp.expect_error(
  $q$insert into public.nora_case_documents (case_id, side_id, document_id, added_by, visibility, title, source, content_sha256)
     select cd.case_id, cd.side_id, (select v from t where k = 'outsider_doc'), cd.added_by, 'shared', 'raw', 'upload', repeat('a', 64)
     from public.nora_case_documents cd where cd.id = (select v from t where k = 'f_petition')$q$,
  '23514', 'a raw insert cannot file a document the case does not own');

-- 3. Reading: shared for everyone on the case, side-only for the side. ------
select pg_temp.expect(
  (select array_agg(title order by title) = array['Court report', 'Father''s notes', 'Imported', 'Petition']
   from public.nora_case_documents_for((select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1')),
  'the father sees the shared filings and his own side''s');
select pg_temp.expect(
  (select array_agg(title order by title) = array['Court report', 'Petition']
   from public.nora_case_documents_for((select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000a1')),
  'the agency sees only the shared filings');
select pg_temp.expect(
  (select count(*) = 0
   from public.nora_case_documents_for((select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000c1')),
  'an outsider sees nothing');
select pg_temp.expect(
  (select filename = 'petition.pdf' and storage_path is not null
   from public.nora_case_documents_for((select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000a1')
   where title = 'Petition'),
  'the read path carries the file facts a grid needs');

-- 3b. A case-number check is read beside its document, never past it. ------
insert into public.nora_case_document_checks (case_document_id, case_number_status, case_number_found, engine)
values
  ((select v from t where k = 'f_petition'), 'matched', null, 'text_layer'),
  ((select v from t where k = 'f_notes'), 'corrected', '20243C000051', 'paddleocr');
select pg_temp.expect(
  (select count(*) = 2
   from public.nora_case_document_checks_for((select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1')),
  'the filing side reads the checks on its own and shared documents');
select pg_temp.expect(
  (select array_agg(case_document_id) = array[(select v from t where k = 'f_petition')]
   from public.nora_case_document_checks_for((select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000a1')),
  'the other side reads the check on the shared document only');
select pg_temp.expect(
  (select count(*) = 0
   from public.nora_case_document_checks_for((select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000c1')),
  'an outsider reads no checks');

-- 4. The filed bytes are fixed. ----------------------------------------------
select pg_temp.expect_error(format(
  $q$update public.document_versions set storage_path = 'elsewhere' where document_id = %L$q$,
  (select v from t where k = 'petition')),
  '23514', 'a filed document''s bytes cannot be swapped');
select pg_temp.expect_error(format(
  $q$update public.document_versions set deleted_at = now() where document_id = %L$q$,
  (select v from t where k = 'petition')),
  '23514', 'a filed document''s version cannot be soft-deleted');
select pg_temp.expect_error(format(
  $q$insert into public.document_versions (document_id, storage_path, source, filename) values (%L, 'new', 'upload', 'new.pdf')$q$,
  (select v from t where k = 'petition')),
  '23514', 'a filed document cannot take a new version');
select pg_temp.expect_error(format(
  $q$delete from public.document_versions where document_id = %L$q$,
  (select v from t where k = 'petition')),
  '23514', 'a filed document''s version cannot be deleted');
update public.document_versions set pdf_storage_path = 'renditions/searchable.pdf'
where document_id = (select v from t where k = 'petition');
select pg_temp.expect(
  (select pdf_storage_path = 'renditions/searchable.pdf'
   from public.document_versions where document_id = (select v from t where k = 'petition')),
  'a searchable rendition can still be attached');

select pg_temp.expect_error(format(
  $q$update public.documents set user_id = '00000000-0000-4000-8000-0000000000a1' where id = %L$q$,
  (select v from t where k = 'petition')),
  '23514', 'a case document cannot be given to a person');
select pg_temp.expect_error(format(
  $q$update public.documents set library_kind = 'file' where id = %L$q$,
  (select v from t where k = 'petition')),
  '23514', 'a case document cannot be moved back into a library');
select pg_temp.expect_error(format(
  $q$delete from public.documents where id = %L$q$,
  (select v from t where k = 'petition')),
  '23514', 'a filed case document cannot be deleted');

-- 5. The record is append-only; withdrawal is by the filing side, once. -----
select pg_temp.expect_error(format(
  $q$update public.nora_case_documents set title = 'Edited' where id = %L$q$,
  (select v from t where k = 'f_petition')),
  '23514', 'a filing cannot be edited');
select pg_temp.expect_error(format(
  $q$update public.nora_case_documents set visibility = 'side' where id = %L$q$,
  (select v from t where k = 'f_petition')),
  '23514', 'a shared filing cannot be pulled back to one side');
select pg_temp.expect_error(format(
  $q$delete from public.nora_case_documents where id = %L$q$,
  (select v from t where k = 'f_petition')),
  '23514', 'a filing cannot be deleted');
select pg_temp.expect_error(format(
  $q$select public.nora_withdraw_case_document(%L, %L)$q$,
  (select v from t where k = 'f_petition'), '00000000-0000-4000-8000-0000000000a1'),
  '42501', 'the other side cannot withdraw a filing');
select public.nora_withdraw_case_document(
  (select v from t where k = 'f_petition'), '00000000-0000-4000-8000-0000000000f1');
select pg_temp.expect(
  (select withdrawn_at is not null
   from public.nora_case_documents_for((select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000a1')
   where title = 'Petition'),
  'a withdrawn filing stays on the record, marked');
select pg_temp.expect_error(format(
  $q$select public.nora_withdraw_case_document(%L, %L)$q$,
  (select v from t where k = 'f_petition'), '00000000-0000-4000-8000-0000000000f1'),
  '55000', 'a withdrawal happens once');
select pg_temp.expect_error(format(
  $q$update public.nora_case_documents set withdrawn_at = null where id = %L$q$,
  (select v from t where k = 'f_petition')),
  '23514', 'a withdrawal cannot be undone');

-- 6. Same bytes, same side, once. ---------------------------------------------
insert into t values ('dup', pg_temp.upload('00000000-0000-4000-8000-0000000000a1', 'court-report.pdf'));
select pg_temp.expect_error(format(
  $q$select public.nora_file_case_document(%L, %L, %L, 'shared', 'Report again', null, 'upload', null)$q$,
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000a1',
  (select v from t where k = 'dup')),
  '23505', 'a side cannot file the same bytes twice');

-- 7. A removed member reads nothing and files nothing. -------------------------
select public.nora_remove_case_member(
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000a1',
  (select id from public.nora_case_members
   where user_id = '00000000-0000-4000-8000-0000000000a1'));
select pg_temp.expect(
  (select count(*) = 0
   from public.nora_case_documents_for((select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000a1')),
  'a removed member reads nothing');

-- 8. Client roles cannot reach any of it. ---------------------------------------
select v as case_id from t where k = 'case' \gset
reset role;
set local role authenticated;
select pg_temp.expect_error(
  $q$select * from public.nora_case_documents$q$,
  '42501', 'a browser session cannot read the table');
select pg_temp.expect_error(format(
  $q$select * from public.nora_case_documents_for(%L, '00000000-0000-4000-8000-0000000000f1')$q$,
  :'case_id'),
  '42501', 'a browser session cannot call the read path');
select pg_temp.expect_error(
  $q$select * from public.nora_case_document_checks$q$,
  '42501', 'a browser session cannot read the checks');
select pg_temp.expect_error(format(
  $q$select * from public.nora_case_document_checks_for(%L, '00000000-0000-4000-8000-0000000000f1')$q$,
  :'case_id'),
  '42501', 'a browser session cannot call the checks reader');
reset role;

select 'nora-case-documents.isolation: ok';

rollback;
