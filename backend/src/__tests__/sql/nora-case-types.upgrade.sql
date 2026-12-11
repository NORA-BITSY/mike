-- Behavioural proof for backend/migrations/20261211_04_nora_case_types.sql:
-- cases that exist before case types keep working, unchanged, as CHIPS cases.
--
-- Run it against a database that does NOT yet have the migration (the real
-- upgrade proof), or one that already has it (the migration is re-runnable,
-- so the same expectations hold):
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-types.upgrade.sql
--
-- Everything runs in one transaction that is rolled back. Reaching
-- "nora-case-types.upgrade: ok" means every expectation held.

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
  ('00000000-0000-4000-8000-0000000007f1', 'old-case@example.test'),
  ('00000000-0000-4000-8000-0000000007f2', 'new-case@example.test');

create temporary table t (k text primary key, v uuid) on commit drop;

-- 1. A case opened the old way, before the migration: seven arguments. ------
insert into t values ('old', public.nora_create_case(
  '00000000-0000-4000-8000-0000000007f1', 'In re A.B.', 'us-wi', '2099JC000451',
  'parent', 'Father', 'party'));

create temporary table before_seat on commit drop as
  select * from public.nora_case_memberships('00000000-0000-4000-8000-0000000007f1',
                                             (select v from t where k = 'old'));

-- 2. The migration. -----------------------------------------------------------
\ir ../../../migrations/20261211_04_nora_case_types.sql

-- 3. The old case is a CHIPS case, and its seat reads exactly as before. ------
select pg_temp.expect(
  (select case_type from public.nora_cases where id = (select v from t where k = 'old')) = 'chips',
  'a case from before the migration is a chips case');

select pg_temp.expect(
  (select count(*) from before_seat b
     join public.nora_case_memberships('00000000-0000-4000-8000-0000000007f1',
                                       (select v from t where k = 'old')) a
       on (a.case_id, a.title, a.jurisdiction, a.case_number, a.status, a.member_id,
           a.side_id, a.side_kind, a.side_label, a.role, a.is_admin)
        = (b.case_id, b.title, b.jurisdiction, b.case_number, b.status, b.member_id,
           b.side_id, b.side_kind, b.side_label, b.role, b.is_admin)
     where a.case_type = 'chips') = 1,
  'the membership gate returns the same seat, now with case_type chips');

-- 4. A caller that still sends seven arguments gets a CHIPS case. -------------
insert into t values ('seven', public.nora_create_case(
  '00000000-0000-4000-8000-0000000007f2', 'In re C.D.', 'us-wi', null,
  'parent', 'Mother', 'party'));
select pg_temp.expect(
  (select case_type from public.nora_cases where id = (select v from t where k = 'seven')) = 'chips',
  'seven arguments still create a chips case');

-- 5. A new case names its type; an unknown type is refused. -------------------
insert into t values ('eviction', public.nora_create_case(
  '00000000-0000-4000-8000-0000000007f2', 'Smith v. Jones', 'us-wi', null,
  'parent', 'Tenant', 'party', 'housing_eviction'));
select pg_temp.expect(
  (select case_type from public.nora_case_memberships('00000000-0000-4000-8000-0000000007f2',
                                                      (select v from t where k = 'eviction'))) = 'housing_eviction',
  'a new case keeps the type it was created with');
select pg_temp.expect_error(
  $q$select public.nora_create_case('00000000-0000-4000-8000-0000000007f2', 'X', 'us-wi', null,
       'parent', 'Me', 'party', 'criminal')$q$,
  '23514', 'an unknown case type is refused');

-- 6. Neither function is open to a browser session. ---------------------------
set local role authenticated;
select pg_temp.expect_error(
  $q$select public.nora_create_case('00000000-0000-4000-8000-0000000007f2', 'X', 'us-wi', null,
       'parent', 'Me', 'party', 'family')$q$,
  '42501', 'authenticated cannot create a case directly');
select pg_temp.expect_error(
  $q$select * from public.nora_case_memberships('00000000-0000-4000-8000-0000000007f2', null)$q$,
  '42501', 'authenticated cannot call the membership gate');
reset role;

select 'nora-case-types.upgrade: ok' as result;

rollback;
