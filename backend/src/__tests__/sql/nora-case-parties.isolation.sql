-- Behavioural proof for the party rules in
-- backend/migrations/20261211_12_nora_case_parties.sql.
--
-- Run against a database that already has the schema:
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-parties.isolation.sql
--
-- Everything runs in one transaction that is rolled back. Reaching
-- "nora-case-parties.isolation: ok" means every expectation held.
--
-- The cast (all made up): a tenant who opened the case, a helper on the
-- tenant's side, a landlord's lawyer on the landlord side, a court side
-- nobody has joined, a tenant helper who was removed, and an outsider.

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
  ('00000000-0000-4000-8000-0000000008b1', 'tenant@example.test'),
  ('00000000-0000-4000-8000-0000000008b2', 'helper@example.test'),
  ('00000000-0000-4000-8000-0000000008b3', 'landlord-counsel@example.test'),
  ('00000000-0000-4000-8000-0000000008b4', 'former-helper@example.test'),
  ('00000000-0000-4000-8000-0000000008b5', 'outsider@example.test');

create temporary table t (k text primary key, v uuid) on commit drop;

insert into t values ('case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000008b1', 'Sample Holdings v. Doe', 'us-wi', null,
  'parent', 'Tenant', 'party', 'housing_eviction'));
insert into t select 'tenant_side', id from public.nora_case_sides where case_id = (select v from t where k = 'case');

insert into public.nora_case_sides (case_id, kind, label, created_by)
values ((select v from t where k = 'case'), 'agency', 'Landlord', '00000000-0000-4000-8000-0000000008b3');
insert into t select 'landlord_side', id from public.nora_case_sides
  where case_id = (select v from t where k = 'case') and label = 'Landlord';
insert into public.nora_case_sides (case_id, kind, label, created_by)
values ((select v from t where k = 'case'), 'court', 'Court', '00000000-0000-4000-8000-0000000008b1');
insert into t select 'court_side', id from public.nora_case_sides
  where case_id = (select v from t where k = 'case') and label = 'Court';

insert into public.nora_case_members (case_id, side_id, user_id, role, is_admin) values
  ((select v from t where k = 'case'), (select v from t where k = 'tenant_side'), '00000000-0000-4000-8000-0000000008b2', 'advocate', false),
  ((select v from t where k = 'case'), (select v from t where k = 'landlord_side'), '00000000-0000-4000-8000-0000000008b3', 'counsel', true),
  ((select v from t where k = 'case'), (select v from t where k = 'tenant_side'), '00000000-0000-4000-8000-0000000008b4', 'advocate', false);
update public.nora_case_members set removed_at = now()
  where user_id = '00000000-0000-4000-8000-0000000008b4';

-- 1. Naming parties ------------------------------------------------------------
insert into t values ('tenant_party', public.nora_add_case_party(
  '00000000-0000-4000-8000-0000000008b2', (select v from t where k = 'case'),
  (select v from t where k = 'tenant_side'), 'Jane Q. Sample', 'person', 'tenant'));
select pg_temp.expect(
  (select added_by from public.nora_case_parties where id = (select v from t where k = 'tenant_party'))
    = '00000000-0000-4000-8000-0000000008b2',
  'a member names a party on their own side and is recorded as adding it');

insert into t values ('court_party', public.nora_add_case_party(
  '00000000-0000-4000-8000-0000000008b1', (select v from t where k = 'case'),
  (select v from t where k = 'court_side'), 'Sample County Circuit Court', 'government', 'court'));
select pg_temp.expect(
  (select v from t where k = 'court_party') is not null,
  'any member may name a party on a side nobody has joined');

select pg_temp.expect_error(
  $q$select public.nora_add_case_party('00000000-0000-4000-8000-0000000008b1',
       (select v from t where k = 'case'), (select v from t where k = 'landlord_side'),
       'Someone Else', 'organization', 'landlord')$q$,
  '42501', 'a side with members names its own parties');
select pg_temp.expect_error(
  $q$select public.nora_add_case_party('00000000-0000-4000-8000-0000000008b5',
       (select v from t where k = 'case'), (select v from t where k = 'court_side'),
       'X', 'person', null)$q$,
  '42501', 'an outsider cannot name a party');
select pg_temp.expect_error(
  $q$select public.nora_add_case_party('00000000-0000-4000-8000-0000000008b4',
       (select v from t where k = 'case'), (select v from t where k = 'tenant_side'),
       'X', 'person', null)$q$,
  '42501', 'a removed member cannot name a party');
select pg_temp.expect_error(
  $q$select public.nora_add_case_party('00000000-0000-4000-8000-0000000008b1',
       (select v from t where k = 'case'), (select v from t where k = 'tenant_side'),
       '   ', 'person', null)$q$,
  '23514', 'a blank name is refused');
select pg_temp.expect_error(
  $q$select public.nora_add_case_party('00000000-0000-4000-8000-0000000008b1',
       (select v from t where k = 'case'), gen_random_uuid(), 'X', 'person', null)$q$,
  '22023', 'a side from nowhere is refused');

-- 2. Removing parties ----------------------------------------------------------
select pg_temp.expect_error(
  $q$select public.nora_remove_case_party('00000000-0000-4000-8000-0000000008b3',
       (select v from t where k = 'case'), (select v from t where k = 'tenant_party'))$q$,
  '42501', 'another side cannot remove a party it did not name');
select pg_temp.expect_error(
  $q$select public.nora_remove_case_party('00000000-0000-4000-8000-0000000008b5',
       (select v from t where k = 'case'), (select v from t where k = 'tenant_party'))$q$,
  '42501', 'an outsider cannot remove a party');
select public.nora_remove_case_party('00000000-0000-4000-8000-0000000008b1',
  (select v from t where k = 'case'), (select v from t where k = 'tenant_party'));
select pg_temp.expect(
  (select removed_by from public.nora_case_parties where id = (select v from t where k = 'tenant_party'))
    = '00000000-0000-4000-8000-0000000008b1',
  'a member of the side removes its party; the row stays with who removed it');
select pg_temp.expect_error(
  $q$select public.nora_remove_case_party('00000000-0000-4000-8000-0000000008b1',
       (select v from t where k = 'case'), (select v from t where k = 'tenant_party'))$q$,
  '55000', 'a party is removed once');

-- 3. Side roles ----------------------------------------------------------------
select public.nora_set_case_side_role('00000000-0000-4000-8000-0000000008b1',
  (select v from t where k = 'case'), (select v from t where k = 'tenant_side'), 'tenant');
select pg_temp.expect(
  (select party_role from public.nora_case_sides where id = (select v from t where k = 'tenant_side')) = 'tenant',
  'a side sets its own role');
select pg_temp.expect_error(
  $q$select public.nora_set_case_side_role('00000000-0000-4000-8000-0000000008b1',
       (select v from t where k = 'case'), (select v from t where k = 'landlord_side'), 'tenant')$q$,
  '42501', 'a side with members sets its own role');
select pg_temp.expect_error(
  $q$select public.nora_set_case_side_role('00000000-0000-4000-8000-0000000008b5',
       (select v from t where k = 'case'), (select v from t where k = 'court_side'), 'court')$q$,
  '42501', 'an outsider cannot set a role');

-- 4. Nothing is open to a browser session -------------------------------------
set local role authenticated;
select pg_temp.expect_error(
  $q$select * from public.nora_case_parties$q$,
  '42501', 'authenticated cannot read parties directly');
select pg_temp.expect_error(
  $q$select public.nora_add_case_party('00000000-0000-4000-8000-0000000008b1',
       (select v from t where k = 'case'), (select v from t where k = 'tenant_side'), 'X', 'person', null)$q$,
  '42501', 'authenticated cannot call nora_add_case_party');
select pg_temp.expect_error(
  $q$select public.nora_set_case_side_role('00000000-0000-4000-8000-0000000008b1',
       (select v from t where k = 'case'), (select v from t where k = 'tenant_side'), 'tenant')$q$,
  '42501', 'authenticated cannot call nora_set_case_side_role');
reset role;
set local role anon;
select pg_temp.expect_error(
  $q$select * from public.nora_case_parties$q$,
  '42501', 'anon cannot read parties');
reset role;

select 'nora-case-parties.isolation: ok' as result;

rollback;
