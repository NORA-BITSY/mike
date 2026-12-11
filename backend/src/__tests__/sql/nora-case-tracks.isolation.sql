-- Behavioural proof for backend/migrations/20261210_06_nora_case_tracks.sql.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-tracks.isolation.sql
--
-- One transaction, rolled back. Reaching "nora-case-tracks.isolation: ok"
-- means every expectation held.
--
-- The cast: a father, a caseworker on the agency side, and an outsider. A
-- second case shows that nothing crosses between cases.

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

-- Write a track entry as a user; returns the entry id.
create function pg_temp.track(p_user text, p_visibility text, p_kind text, p_body jsonb,
                              p_supersedes uuid default null)
returns uuid language sql as $$
  select public.nora_add_case_track_entry(pg_temp.v('case'),
    case p_user when 'father' then '00000000-0000-4000-8000-0000000000f1'::uuid
                when 'worker' then '00000000-0000-4000-8000-0000000000a1'::uuid
                else '00000000-0000-4000-8000-0000000000c1'::uuid end,
    p_visibility, p_kind, p_body, p_supersedes);
$$;

-- What a user may read through the phase 0 read path.
create function pg_temp.sees(p_user text, p_entry uuid) returns boolean language sql as $$
  select exists (
    select 1 from public.nora_case_entries_for(pg_temp.v('case'),
      case p_user when 'father' then '00000000-0000-4000-8000-0000000000f1'::uuid
                  else '00000000-0000-4000-8000-0000000000a1'::uuid end)
    where id = p_entry);
$$;

-- 1. A case with two sides, and a second case the worker is not on. --------
insert into t values ('case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000000f1', 'In re G.N.W.', 'us-wi', '2024JC000051',
  'parent', 'Father', 'party'));
select public.nora_accept_case_invitation(
  public.nora_invite_to_case(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    'worker@example.test', 'staff', false, null, 'agency', 'Department'),
  '00000000-0000-4000-8000-0000000000a1', 'worker@example.test');
insert into t values ('other_case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000000f1', 'In re someone else', 'us-wi', null,
  'parent', 'Father', 'party'));

insert into t
  select 'req_shared', requirement_id from public.nora_record_case_requirement(
    pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', 'shared', null, 'case_plan',
    'service', '{"action":"Complete parenting classes","obligor_kind":"parent"}');
insert into t
  select 'req_agency_private', requirement_id from public.nora_record_case_requirement(
    pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', 'side', null, 'case_plan',
    'service', '{"action":"Draft: consider TPR","obligor_kind":"agency"}');

-- 2. Visits: shared and private. --------------------------------------------
insert into t values ('visit1', pg_temp.track('father', 'shared', 'visit', jsonb_build_object(
  'text', 'Visit on 2025-10-08: cancelled (agency)', 'visit_key', '2025-10-08', 'on', '2025-10-08',
  'status', 'cancelled', 'cause', 'agency', 'requirement_id', pg_temp.v('req_shared'))));
select pg_temp.expect(pg_temp.sees('worker', pg_temp.v('visit1')),
  'the department sees the father''s shared visit');

insert into t values ('visit_draft', pg_temp.track('father', 'side', 'visit', jsonb_build_object(
  'visit_key', '2025-10-15', 'on', '2025-10-15', 'status', 'no_show', 'cause', 'provider')));
select pg_temp.expect(not pg_temp.sees('worker', pg_temp.v('visit_draft')),
  'the department does not see the father''s private visit');

select pg_temp.expect_error($q$select pg_temp.track('father', 'shared', 'visit',
  '{"visit_key":"2025-10-09","on":"2025-10-09","status":"cancelled"}')$q$,
  '23514', 'a visit that was not held says whose doing it was');
select pg_temp.expect_error($q$select pg_temp.track('father', 'shared', 'visit',
  '{"visit_key":"2025-10-09","on":"2025-10-10","status":"held"}')$q$,
  '23514', 'a visit key is the visit''s date');
select pg_temp.expect_error(format($q$select pg_temp.track('father', 'shared', 'visit',
  '{"visit_key":"2025-10-09","on":"2025-10-09","status":"held"}', %L)$q$, pg_temp.v('visit1')),
  '23514', 'a correction is of the same visit');
insert into t values ('visit1b', pg_temp.track('father', 'shared', 'visit', jsonb_build_object(
  'visit_key', '2025-10-08', 'on', '2025-10-08', 'status', 'held'), pg_temp.v('visit1')));
select pg_temp.expect_error(format($q$select pg_temp.track('worker', 'shared', 'visit',
  '{"visit_key":"2025-10-08","on":"2025-10-08","status":"held"}', %L)$q$, pg_temp.v('visit1b')),
  '23514', 'a side cannot correct another side''s visit');

-- 3. References: a shared entry never points at a private one. ---------------
select pg_temp.expect_error(format($q$select pg_temp.track('father', 'side', 'visit',
  '{"visit_key":"2025-10-20","on":"2025-10-20","status":"held","requirement_id":%s}')$q$,
  to_jsonb(pg_temp.v('req_agency_private')::text)),
  '23514', 'a side cannot refer to another side''s private requirement, even privately');

insert into t values ('barrier_private', pg_temp.track('father', 'side', 'barrier', jsonb_build_object(
  'category', 'transportation', 'text', 'No car', 'raised_on', '2025-09-01', 'status', 'open')));
insert into t values ('barrier', pg_temp.track('father', 'shared', 'barrier', jsonb_build_object(
  'category', 'transportation', 'text', 'Provider is 40 miles away', 'raised_on', '2025-09-01',
  'status', 'open', 'requirement_ids', jsonb_build_array(pg_temp.v('req_shared')))));
select pg_temp.expect(not pg_temp.sees('worker', pg_temp.v('barrier_private')),
  'the department does not see the father''s private barrier');

select pg_temp.expect_error(format($q$select pg_temp.track('worker', 'shared', 'assistance',
  '{"category":"payment","text":"Gas cards","offered_on":"2025-09-10","barrier_ids":[%s]}')$q$,
  to_jsonb(pg_temp.v('barrier_private')::text)),
  '23514', 'an offer cannot name another side''s private barrier');
select pg_temp.expect_error($q$select pg_temp.track('worker', 'shared', 'assistance',
  '{"category":"payment","text":"Gas cards","offered_on":"2025-09-10","barrier_ids":["00000000-0000-4000-8000-00000000dead"]}')$q$,
  '23514', 'and the refusal is the same as for a barrier that does not exist');
select pg_temp.expect_error(format($q$select pg_temp.track('father', 'shared', 'communication',
  '{"channel":"email","sent_on":"2025-09-01","subject":"x","barrier_ids":[%s]}')$q$,
  to_jsonb(pg_temp.v('barrier_private')::text)),
  '23514', 'a shared message cannot name the author''s own private barrier');
insert into t values ('msg_private', pg_temp.track('father', 'side', 'communication', jsonb_build_object(
  'channel', 'email', 'sent_on', '2025-09-01', 'subject', 'Draft',
  'barrier_ids', jsonb_build_array(pg_temp.v('barrier_private')))));
select pg_temp.expect_error(format($q$select pg_temp.track('father', 'shared', 'communication',
  '{"channel":"email","sent_on":"2025-09-01","subject":"x","barrier_ids":[%s]}')$q$,
  to_jsonb(pg_temp.v('visit1b')::text)),
  '23514', 'a barrier list names barriers, not visits');

insert into t values ('offer', pg_temp.track('worker', 'shared', 'assistance', jsonb_build_object(
  'category', 'payment', 'text', 'Gas cards', 'offered_on', '2025-09-10',
  'barrier_ids', jsonb_build_array(pg_temp.v('barrier')))));
insert into t values ('offer_private', pg_temp.track('worker', 'side', 'assistance', jsonb_build_object(
  'category', 'payment', 'text', 'Maybe a bus pass', 'offered_on', '2025-09-10')));
select pg_temp.expect_error(format($q$select pg_temp.track('father', 'shared', 'assistance_outcome',
  '{"assistance_id":%s,"outcome":"declined","on":"2025-09-11"}')$q$,
  to_jsonb(pg_temp.v('offer_private')::text)),
  '23514', 'an outcome cannot name another side''s private offer');
insert into t values ('outcome', pg_temp.track('father', 'shared', 'assistance_outcome', jsonb_build_object(
  'assistance_id', pg_temp.v('offer'), 'outcome', 'accepted', 'on', '2025-09-11')));
select pg_temp.expect_error(format($q$select pg_temp.track('father', 'shared', 'assistance_outcome',
  '{"assistance_id":%s,"outcome":"declined","on":"2025-09-12"}', %L)$q$,
  to_jsonb(pg_temp.v('barrier')::text), pg_temp.v('outcome')),
  '23514', 'an outcome names an offer, and a correction is of the same offer');

-- Across cases: the father is on both, and still cannot link them.
select pg_temp.expect_error(format($q$select public.nora_add_case_track_entry(%L,
  '00000000-0000-4000-8000-0000000000f1', 'shared', 'assistance_outcome',
  '{"assistance_id":%s,"outcome":"declined","on":"2025-09-12"}', null)$q$,
  pg_temp.v('other_case'), to_jsonb(pg_temp.v('offer')::text)),
  '23514', 'an entry cannot refer to a record of another case');

-- Withdrawn records cannot be referred to.
select public.nora_withdraw_case_entry(pg_temp.v('offer'), '00000000-0000-4000-8000-0000000000a1');
select pg_temp.expect_error(format($q$select pg_temp.track('father', 'shared', 'assistance_outcome',
  '{"assistance_id":%s,"outcome":"provided","on":"2025-09-20"}')$q$,
  to_jsonb(pg_temp.v('offer')::text)),
  '23514', 'a withdrawn offer takes no outcome');

-- 4. The generic entry path is bound by the same guard. ----------------------
select pg_temp.expect_error(format($q$select public.nora_add_case_entry(%L,
  '00000000-0000-4000-8000-0000000000a1', 'shared', 'assistance',
  '{"category":"payment","text":"x","offered_on":"2025-09-10","barrier_ids":[%s]}', null)$q$,
  pg_temp.v('case'), to_jsonb(pg_temp.v('barrier_private')::text)),
  '23514', 'nora_add_case_entry cannot write a reference the track function would refuse');
select pg_temp.expect_error(format($q$select public.nora_add_case_entry(%L,
  '00000000-0000-4000-8000-0000000000f1', 'shared', 'visitation_change',
  '{"change":"suspended","effective_on":"2025-09-25","authority":"agency_decision"}', null)$q$,
  pg_temp.v('case')),
  '23514', 'a suspension needs a reason on every path');

-- Phase 0 free-text barriers stay valid, and are not track entries.
insert into t values ('free_barrier', public.nora_add_case_entry(pg_temp.v('case'),
  '00000000-0000-4000-8000-0000000000f1', 'shared', 'barrier', '{"text":"free text"}', null));
select pg_temp.expect_error(format($q$select pg_temp.track('father', 'shared', 'barrier',
  '{"category":"housing","text":"x","raised_on":"2025-09-01","status":"open"}', %L)$q$,
  pg_temp.v('free_barrier')),
  '23514', 'a structured barrier does not supersede a free-text one');
select pg_temp.expect_error($q$select pg_temp.track('father', 'shared', 'barrier', '{"text":"free"}')$q$,
  '22023', 'the track function writes structured barriers only');

-- 5. Seats and documents. ----------------------------------------------------
select pg_temp.expect_error($q$select pg_temp.track('outsider', 'shared', 'visit',
  '{"visit_key":"2025-10-08","on":"2025-10-08","status":"held"}')$q$,
  '42501', 'someone not on the case writes nothing');
select pg_temp.expect_error($q$select pg_temp.track('father', 'shared', 'visit',
  '{"visit_key":"2025-10-08","on":"2025-10-08","status":"held","evidence":[{"case_document_id":"00000000-0000-4000-8000-00000000dead"}]}')$q$,
  '42501', 'evidence names a document of the case');
select pg_temp.expect_error($q$select pg_temp.track('father', 'shared', 'note', '{"text":"x"}')$q$,
  '22023', 'the track function writes track kinds only');

-- 6. Visitation changes and permanency goals. --------------------------------
insert into t
  select 'order', order_id from public.nora_record_case_order(
    pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', 'shared', 'permanency',
    'Permanency hearing order', '2025-11-24', null, null,
    '[{"clause_key":"1","position":1,"text":"Goal: reunification, concurrent adoption"}]');
insert into t values ('goal', pg_temp.track('worker', 'shared', 'permanency_goal', jsonb_build_object(
  'goal', 'reunification', 'concurrent_goal', 'adoption', 'set_on', '2025-11-24',
  'source', 'court_order', 'order_id', pg_temp.v('order'))));
select pg_temp.expect(pg_temp.sees('father', pg_temp.v('goal')), 'the father sees the department''s goal');
select pg_temp.expect_error($q$select pg_temp.track('worker', 'shared', 'permanency_goal',
  '{"goal":"tpr","set_on":"2025-11-24","source":"court_order"}')$q$,
  '23514', 'a goal is one of the listed goals');
insert into t values ('suspension', pg_temp.track('worker', 'shared', 'visitation_change', jsonb_build_object(
  'change', 'suspended', 'effective_on', '2025-09-25', 'authority', 'agency_decision',
  'reason', 'Memo suspending visitation')));
select pg_temp.expect_error(format($q$select pg_temp.track('father', 'shared', 'visitation_change',
  '{"change":"reinstated","effective_on":"2025-10-10","authority":"court_order"}', %L)$q$,
  pg_temp.v('suspension')),
  '23514', 'the father cannot correct the department''s change; he disputes it instead');

reset role;
select 'nora-case-tracks.isolation: ok' as result;
rollback;
