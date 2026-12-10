-- Behavioural proof for backend/migrations/20261210_07_nora_case_docket_load.sql.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-docket.isolation.sql
--
-- One transaction, rolled back. Reaching "nora-case-docket.isolation: ok"
-- means every expectation held.
--
-- The cast: a father and a caseworker on the agency side.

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

-- 1. A case with two sides; the father files a shared bundle and a private one.
insert into t values ('case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000000f1', 'In re A.Q.E.', 'us-wi', '2099JC000123', 'parent', 'Father', 'party'));
select public.nora_accept_case_invitation(
  public.nora_invite_to_case(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    'worker@example.test', 'staff', false, null, 'agency', 'Department'),
  '00000000-0000-4000-8000-0000000000a1', 'worker@example.test');
insert into t values
  ('bundle', public.nora_file_case_document(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'packet.pdf'), 'shared', 'Agency packet', null, 'upload', null)),
  ('private_bundle', public.nora_file_case_document(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'notes.pdf'), 'side', 'Notes', null, 'upload', null)),
  ('agency_doc', public.nora_file_case_document(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000a1', 'report.pdf'), 'shared', 'Report', null, 'upload', null));

-- 2. A part is filed from a live bundle of the filer's own side, with its
-- visibility, naming the bundle and pages.
insert into t values ('part', public.nora_file_case_document(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
  pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'packet p1.pdf', 'case_file'), 'shared', 'Agency packet (pages 1-2)', null,
  'split', pg_temp.v('bundle') || '#pages=1-2'));
select pg_temp.expect((select source from public.nora_case_documents where id = pg_temp.v('part')) = 'split',
  'a part is filed as split');
select pg_temp.expect_error(format(
  'select public.nora_file_case_document(%L, %L, pg_temp.upload(%L, %L, %L), %L, %L, null, %L, %L)',
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a1', 'cut.pdf', 'case_file', 'shared', 'Cut', 'split',
  pg_temp.v('bundle') || '#pages=3-3'), '42501', 'a part of another side''s bundle is refused');
select pg_temp.expect_error(format(
  'select public.nora_file_case_document(%L, %L, pg_temp.upload(%L, %L, %L), %L, %L, null, %L, %L)',
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-0000000000f1', 'leak.pdf', 'case_file', 'shared', 'Leak', 'split',
  pg_temp.v('private_bundle') || '#pages=1-1'), '22023', 'a part of a private bundle cannot be shared');
select pg_temp.expect_error(format(
  'select public.nora_file_case_document(%L, %L, pg_temp.upload(%L, %L, %L), %L, %L, null, %L, %L)',
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', '00000000-0000-4000-8000-0000000000f1', 'bad.pdf', 'case_file', 'shared', 'Bad', 'split', 'id:abc'),
  '22023', 'a part names its bundle and pages');

-- 3. A proposal is private, of a proposable kind, and says where it came from.
insert into t values ('proposal', public.nora_add_case_statement(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'side', 'case_fact',
  jsonb_build_object('fact', 'removedFromHome', 'value', true,
    'evidence', jsonb_build_array(jsonb_build_object('case_document_id', pg_temp.v('part'), 'page', 1)),
    'proposed', jsonb_build_object('by', 'docket_load', 'case_document_id', pg_temp.v('part'))), null));
select pg_temp.expect_error(format(
  'select public.nora_add_case_statement(%L, %L, %L, %L, %L::jsonb, null)', pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'shared', 'case_fact',
  jsonb_build_object('fact', 'removedFromHome', 'value', true,
    'proposed', jsonb_build_object('by', 'docket_load', 'case_document_id', pg_temp.v('part')))),
  '23514', 'a shared proposal is refused');
select pg_temp.expect_error(format(
  'select public.nora_add_case_entry(%L, %L, %L, %L, %L::jsonb, null)', pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'side', 'note',
  jsonb_build_object('text', 'x', 'proposed', jsonb_build_object('by', 'docket_load', 'case_document_id', pg_temp.v('part')))),
  '23514', 'a note cannot be a proposal');
select pg_temp.expect_error(format(
  'select public.nora_add_case_statement(%L, %L, %L, %L, %L::jsonb, null)', pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'side', 'case_fact',
  jsonb_build_object('fact', 'removedFromHome', 'value', true, 'proposed', jsonb_build_object('by', 'someone'))),
  '23514', 'a proposal says it came from the loader and which document');
select pg_temp.expect(not exists (
  select 1 from public.nora_case_entries_for(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1') e where e.id = pg_temp.v('proposal')),
  'the other side does not see a proposal');

-- 4. Only the proposing side adopts, once; the shared statement cites the
-- proposal and the proposal is withdrawn.
select pg_temp.expect_error(format('select public.nora_adopt_case_proposal(%L, %L)', pg_temp.v('proposal'), '00000000-0000-4000-8000-0000000000a1'),
  '42501', 'the other side cannot adopt a proposal');
select pg_temp.expect_error(format('select public.nora_adopt_case_proposal(%L, %L)',
  gen_random_uuid(), '00000000-0000-4000-8000-0000000000f1'),
  '42501', 'a missing entry is not adopted');
insert into t values ('adopted', public.nora_adopt_case_proposal(pg_temp.v('proposal'), '00000000-0000-4000-8000-0000000000f1'));
select pg_temp.expect((select visibility = 'shared' and body->>'adopted_from' = pg_temp.v('proposal')::text
                         and not (body ? 'proposed')
                       from public.nora_case_entries where id = pg_temp.v('adopted')),
  'the adopted statement is shared and cites its proposal');
select pg_temp.expect(exists (
  select 1 from public.nora_case_entries_for(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1') e where e.id = pg_temp.v('adopted')),
  'the other side sees the adopted statement');
select pg_temp.expect((select withdrawn_at is not null from public.nora_case_entries where id = pg_temp.v('proposal')),
  'the proposal is withdrawn');
select pg_temp.expect_error(format('select public.nora_adopt_case_proposal(%L, %L)', pg_temp.v('proposal'), '00000000-0000-4000-8000-0000000000f1'),
  '55000', 'a proposal is adopted once');

-- 5. A document type proposal on the part adopts as the part's shared type.
insert into t select 'type_proposal', entry_id from public.nora_classify_case_document(
  pg_temp.v('part'), '00000000-0000-4000-8000-0000000000f1', 'side', 'us-wi-chips', 'tpc_order', '',
  jsonb_build_object('text', 'Order for temporary physical custody',
    'proposed', jsonb_build_object('by', 'docket_load', 'case_document_id', pg_temp.v('part'))), null);
select pg_temp.expect_error(format('select public.nora_adopt_case_proposal(%L, %L)', pg_temp.v('adopted'), '00000000-0000-4000-8000-0000000000f1'),
  '22023', 'a statement that is not a proposal is not adopted');
insert into t values ('type_adopted', public.nora_adopt_case_proposal(pg_temp.v('type_proposal'), '00000000-0000-4000-8000-0000000000f1'));
select pg_temp.expect(exists (
  select 1 from public.nora_case_document_types_for(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1') d
  where d.entry_id = pg_temp.v('type_adopted') and d.document_type_id = 'tpc_order'
    and d.case_document_id = pg_temp.v('part')),
  'the other side sees the adopted document type');

select 'nora-case-docket.isolation: ok';

rollback;
