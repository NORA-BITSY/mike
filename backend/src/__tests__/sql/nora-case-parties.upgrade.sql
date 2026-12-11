-- Behavioural proof for backend/migrations/20261211_11_nora_case_parties.sql:
-- cases that exist before party roles keep working, and their sides get the
-- role their kind meant in the CHIPS cases they were made for.
--
-- Run it against a database that does NOT yet have the migration (the real
-- upgrade proof), or one that already has it (the migration is re-runnable,
-- so the same expectations hold):
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-parties.upgrade.sql
--
-- Everything runs in one transaction that is rolled back. Reaching
-- "nora-case-parties.upgrade: ok" means every expectation held.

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
  ('00000000-0000-4000-8000-0000000008a1', 'old-parties@example.test');

create temporary table t (k text primary key, v uuid) on commit drop;

-- 1. A case opened before the migration. ---------------------------------------
insert into t values ('old', public.nora_create_case(
  '00000000-0000-4000-8000-0000000008a1', 'In re J.D.', 'us-wi', '2099JC000451',
  'parent', 'Father', 'party', 'chips'));
-- On an already-migrated database the new side starts with no role, as an
-- old one did; clear it so the backfill below is what is being proved.
do $$ begin
  if exists (select 1 from information_schema.columns
             where table_schema = 'public' and table_name = 'nora_case_sides'
               and column_name = 'party_role') then
    execute 'update public.nora_case_sides set party_role = null where case_id = (select v from t where k = ''old'')';
  end if;
end $$;

create temporary table before_seat on commit drop as
  select * from public.nora_case_memberships('00000000-0000-4000-8000-0000000008a1',
                                             (select v from t where k = 'old'));

-- 2. The migration. -----------------------------------------------------------
\ir ../../../migrations/20261211_11_nora_case_parties.sql

-- 3. The old side has the CHIPS role of its kind; its seat reads the same. -----
select pg_temp.expect(
  (select party_role from public.nora_case_sides
    where case_id = (select v from t where k = 'old')) = 'respondent',
  'a parent side from before the migration is the respondent');

select pg_temp.expect(
  (select count(*) from before_seat b
     join public.nora_case_memberships('00000000-0000-4000-8000-0000000008a1',
                                       (select v from t where k = 'old')) a
       on (a.case_id, a.title, a.jurisdiction, a.case_number, a.status, a.member_id,
           a.side_id, a.side_kind, a.side_label, a.role, a.is_admin, a.case_type)
        = (b.case_id, b.title, b.jurisdiction, b.case_number, b.status, b.member_id,
           b.side_id, b.side_kind, b.side_label, b.role, b.is_admin, b.case_type)) = 1,
  'the membership gate returns the same seat');

select pg_temp.expect(
  not exists (select 1 from public.nora_case_parties where case_id = (select v from t where k = 'old')),
  'an existing case has no party rows until someone adds one');

-- 4. Older callers still create cases; new case types are accepted. ----------
insert into t values ('seven', public.nora_create_case(
  '00000000-0000-4000-8000-0000000008a1', 'Sample v. Lender', 'us-wi', null,
  'parent', 'Borrower', 'party'));
insert into t values ('consumer', public.nora_create_case(
  '00000000-0000-4000-8000-0000000008a1', 'Sample v. Collector', 'us-wi', null,
  'parent', 'Debtor', 'party', 'consumer'));
select pg_temp.expect(
  (select case_type from public.nora_cases where id = (select v from t where k = 'consumer')) = 'consumer',
  'a new case type is accepted');
select pg_temp.expect_error(
  $q$select public.nora_create_case('00000000-0000-4000-8000-0000000008a1', 'X', 'us-wi', null,
       'parent', 'Me', 'party', 'criminal')$q$,
  '23514', 'an unknown case type is still refused');
select pg_temp.expect_error(
  $q$update public.nora_case_sides set party_role = 'villain'
     where case_id = (select v from t where k = 'seven')$q$,
  '23514', 'an unknown party role is refused');

select 'nora-case-parties.upgrade: ok' as result;

rollback;
