-- Behavioural proof for backend/migrations/20261209_01_nora_cases.sql.
--
-- Run against a database that already has the schema (a local Supabase stack,
-- or any Postgres with auth.users and the anon/authenticated/service_role
-- roles):
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-cases.isolation.sql
--
-- Everything runs in one transaction that is rolled back, so it leaves no
-- rows behind. Any failed expectation raises and stops the script; reaching
-- "nora-cases.isolation: ok" means every expectation held.
--
-- The cast: a father and his lawyer on one side, a caseworker on the agency
-- side, a mother on a third, and an outsider on none.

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
  ('00000000-0000-4000-8000-0000000000f2', 'lawyer@example.test'),
  ('00000000-0000-4000-8000-0000000000a1', 'worker@example.test'),
  ('00000000-0000-4000-8000-0000000000b1', 'mother@example.test'),
  ('00000000-0000-4000-8000-0000000000c1', 'outsider@example.test');

create temporary table t (k text primary key, v uuid) on commit drop;
grant all on t to service_role;

-- The backend connects as service_role; everything below runs as it does.
set local role service_role;

-- 1. Father opens the case and is admin of his own side. ---------------------
insert into t values ('case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000000f1', 'In re G.N.W.', 'us-wi', '2024JC000051',
  'parent', 'Father', 'party'));

select pg_temp.expect(
  (select count(*) = 1 and bool_and(is_admin and side_kind = 'parent')
   from public.nora_case_memberships('00000000-0000-4000-8000-0000000000f1')),
  'creator is the admin member of the side he named');
select pg_temp.expect(
  (select count(*) = 0
   from public.nora_case_memberships('00000000-0000-4000-8000-0000000000c1',
                                     (select v from t where k = 'case'))),
  'an outsider has no membership row: the gate answers not found');

insert into t
  select 'father_side', side_id
  from public.nora_case_memberships('00000000-0000-4000-8000-0000000000f1');

-- 2. Roles must fit the side. ------------------------------------------------
select pg_temp.expect_error(format(
  $q$select public.nora_create_case(%L, 'x', 'us-wi', null, 'parent', 'Father', 'judicial_officer')$q$,
  '00000000-0000-4000-8000-0000000000f1'),
  '23514', 'a judicial officer cannot sit on a parent side');

-- 3. Invitations: consent, confirmed email, own side or a new side. -----------
insert into t values ('inv_lawyer', public.nora_invite_to_case(
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1',
  'Lawyer@Example.test', 'counsel', false,
  (select v from t where k = 'father_side'), null, null));
insert into t values ('inv_worker', public.nora_invite_to_case(
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1',
  'worker@example.test', 'staff', false, null, 'agency', 'Department'));
insert into t values ('inv_mother', public.nora_invite_to_case(
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1',
  'mother@example.test', 'party', false, null, 'parent', 'Mother'));

select pg_temp.expect(
  (select count(*) = 1
   from public.nora_case_memberships('00000000-0000-4000-8000-0000000000f1')),
  'a pending invitation grants nothing');
select pg_temp.expect_error(format(
  $q$select public.nora_accept_case_invitation(%L, %L, 'worker@example.test')$q$,
  (select v from t where k = 'inv_lawyer'), '00000000-0000-4000-8000-0000000000a1'),
  '42501', 'an invitation cannot be accepted by a different address');
select pg_temp.expect_error(format(
  $q$select public.nora_accept_case_invitation(%L, %L, '')$q$,
  (select v from t where k = 'inv_lawyer'), '00000000-0000-4000-8000-0000000000f2'),
  '42501', 'an unconfirmed address accepts nothing');
select pg_temp.expect_error(format(
  $q$select public.nora_invite_to_case(%L, %L, 'x@example.test', 'counsel', false, null, 'parent', 'father')$q$,
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1'),
  '23505', 'two sides of a case cannot share a label');

select public.nora_accept_case_invitation(
  (select v from t where k = 'inv_lawyer'), '00000000-0000-4000-8000-0000000000f2', 'lawyer@example.test');
select public.nora_accept_case_invitation(
  (select v from t where k = 'inv_worker'), '00000000-0000-4000-8000-0000000000a1', 'worker@example.test');
select public.nora_accept_case_invitation(
  (select v from t where k = 'inv_mother'), '00000000-0000-4000-8000-0000000000b1', 'mother@example.test');

insert into t
  select 'agency_side', side_id
  from public.nora_case_memberships('00000000-0000-4000-8000-0000000000a1');

select pg_temp.expect(
  (select is_admin from public.nora_case_memberships('00000000-0000-4000-8000-0000000000a1')),
  'the first person onto a new side is its admin');
select pg_temp.expect_error(format(
  $q$select public.nora_accept_case_invitation(%L, %L, 'lawyer@example.test')$q$,
  (select v from t where k = 'inv_lawyer'), '00000000-0000-4000-8000-0000000000f2'),
  '55000', 'an accepted invitation cannot be used twice');
select pg_temp.expect_error(format(
  $q$select public.nora_invite_to_case(%L, %L, 'spy@example.test', 'staff', false, %L, null, null)$q$,
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1',
  (select v from t where k = 'agency_side')),
  '42501', 'the father cannot add someone to the agency side');
select pg_temp.expect_error(format(
  $q$select public.nora_invite_to_case(%L, %L, 'friend@example.test', 'counsel', false, %L, null, null)$q$,
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f2',
  (select v from t where k = 'father_side')),
  '42501', 'a member who is not an admin cannot invite');

-- 4. The record: shared entries reach everyone, private ones stay home. ------
insert into t values ('e_father_shared', public.nora_add_case_entry(
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1',
  'shared', 'statement', '{"text":"Completed the assessment on 3 March."}', null));
insert into t values ('e_father_private', public.nora_add_case_entry(
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1',
  'side', 'note', '{"text":"Ask counsel about the visitation order."}', null));
insert into t values ('e_agency_private', public.nora_add_case_entry(
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000a1',
  'side', 'note', '{"text":"Supervisor review pending."}', null));
insert into t values ('e_agency_shared', public.nora_add_case_entry(
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000a1',
  'shared', 'requirement', '{"text":"Attend four consecutive meetings."}', null));

select pg_temp.expect(
  (select count(*) = 3
      and bool_or(id = (select v from t where k = 'e_father_private'))
      and not bool_or(id = (select v from t where k = 'e_agency_private'))
   from public.nora_case_entries_for((select v from t where k = 'case'),
                                     '00000000-0000-4000-8000-0000000000f1')),
  'the father reads both shared entries and his own private note, not the agency''s');
select pg_temp.expect(
  (select count(*) = 3
      and bool_or(id = (select v from t where k = 'e_father_private'))
   from public.nora_case_entries_for((select v from t where k = 'case'),
                                     '00000000-0000-4000-8000-0000000000f2')),
  'his lawyer, on the same side, reads the father''s private note');
select pg_temp.expect(
  (select count(*) = 3
      and bool_or(id = (select v from t where k = 'e_agency_private'))
      and not bool_or(id = (select v from t where k = 'e_father_private'))
   from public.nora_case_entries_for((select v from t where k = 'case'),
                                     '00000000-0000-4000-8000-0000000000a1')),
  'the caseworker reads the agency''s private note, not the father''s');
select pg_temp.expect(
  (select count(*) = 2 and bool_and(visibility = 'shared')
   from public.nora_case_entries_for((select v from t where k = 'case'),
                                     '00000000-0000-4000-8000-0000000000b1')),
  'the mother, a third side, reads only the shared record');
select pg_temp.expect(
  (select count(*) = 0
   from public.nora_case_entries_for((select v from t where k = 'case'),
                                     '00000000-0000-4000-8000-0000000000c1')),
  'an outsider reads nothing');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_entry(%L, %L, 'shared', 'note', '{}', null)$q$,
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000c1'),
  '42501', 'an outsider cannot write to the record');

-- 5. Nobody writes as another side, even with the service role's reach. ------
select pg_temp.expect_error(format(
  $q$insert into public.nora_case_entries (case_id, side_id, author_user_id, visibility, kind, body)
     values (%L, %L, %L, 'shared', 'statement', '{"text":"forged"}')$q$,
  (select v from t where k = 'case'), (select v from t where k = 'agency_side'),
  '00000000-0000-4000-8000-0000000000f1'),
  '42501', 'an entry under the agency side cannot carry the father as author');

-- 6. Append-only: no edits, no deletes, one withdrawal, same-side only. ------
select pg_temp.expect_error(format(
  $q$update public.nora_case_entries set body = '{"text":"rewritten"}' where id = %L$q$,
  (select v from t where k = 'e_agency_shared')),
  '23514', 'an entry''s text cannot be edited');
select pg_temp.expect_error(format(
  $q$update public.nora_case_entries set visibility = 'shared' where id = %L$q$,
  (select v from t where k = 'e_agency_private')),
  '23514', 'a private entry cannot be flipped to shared');
select pg_temp.expect_error(format(
  $q$delete from public.nora_case_entries where id = %L$q$,
  (select v from t where k = 'e_agency_shared')),
  '23514', 'an entry cannot be deleted');
select pg_temp.expect_error(format(
  $q$select public.nora_withdraw_case_entry(%L, %L)$q$,
  (select v from t where k = 'e_agency_shared'), '00000000-0000-4000-8000-0000000000f1'),
  '42501', 'the father cannot withdraw the agency''s entry');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_entry(%L, %L, 'shared', 'statement', '{"text":"x"}', %L)$q$,
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1',
  (select v from t where k = 'e_agency_shared')),
  '23514', 'the father cannot supersede the agency''s entry');

insert into t values ('e_father_v2', public.nora_add_case_entry(
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f2',
  'shared', 'statement', '{"text":"Completed the assessment on 4 March."}',
  (select v from t where k = 'e_father_shared')));
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_entry(%L, %L, 'shared', 'statement', '{"text":"again"}', %L)$q$,
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1',
  (select v from t where k = 'e_father_shared')),
  '23505', 'an entry has at most one successor');

-- 7. Responses: other sides only, shared entries only, append-only. ----------
insert into t values ('r_confirm', public.nora_respond_to_case_entry(
  (select v from t where k = 'e_father_v2'), '00000000-0000-4000-8000-0000000000a1',
  'confirm', '{}'));
select pg_temp.expect_error(format(
  $q$select public.nora_respond_to_case_entry(%L, %L, 'confirm', '{}')$q$,
  (select v from t where k = 'e_father_v2'), '00000000-0000-4000-8000-0000000000f2'),
  '23514', 'a side cannot confirm its own entry, through a second member either');
select pg_temp.expect_error(format(
  $q$select public.nora_respond_to_case_entry(%L, %L, 'dispute', '{}')$q$,
  (select v from t where k = 'e_agency_private'), '00000000-0000-4000-8000-0000000000f1'),
  '42501', 'another side''s private entry looks like no entry at all');
select pg_temp.expect_error(format(
  $q$update public.nora_case_entry_responses set response = 'dispute' where id = %L$q$,
  (select v from t where k = 'r_confirm')),
  '23514', 'a confirmation cannot be turned into a dispute');
select pg_temp.expect(
  (select count(*) = 1
   from public.nora_case_entry_responses_for((select v from t where k = 'case'),
                                             '00000000-0000-4000-8000-0000000000b1')),
  'every side sees who confirmed what');
select pg_temp.expect(
  (select count(*) = 0
   from public.nora_case_entry_responses_for((select v from t where k = 'case'),
                                             '00000000-0000-4000-8000-0000000000c1')),
  'an outsider sees no responses');

select public.nora_withdraw_case_entry(
  (select v from t where k = 'e_agency_shared'), '00000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error(format(
  $q$select public.nora_withdraw_case_entry(%L, %L)$q$,
  (select v from t where k = 'e_agency_shared'), '00000000-0000-4000-8000-0000000000a1'),
  '55000', 'an entry is withdrawn once');
select pg_temp.expect_error(format(
  $q$update public.nora_case_entries set withdrawn_at = null, withdrawn_by = null where id = %L$q$,
  (select v from t where k = 'e_agency_shared')),
  '23514', 'a withdrawal cannot be undone');
select pg_temp.expect_error(format(
  $q$select public.nora_respond_to_case_entry(%L, %L, 'dispute', '{}')$q$,
  (select v from t where k = 'e_agency_shared'), '00000000-0000-4000-8000-0000000000f1'),
  '55000', 'a withdrawn entry cannot be disputed');
select pg_temp.expect(
  (select count(*) = 1
   from public.nora_case_entries_for((select v from t where k = 'case'),
                                     '00000000-0000-4000-8000-0000000000b1')
   where id = (select v from t where k = 'e_agency_shared') and withdrawn_at is not null),
  'a withdrawn entry stays on the record, marked withdrawn');

-- 8. Leaving a side is permanent for that case. ------------------------------
select pg_temp.expect_error(format(
  $q$select public.nora_remove_case_member(%L, %L, (select member_id from public.nora_case_memberships(%L)))$q$,
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000a1',
  '00000000-0000-4000-8000-0000000000f2'),
  '42501', 'the caseworker cannot remove the father''s lawyer');
select pg_temp.expect_error(format(
  $q$select public.nora_remove_case_member(%L, %L, (select member_id from public.nora_case_memberships(%L)))$q$,
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1',
  '00000000-0000-4000-8000-0000000000f1'),
  '23514', 'the only admin cannot leave a side that still has members');

select public.nora_remove_case_member(
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1',
  (select member_id from public.nora_case_memberships('00000000-0000-4000-8000-0000000000f2')));

select pg_temp.expect(
  (select count(*) = 0
   from public.nora_case_entries_for((select v from t where k = 'case'),
                                     '00000000-0000-4000-8000-0000000000f2')),
  'a removed member reads nothing, shared entries included');
select pg_temp.expect_error(format(
  $q$delete from public.nora_case_members where user_id = %L$q$,
  '00000000-0000-4000-8000-0000000000f2'),
  '23514', 'a membership is tombstoned, never deleted');
select pg_temp.expect_error(format(
  $q$update public.nora_case_members set side_id = %L where user_id = %L$q$,
  (select v from t where k = 'agency_side'), '00000000-0000-4000-8000-0000000000f2'),
  '23514', 'a membership cannot be moved to another side');

-- The agency now invites the father's former lawyer onto its own side.
insert into t values ('inv_switch', public.nora_invite_to_case(
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000a1',
  'lawyer@example.test', 'counsel', false,
  (select v from t where k = 'agency_side'), null, null));
select pg_temp.expect_error(format(
  $q$select public.nora_accept_case_invitation(%L, %L, 'lawyer@example.test')$q$,
  (select v from t where k = 'inv_switch'), '00000000-0000-4000-8000-0000000000f2'),
  '23505', 'someone who was on one side can never join another side of the same case');

select pg_temp.expect_error(format(
  $q$delete from public.nora_case_sides where id = %L$q$,
  (select v from t where k = 'agency_side')),
  '23514', 'a side that has spoken cannot be deleted while the case exists');

-- 9. Closing the case stops new entries. -------------------------------------
update public.nora_cases set status = 'closed' where id = (select v from t where k = 'case');
select pg_temp.expect_error(format(
  $q$select public.nora_add_case_entry(%L, %L, 'shared', 'note', '{}', null)$q$,
  (select v from t where k = 'case'), '00000000-0000-4000-8000-0000000000f1'),
  '55000', 'a closed case takes no new entries');

-- 10. Deleting the case takes its whole record with it, guards standing aside.
delete from public.nora_cases where id = (select v from t where k = 'case');
select pg_temp.expect(
  (select count(*) = 0 from public.nora_case_entries)
  and (select count(*) = 0 from public.nora_case_entry_responses)
  and (select count(*) = 0 from public.nora_case_members)
  and (select count(*) = 0 from public.nora_case_invitations)
  and (select count(*) = 0 from public.nora_case_sides),
  'deleting a case removes sides, members, invitations, entries and responses');

reset role;

-- 11. Direct client roles reach none of it. ----------------------------------
set local role authenticated;
select pg_temp.expect_error($q$select count(*) from public.nora_case_entries$q$,
  '42501', 'authenticated cannot read entries directly');
select pg_temp.expect_error(
  $q$select * from public.nora_case_entries_for(gen_random_uuid(), gen_random_uuid())$q$,
  '42501', 'authenticated cannot call the read function');
reset role;
set local role anon;
select pg_temp.expect_error($q$select count(*) from public.nora_cases$q$,
  '42501', 'anon cannot read cases');
reset role;

select 'nora-cases.isolation: ok' as result;

rollback;
