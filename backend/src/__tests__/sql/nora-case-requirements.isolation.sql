-- Behavioural proof for backend/migrations/20261210_03_nora_case_requirements.sql.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-requirements.isolation.sql
--
-- One transaction, rolled back. Reaching "nora-case-requirements.isolation: ok"
-- means every expectation held.
--
-- The cast: a father, a caseworker on the agency side, a mother on a third
-- side, and an outsider on none.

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
  ('00000000-0000-4000-8000-0000000000b1', 'mother@example.test'),
  ('00000000-0000-4000-8000-0000000000c1', 'outsider@example.test');

create temporary table t (k text primary key, v uuid) on commit drop;
grant all on t to service_role;

set local role service_role;

create function pg_temp.v(p_key text) returns uuid language sql as $$
  select v from t where k = p_key;
$$;

-- A ready personal upload, as in the documents proof.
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

-- 1. A case with three sides and no court. -----------------------------------
insert into t values ('case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000000f1', 'In re G.N.W.', 'us-wi', '2024JC000051',
  'parent', 'Father', 'party'));
select public.nora_accept_case_invitation(
  public.nora_invite_to_case(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    'worker@example.test', 'staff', false, null, 'agency', 'Department'),
  '00000000-0000-4000-8000-0000000000a1', 'worker@example.test');
select public.nora_accept_case_invitation(
  public.nora_invite_to_case(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    'mother@example.test', 'party', false, null, 'parent', 'Mother'),
  '00000000-0000-4000-8000-0000000000b1', 'mother@example.test');

insert into t values
  ('doc_shared', public.nora_file_case_document(pg_temp.v('case'),
    '00000000-0000-4000-8000-0000000000f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'order.pdf'),
    'shared', 'Dispositional order', '2024-06-01', 'upload', null)),
  ('doc_private', public.nora_file_case_document(pg_temp.v('case'),
    '00000000-0000-4000-8000-0000000000f1',
    pg_temp.upload('00000000-0000-4000-8000-0000000000f1', 'receipt.pdf'),
    'side', 'Receipt', null, 'upload', null));

-- 2. Orders. ------------------------------------------------------------------
insert into t
  select 'order', order_id from public.nora_record_case_order(
    pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'shared',
    'dispositional', 'Dispositional order', '2024-06-01', null, pg_temp.v('doc_shared'),
    '[{"clause_key":"C-1","text":"Attend AODA assessment."},
      {"clause_key":"C-2","text":"Maintain a safe home."},
      {"clause_key":"C-3","text":"Attend all visits."}]');
insert into t
  select 'v1', id from public.nora_case_order_versions where order_id = pg_temp.v('order');
insert into t
  select 'c1_v1', id from public.nora_case_order_clauses
  where version_id = pg_temp.v('v1') and clause_key = 'C-1';

insert into t
  select 'w_order', order_id from public.nora_record_case_order(
    pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', 'side',
    'other', 'Department''s draft', null, null, null,
    '[{"clause_key":"1","text":"Draft term."}]');
insert into t
  select 'w_clause', c.id from public.nora_case_order_clauses c
  join public.nora_case_order_versions v on v.id = c.version_id
  where v.order_id = pg_temp.v('w_order');

select pg_temp.expect(
  (select count(*) = 3 and bool_and(change = 'added' and prior_clause_id is null)
   from public.nora_case_order_clauses where version_id = pg_temp.v('v1')),
  'a first version''s clauses are all added');
select pg_temp.expect(
  (select count(*) = 1 from public.nora_case_orders_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000b1')),
  'the mother sees the shared order and not the department''s private draft');
select pg_temp.expect(
  (select count(*) = 2 from public.nora_case_orders_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000a1')),
  'the department sees the shared order and its own draft');
select pg_temp.expect(
  (select count(*) = 0 from public.nora_case_order_clauses_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000b1') where version_id <> pg_temp.v('v1')),
  'a private version''s clauses do not reach another side');
select pg_temp.expect(
  (select count(*) = 0 from public.nora_case_orders_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000c1')),
  'an outsider reads no orders');
select pg_temp.expect_error(format(
  $q$select * from public.nora_record_case_order(%L, %L, 'shared', 'other', 'x', null, null, null, '[{"clause_key":"1","text":"x"}]')$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000c1'),
  '42501', 'an outsider cannot record an order');
select pg_temp.expect_error(format(
  $q$select * from public.nora_record_case_order(%L, %L, 'shared', 'other', 'x', null, null, %L, '[{"clause_key":"1","text":"x"}]')$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('doc_private')),
  '23514', 'a shared order cannot cite a private document');
select pg_temp.expect_error(format(
  $q$select * from public.nora_record_case_order(%L, %L, 'side', 'other', 'x', null, null, %L, '[{"clause_key":"1","text":"x"}]')$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', pg_temp.v('doc_private')),
  '42501', 'another side''s private document cannot be cited at all');
select pg_temp.expect_error(format(
  $q$select * from public.nora_record_case_order(%L, %L, 'shared', 'other', 'x', null, null, null, '[]')$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1'),
  '22023', 'an order has at least one clause');

-- The generic entry route cannot write an order version, and nothing
-- supersedes one.
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_entry(%L, %L, 'shared', 'order_version', '{"text":"x"}', null);
     set constraints public.nora_case_entries_link_check immediate$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1'),
  '23514', 'an order version entry without its version is refused at commit');
set constraints public.nora_case_entries_link_check deferred;
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_entry(%L, %L, 'shared', 'note', '{"text":"x"}', %L)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
  (select entry_id from public.nora_case_orders where id = pg_temp.v('order'))),
  '23514', 'an order version cannot be superseded');

-- Structure is written once.
select pg_temp.expect_error(format(
  $q$update public.nora_case_orders set title = 'changed' where id = %L$q$, pg_temp.v('order')),
  '23514', 'an order cannot be edited');
select pg_temp.expect_error(format(
  $q$delete from public.nora_case_order_clauses where id = %L$q$, pg_temp.v('c1_v1')),
  '23514', 'a clause cannot be deleted');

-- 3. A revision, recorded by another side, with a clause diff. ---------------
insert into t
  select 'v2', version_id from public.nora_revise_case_order(
    pg_temp.v('order'), '00000000-0000-4000-8000-0000000000a1', 'shared',
    pg_temp.v('v1'), '2024-09-01', null, null,
    '[{"clause_key":"C-1","text":"Attend AODA assessment."},
      {"clause_key":"C-2","text":"Maintain a safe and stable home."},
      {"clause_key":"C-4","text":"Complete parenting class."}]');

select pg_temp.expect(
  (select version_no = 2 and prior_version_id = pg_temp.v('v1')
   from public.nora_case_order_versions where id = pg_temp.v('v2')),
  'a revision is version 2 and points at version 1');
select pg_temp.expect(
  (select string_agg(clause_key || ':' || change, ',' order by position) =
          'C-1:unchanged,C-2:changed,C-4:added,C-3:removed'
   from public.nora_case_order_clauses where version_id = pg_temp.v('v2')),
  'the diff: unchanged, changed, added, and the dropped clause recorded as removed');
select pg_temp.expect_error(format(
  $q$select * from public.nora_revise_case_order(%L, %L, 'shared', %L, null, null, null, '[{"clause_key":"1","text":"x"}]')$q$,
  pg_temp.v('w_order'), '00000000-0000-4000-8000-0000000000a1',
  (select id from public.nora_case_order_versions where order_id = pg_temp.v('w_order'))),
  '23514', 'a private order cannot gain a shared revision');
select pg_temp.expect_error(format(
  $q$select * from public.nora_revise_case_order(%L, %L, 'side', %L, null, null, null, '[{"clause_key":"1","text":"x"}]')$q$,
  pg_temp.v('w_order'), '00000000-0000-4000-8000-0000000000f1',
  (select id from public.nora_case_order_versions where order_id = pg_temp.v('w_order'))),
  '42501', 'another side''s private order cannot be revised, or seen to exist');
select pg_temp.expect_error(format(
  $q$select * from public.nora_revise_case_order(%L, %L, 'shared', %L, null, null, null, '[{"clause_key":"1","text":"x","prior_clause_key":"nope"}]')$q$,
  pg_temp.v('order'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('v2')),
  '22023', 'pairing with a clause that is not in the prior version is refused');

-- 4. Requirements. ------------------------------------------------------------
insert into t
  select 'req', requirement_id from public.nora_record_case_requirement(
    pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'shared',
    pg_temp.v('c1_v1'), 'order', 'assessment',
    '{"text":"Complete an AODA assessment","action":"Complete an AODA assessment","obligor_kind":"parent","verifier_side_kind":"agency"}');
insert into t
  select 'w_req', requirement_id from public.nora_record_case_requirement(
    pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', 'side',
    null, 'case_plan', 'service', '{"text":"Private note of a duty","action":"x","obligor_kind":"agency"}');

select pg_temp.expect(
  (select count(*) = 1 from public.nora_case_requirements_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000b1')),
  'the mother sees the shared requirement and not the department''s private one');
select pg_temp.expect(
  (select count(*) = 1 from public.nora_case_requirement_terms_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000f1')),
  'the father sees only the shared requirement''s terms');
select pg_temp.expect_error(format(
  $q$select * from public.nora_record_case_requirement(%L, %L, 'shared', %L, 'order', 'other', '{"text":"x"}')$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', pg_temp.v('w_clause')),
  '23514', 'a shared requirement cannot rest on a private clause');
select pg_temp.expect_error(format(
  $q$select * from public.nora_record_case_requirement(%L, %L, 'side', %L, 'order', 'other', '{"text":"x"}')$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('w_clause')),
  '42501', 'another side''s private clause cannot be used, or seen to exist');
select pg_temp.expect_error(format(
  $q$select * from public.nora_record_case_requirement(%L, %L, 'shared', null, 'order', 'other', '{"text":"x"}')$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1'),
  '23514', 'basis order needs a clause');
select pg_temp.expect_error(format(
  $q$select * from public.nora_record_case_requirement(%L, %L, 'shared', %L, 'order', 'other', '{"text":"x"}')$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
  (select id from public.nora_case_order_clauses where version_id = pg_temp.v('v2') and change = 'removed')),
  '42501', 'a removed clause is not a source');

-- Terms: only the writing side supersedes them, and only through the
-- requirement.
select pg_temp.expect_error(format(
  $q$select public.nora_revise_case_requirement_terms(%L, %L, '{"text":"y"}')$q$,
  pg_temp.v('req'), '00000000-0000-4000-8000-0000000000a1'),
  '42501', 'another side cannot rewrite the terms; it disputes them');
insert into t values ('terms2', public.nora_revise_case_requirement_terms(
  pg_temp.v('req'), '00000000-0000-4000-8000-0000000000f1',
  '{"text":"Complete an AODA assessment by 2025-01-01","action":"Complete an AODA assessment","obligor_kind":"parent","verifier_side_kind":"agency","due":{"kind":"date","on":"2025-01-01"}}'));
select pg_temp.expect(
  (select count(*) = 2 from public.nora_case_requirement_terms where requirement_id = pg_temp.v('req')),
  'revised terms are linked to the requirement');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_entry(%L, %L, 'shared', 'requirement', '{"text":"z"}', %L);
     set constraints public.nora_case_entries_link_check immediate$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('terms2')),
  '23514', 'the generic route cannot supersede a requirement''s terms');
set constraints public.nora_case_entries_link_check deferred;
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_entry(%L, %L, 'shared', 'note', '{"text":"z"}', %L)$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('terms2')),
  '23514', 'terms are superseded only by terms');

-- 5. Stage claims. ------------------------------------------------------------
insert into t
  select 'claim', entry_id from public.nora_add_case_stage_claim(
    pg_temp.v('req'), '00000000-0000-4000-8000-0000000000a1', 'shared',
    'communicated', 'met', null,
    format('{"text":"Told him at the hearing","as_of":"2024-06-01","evidence":[{"case_document_id":"%s"}]}',
           pg_temp.v('doc_shared'))::jsonb, null);
select public.nora_respond_to_case_entry(pg_temp.v('claim'),
  '00000000-0000-4000-8000-0000000000f1', 'dispute', '{"text":"Never told"}');
select pg_temp.expect_error(format(
  $q$select public.nora_respond_to_case_entry(%L, %L, 'confirm', '{}')$q$,
  pg_temp.v('claim'), '00000000-0000-4000-8000-0000000000a1'),
  '23514', 'a side cannot confirm its own claim');
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_stage_claim(%L, %L, 'shared', 'required', 'met', null, '{"text":"x"}', null)$q$,
  pg_temp.v('req'), '00000000-0000-4000-8000-0000000000a1'),
  '23514', 'the required stage is the terms, not a claim');
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_stage_claim(%L, %L, 'shared', 'enabled', 'met', null, '{"text":"x"}', null)$q$,
  pg_temp.v('w_req'), '00000000-0000-4000-8000-0000000000a1'),
  '23514', 'a shared claim cannot sit on a private requirement');
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_stage_claim(%L, %L, 'side', 'enabled', 'met', null, '{"text":"x"}', null)$q$,
  pg_temp.v('w_req'), '00000000-0000-4000-8000-0000000000f1'),
  '42501', 'another side''s private requirement cannot be claimed on, or seen to exist');
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_stage_claim(%L, %L, 'shared', 'attempted', 'met', null, '{"text":"x","evidence":[{"case_document_id":"%s"}]}', null)$q$,
  pg_temp.v('req'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('doc_private')),
  '23514', 'a shared claim cannot cite a private document');
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_stage_claim(%L, %L, 'shared', 'attempted', 'met', null, '{"text":"x","evidence":[{"case_document_id":"%s"}]}', null)$q$,
  pg_temp.v('req'), '00000000-0000-4000-8000-0000000000a1', pg_temp.v('doc_private')),
  '42501', 'another side''s private document cannot be cited');
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_stage_claim(%L, %L, 'shared', 'enabled', 'met', null, '{"text":"x"}', %L)$q$,
  pg_temp.v('req'), '00000000-0000-4000-8000-0000000000a1', pg_temp.v('claim')),
  '23514', 'a correction stays on the same stage');
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_stage_claim(%L, %L, 'shared', 'communicated', 'not_met', null, '{"text":"x"}', %L)$q$,
  pg_temp.v('req'), '00000000-0000-4000-8000-0000000000f1', pg_temp.v('claim')),
  '23514', 'one side cannot correct another side''s claim');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_entry(%L, %L, 'shared', 'stage_claim', '{"text":"x"}', null);
     set constraints public.nora_case_entries_link_check immediate$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1'),
  '23514', 'the generic route cannot write a stage claim');
set constraints public.nora_case_entries_link_check deferred;

insert into t
  select 'claim2', entry_id from public.nora_add_case_stage_claim(
    pg_temp.v('req'), '00000000-0000-4000-8000-0000000000a1', 'shared',
    'communicated', 'met', null, '{"text":"Told him at the hearing, and in writing"}',
    pg_temp.v('claim'));
select pg_temp.expect(
  (select count(*) = 2 from public.nora_case_stage_claims_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000b1')),
  'a corrected claim keeps both entries on the record');
insert into t
  select 'f_draft', entry_id from public.nora_add_case_stage_claim(
    pg_temp.v('req'), '00000000-0000-4000-8000-0000000000f1', 'side',
    'attempted', 'met', null, '{"text":"private draft"}', null);
select pg_temp.expect(
  (select count(*) = 2 from public.nora_case_stage_claims_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000a1')),
  'the father''s private draft claim does not reach the department');
select pg_temp.expect(
  (select count(*) = 3 from public.nora_case_stage_claims_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000f1')),
  'the father sees his own draft');

-- 6. Leaving, closing, and client roles. --------------------------------------
select public.nora_remove_case_member(pg_temp.v('case'),
  '00000000-0000-4000-8000-0000000000b1',
  (select member_id from public.nora_case_memberships('00000000-0000-4000-8000-0000000000b1')));
select pg_temp.expect(
  (select count(*) = 0 from public.nora_case_requirements_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000b1'))
  and (select count(*) = 0 from public.nora_case_stage_claims_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000000b1')),
  'a removed member reads nothing');

reset role;
update public.nora_cases set status = 'closed' where id = pg_temp.v('case');
set local role service_role;
select pg_temp.expect_error(format(
  $q$select * from public.nora_add_case_stage_claim(%L, %L, 'shared', 'enabled', 'met', null, '{"text":"x"}', null)$q$,
  pg_temp.v('req'), '00000000-0000-4000-8000-0000000000a1'),
  '55000', 'a closed case takes no new claims');

reset role;
select pg_temp.expect(
  not has_table_privilege('authenticated', 'public.nora_case_stage_claims', 'select')
  and not has_table_privilege('anon', 'public.nora_case_orders', 'select')
  and not has_function_privilege('authenticated',
    'public.nora_case_requirements_for(uuid, uuid)', 'execute')
  and not has_function_privilege('anon',
    'public.nora_add_case_stage_claim(uuid, uuid, text, text, text, text, jsonb, uuid)', 'execute'),
  'client roles can neither read the tables nor call the functions');

-- 7. Deleting a case still takes its whole record with it. -------------------
delete from public.nora_cases where id = pg_temp.v('case');
set constraints all immediate;
select pg_temp.expect(
  not exists (select 1 from public.nora_case_orders where case_id = pg_temp.v('case'))
  and not exists (select 1 from public.nora_case_stage_claims where case_id = pg_temp.v('case'))
  and not exists (select 1 from public.nora_case_entries where case_id = pg_temp.v('case')),
  'a deleted case leaves no orders, claims or entries behind');

select 'nora-case-requirements.isolation: ok';

rollback;
