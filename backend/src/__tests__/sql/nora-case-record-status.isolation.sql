-- Behavioural proof for backend/migrations/20261211_08_nora_case_record_status.sql.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-record-status.isolation.sql
--
-- One transaction, rolled back. Reaching "nora-case-record-status.isolation: ok"
-- means every expectation held. Every name, number and date is made up.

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
  ('00000000-0000-4000-8000-0000000000f1', 'petitioner@example.test'),
  ('00000000-0000-4000-8000-0000000000a1', 'worker@example.test'),
  ('00000000-0000-4000-8000-0000000000c1', 'outsider@example.test'),
  ('00000000-0000-4000-8000-0000000000d1', 'clerk@example.test');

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

-- 1. A made-up case: a petitioner, an agency worker, a court clerk, and an
--    outsider. Two shared documents, one private to the agency.
insert into t values ('case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000000f1', 'In re Example Matter', 'us-wi', '2099XX000001',
  'parent', 'Petitioner', 'party', 'general_civil'));
select public.nora_accept_case_invitation(
  public.nora_invite_to_case(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    'worker@example.test', 'staff', false, null, 'agency', 'Agency'),
  '00000000-0000-4000-8000-0000000000a1', 'worker@example.test');
select public.nora_accept_case_invitation(
  public.nora_invite_to_case(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    'clerk@example.test', 'clerk', false, null, 'court', 'Court'),
  '00000000-0000-4000-8000-0000000000d1', 'clerk@example.test');

insert into t values
  ('order', public.nora_file_case_document(pg_temp.v('case'),
    '00000000-0000-4000-8000-0000000000f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'proposed-order.pdf'),
    'shared', 'Proposed order', '2099-01-02', 'upload', null)),
  ('notice', public.nora_file_case_document(pg_temp.v('case'),
    '00000000-0000-4000-8000-0000000000f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'notice-of-appeal.pdf'),
    'shared', 'Notice of appeal', '2099-02-01', 'upload', null)),
  ('agency_doc', public.nora_file_case_document(pg_temp.v('case'),
    '00000000-0000-4000-8000-0000000000a1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000a1', 'draft.pdf'),
    'side', 'Agency draft', null, 'upload', null));

-- 2. Writing events. ------------------------------------------------------------
insert into t
  select 'ev_proposed', entry_id from public.nora_add_case_record_event(
    pg_temp.v('order'), '00000000-0000-4000-8000-0000000000f1', 'shared',
    'proposed', '2099-01-02', null, null, '{"text":"proposed on 2099-01-02"}', null);
select pg_temp.expect(
  (select kind = 'record_event' and body->>'event' = 'proposed'
     and body->>'case_document_id' = pg_temp.v('order')::text
     and side_id = (select side_id from public.nora_case_members
                    where user_id = '00000000-0000-4000-8000-0000000000f1')
   from public.nora_case_entries where id = pg_temp.v('ev_proposed')),
  'the entry is under the author''s side and carries what the function set');

insert into t
  select 'ev_entered', entry_id from public.nora_add_case_record_event(
    pg_temp.v('order'), '00000000-0000-4000-8000-0000000000d1', 'shared',
    'entered', '2099-01-20', '2099-02-01', null, '{}', null);

select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_record_event(%L, %L, 'shared', 'appealed', '2099-02-01', null, %L, '{}', null)$q$,
  pg_temp.v('order'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('agency_doc')),
  '42501', 'an event cannot point at another side''s private document');
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_record_event(%L, %L, 'side', 'entered', '2099-01-20', null, null, '{}', null)$q$,
  pg_temp.v('agency_doc'), '00000000-0000-4000-8000-0000000000f1'),
  '42501', 'another side''s private document takes no events from me');
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_record_event(%L, %L, 'shared', 'filed', '2099-01-20', null, null, '{}', null)$q$,
  pg_temp.v('agency_doc'), '00000000-0000-4000-8000-0000000000a1'),
  '23514', 'a shared event cannot be about a private document');
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_record_event(%L, %L, 'shared', 'entered', '2099-01-20', null, null, '{}', null)$q$,
  pg_temp.v('order'), '00000000-0000-4000-8000-0000000000c1'),
  '42501', 'an outsider records nothing');
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_record_event(%L, %L, 'shared', 'stayed', '2099-01-20', '2099-02-01', null, '{}', null)$q$,
  pg_temp.v('order'), '00000000-0000-4000-8000-0000000000d1'),
  '23514', 'only an entered order has an effective date');
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_record_event(%L, %L, 'shared', 'adopted', '2099-01-20', null, null, '{}', null)$q$,
  pg_temp.v('order'), '00000000-0000-4000-8000-0000000000d1'),
  '23514', 'the event vocabulary is closed');
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_record_event(%L, %L, 'shared', 'vacated', '2099-01-20', null, %L, '{}', null)$q$,
  pg_temp.v('order'), '00000000-0000-4000-8000-0000000000d1', pg_temp.v('order')),
  '23514', 'an event does not point at its own document');

-- Private event, visible only to its side.
insert into t
  select 'ev_private', entry_id from public.nora_add_case_record_event(
    pg_temp.v('agency_doc'), '00000000-0000-4000-8000-0000000000a1', 'side',
    'filed', '2099-01-05', null, null, '{}', null);

-- 3. Corrections. ---------------------------------------------------------------
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_record_event(%L, %L, 'shared', 'entered', '2099-01-21', null, null, '{}', %L)$q$,
  pg_temp.v('order'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('ev_entered')),
  '23514', 'one side cannot correct another side''s event');
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_record_event(%L, %L, 'shared', 'filed', '2099-02-01', null, null, '{}', %L)$q$,
  pg_temp.v('notice'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('ev_proposed')),
  '23514', 'a correction is about the same document');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_entry(%L, %L, 'shared', 'note', '{"text":"x"}', %L)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('ev_proposed')),
  '23514', 'a record event is not corrected by a note');
insert into t
  select 'ev_proposed2', entry_id from public.nora_add_case_record_event(
    pg_temp.v('order'), '00000000-0000-4000-8000-0000000000f1', 'shared',
    'proposed', '2099-01-03', null, null, '{}', pg_temp.v('ev_proposed'));
select pg_temp.expect(
  (select supersedes_id = pg_temp.v('ev_proposed') from public.nora_case_entries
   where id = pg_temp.v('ev_proposed2')),
  'a corrected event supersedes the earlier statement');

-- 4. Reading. -------------------------------------------------------------------
select pg_temp.expect(
  (select count(*) = 3 from public.nora_case_record_events_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000f1')),
  'the petitioner reads the three shared events, not the agency''s private one');
select pg_temp.expect(
  (select count(*) = 4 from public.nora_case_record_events_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000a1')),
  'the agency reads the shared events and its own private one');
select pg_temp.expect(
  (select count(*) = 0 from public.nora_case_record_events_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000c1')),
  'an outsider reads nothing');

-- 5. The generic route cannot write one, and rows are write-once. ---------------
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_entry(%L, %L, 'shared', 'record_event', '{"text":"x"}', null);
     set constraints public.nora_case_entries_record_event_link_check immediate$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1'),
  '23514', 'the generic route cannot write a record event');
set constraints public.nora_case_entries_record_event_link_check deferred;
select pg_temp.expect_error(format(
  $q$update public.nora_case_record_events set event = 'vacated' where entry_id = %L$q$,
  pg_temp.v('ev_entered')),
  '23514', 'a record event cannot be edited');
select pg_temp.expect_error(format(
  $q$delete from public.nora_case_record_events where entry_id = %L$q$,
  pg_temp.v('ev_entered')),
  '23514', 'a record event cannot be deleted');

-- 6. Withdrawn document takes no new events. ------------------------------------
select public.nora_withdraw_case_document(pg_temp.v('notice'), '00000000-0000-4000-8000-0000000000f1');
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_record_event(%L, %L, 'shared', 'filed', '2099-02-01', null, null, '{}', null)$q$,
  pg_temp.v('notice'), '00000000-0000-4000-8000-0000000000f1'),
  '55000', 'a withdrawn document takes no new events');

reset role;
select 'nora-case-record-status.isolation: ok';
rollback;
