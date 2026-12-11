-- Behavioural proof for backend/migrations/20261211_13_nora_case_vocabulary.sql:
-- a non-child-welfare case can record a judgment and a payment duty, every
-- older value still works, an unknown value is still refused, and the new
-- values change nothing about who can read what.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-vocabulary.isolation.sql
--
-- Everything runs in one transaction that is rolled back. Reaching
-- "nora-case-vocabulary.isolation: ok" means every expectation held.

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
  ('00000000-0000-4000-8000-0000000009a1', 'tenant@example.test'),
  ('00000000-0000-4000-8000-0000000009b1', 'landlord@example.test'),
  ('00000000-0000-4000-8000-0000000009c1', 'outsider@example.test');

create temporary table t (k text primary key, v uuid) on commit drop;
create function pg_temp.v(p_key text) returns uuid language sql as $$
  select v from t where k = p_key
$$;

-- A housing case with two sides. Made-up names only. Side kinds are stored
-- ids (docs/nora-case-parties.md); the labels say what the sides are.
insert into t values ('case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000009a1', 'Sample Holdings v. Jane Q. Sample', 'us-wi',
  '2099SC000451', 'parent', 'Tenant', 'party', 'housing_eviction'));
select public.nora_accept_case_invitation(
  public.nora_invite_to_case(pg_temp.v('case'), '00000000-0000-4000-8000-0000000009a1',
    'landlord@example.test', 'party', false, null, 'parent', 'Landlord'),
  '00000000-0000-4000-8000-0000000009b1', 'landlord@example.test');

-- 1. New order kinds and categories are accepted. ------------------------------
insert into t
  select 'order', order_id from public.nora_record_case_order(
    pg_temp.v('case'), '00000000-0000-4000-8000-0000000009a1', 'shared',
    'judgment', 'Judgment for possession', '2099-01-15', null, null,
    '[{"clause_key":"1","text":"Pay the amount owed by the date set."}]');
insert into t
  select 'clause', c.id from public.nora_case_order_clauses c
  join public.nora_case_order_versions v on v.id = c.version_id
  where v.order_id = pg_temp.v('order');
insert into t
  select 'req', requirement_id from public.nora_record_case_requirement(
    pg_temp.v('case'), '00000000-0000-4000-8000-0000000009a1', 'shared',
    pg_temp.v('clause'), 'order', 'payment',
    '{"text":"Pay the amount owed","action":"pay","obligor_kind":"party"}');
select pg_temp.expect(pg_temp.v('req') is not null, 'a payment duty can be recorded');

do $$
declare
  k text;
begin
  foreach k in array array['scheduling', 'temporary', 'injunction', 'protective', 'discovery',
                           'dismissal', 'enforcement', 'modification', 'appellate_decision',
                           'temporary_custody', 'dispositional', 'permanency', 'revision',
                           'change_of_placement', 'visitation', 'other']
  loop
    perform * from public.nora_record_case_order(
      pg_temp.v('case'), '00000000-0000-4000-8000-0000000009a1', 'side',
      k, 'Order ' || k, null, null, null, '[{"clause_key":"1","text":"x"}]');
  end loop;
  foreach k in array array['filing', 'disclosure', 'appearance', 'conduct', 'property',
                           'condition_for_return', 'service', 'visitation', 'testing',
                           'assessment', 'communication', 'court_action', 'other']
  loop
    perform * from public.nora_record_case_requirement(
      pg_temp.v('case'), '00000000-0000-4000-8000-0000000009a1', 'side',
      pg_temp.v('clause'), 'order', k, '{"text":"x","action":"x","obligor_kind":"party"}');
  end loop;
end $$;

-- 2. Unknown values are still refused. ------------------------------------------
select pg_temp.expect_error(format(
  $q$select * from public.nora_record_case_order(%L, %L, 'shared', 'made_up', 'x', null, null, null, '[{"clause_key":"1","text":"x"}]')$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009a1'),
  '23514', 'an unknown order kind is refused');
select pg_temp.expect_error(format(
  $q$select * from public.nora_record_case_requirement(%L, %L, 'shared', %L, 'order', 'made_up', '{"text":"x","action":"x","obligor_kind":"party"}')$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009a1', pg_temp.v('clause')),
  '23514', 'an unknown category is refused');

-- 3. Isolation is unchanged. ------------------------------------------------------
select pg_temp.expect(
  (select count(*) = 1 from public.nora_case_orders_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000009b1')),
  'the other side sees the shared judgment and none of the private test orders');
select pg_temp.expect_error(format(
  $q$select * from public.nora_record_case_order(%L, %L, 'shared', 'judgment', 'x', null, null, null, '[{"clause_key":"1","text":"x"}]')$q$,
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000009c1'),
  '42501', 'an outsider cannot record a judgment');
select pg_temp.expect(
  (select count(*) = 0 from public.nora_case_orders_for(pg_temp.v('case'),
     '00000000-0000-4000-8000-0000000009c1')),
  'an outsider reads no orders');

-- 4. Still closed to client roles. ------------------------------------------------
select pg_temp.expect(
  not has_table_privilege('authenticated', 'public.nora_case_orders', 'select')
  and not has_table_privilege('anon', 'public.nora_case_requirements', 'select'),
  'client roles cannot read orders or requirements directly');

select 'nora-case-vocabulary.isolation: ok';

rollback;
