-- Behavioural proof for backend/migrations/20261210_08_nora_case_report_signoffs.sql.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-report.isolation.sql
--
-- One transaction, rolled back. Reaching "nora-case-report.isolation: ok"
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

-- 1. A case with two sides.
insert into t values ('case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000000f1', 'In re A.Q.E.', 'us-wi', '2099JC000123', 'parent', 'Father', 'party'));
select public.nora_accept_case_invitation(
  public.nora_invite_to_case(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    'worker@example.test', 'staff', false, null, 'agency', 'Department'),
  '00000000-0000-4000-8000-0000000000a1', 'worker@example.test');

-- 2. A sign-off is shared, names a date and a SHA-256 digest, and is written
-- under the signer's own side.
insert into t values ('signoff', public.nora_add_case_entry(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
  'shared', 'report_signoff',
  jsonb_build_object('text', 'Signed', 'as_of', '2099-01-31', 'report_digest', repeat('ab', 32)), null));
select pg_temp.expect((select e.side_id = m.side_id
    from public.nora_case_entries e
    join public.nora_case_members m on m.case_id = e.case_id and m.user_id = '00000000-0000-4000-8000-0000000000f1'
    where e.id = pg_temp.v('signoff')), 'a sign-off is under the signer''s side');

select pg_temp.expect_error(format(
  'select public.nora_add_case_entry(%L, %L, %L, %L, %L::jsonb, null)',
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', 'side', 'report_signoff',
  jsonb_build_object('text', 'Signed', 'as_of', '2099-01-31', 'report_digest', repeat('ab', 32))),
  '23514', 'a private sign-off is refused');
select pg_temp.expect_error(format(
  'select public.nora_add_case_entry(%L, %L, %L, %L, %L::jsonb, null)',
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', 'shared', 'report_signoff',
  jsonb_build_object('text', 'Signed', 'as_of', '2099-01-31', 'report_digest', 'not-a-digest')),
  '23514', 'a sign-off names a SHA-256 digest');
select pg_temp.expect_error(format(
  'select public.nora_add_case_entry(%L, %L, %L, %L, %L::jsonb, null)',
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', 'shared', 'report_signoff',
  jsonb_build_object('text', 'Signed', 'report_digest', repeat('ab', 32))),
  '23514', 'a sign-off names the report date');

-- 3. A sign-off is withdrawn, never superseded, in either direction.
select pg_temp.expect_error(format(
  'select public.nora_add_case_entry(%L, %L, %L, %L, %L::jsonb, %L)',
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'shared', 'report_signoff',
  jsonb_build_object('text', 'Again', 'as_of', '2099-02-01', 'report_digest', repeat('cd', 32)), pg_temp.v('signoff')),
  '23514', 'a sign-off is not superseded by a sign-off');
select pg_temp.expect_error(format(
  'select public.nora_add_case_entry(%L, %L, %L, %L, %L::jsonb, %L)',
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'shared', 'note',
  jsonb_build_object('text', 'Unsigned'), pg_temp.v('signoff')),
  '23514', 'a sign-off is not superseded by a note');

-- 4. Another side cannot withdraw it; an outsider cannot sign.
select pg_temp.expect_error(format('select public.nora_withdraw_case_entry(%L, %L)',
  pg_temp.v('signoff'), '00000000-0000-4000-8000-0000000000a1'),
  '42501', 'another side cannot withdraw a sign-off');
select pg_temp.expect_error(format(
  'select public.nora_add_case_entry(%L, %L, %L, %L, %L::jsonb, null)',
  pg_temp.v('case'), '00000000-0000-4000-8000-0000000000c1', 'shared', 'report_signoff',
  jsonb_build_object('text', 'Signed', 'as_of', '2099-01-31', 'report_digest', repeat('ab', 32))),
  '42501', 'someone not on the case cannot sign');
select public.nora_withdraw_case_entry(pg_temp.v('signoff'), '00000000-0000-4000-8000-0000000000f1');
select pg_temp.expect((select withdrawn_at is not null from public.nora_case_entries where id = pg_temp.v('signoff')),
  'the signer can withdraw a sign-off, and it stays on the record');

select 'nora-case-report.isolation: ok';

rollback;
