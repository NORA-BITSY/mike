-- Behavioural proof for backend/migrations/20261211_11_nora_case_assistant.sql.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f backend/src/__tests__/sql/nora-case-assistant.isolation.sql
--
-- One transaction, rolled back. Reaching "nora-case-assistant.isolation: ok"
-- means every expectation held. Made-up people and case only.
--
-- 1. Signed-in clients (anon, authenticated) cannot read or write the
--    conversation tables at all; only the backend's service role can.
-- 2. Leaving a case deletes that person's conversation and its proposals on
--    that case, and nobody else's.

begin;

create function pg_temp.expect(p_ok boolean, p_what text)
returns void language plpgsql as $$
begin
  if p_ok is not true then
    raise exception 'EXPECTATION FAILED (%)', p_what;
  end if;
end;
$$;

insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-0000000000f1', 'parent@example.test'),
  ('00000000-0000-4000-8000-0000000000a1', 'worker@example.test');

create temporary table t (k text primary key, v uuid) on commit drop;
grant all on t to service_role;

set local role service_role;

create function pg_temp.v(p_key text) returns uuid language sql as $$
  select v from t where k = p_key;
$$;

insert into t values ('case', public.nora_create_case(
  '00000000-0000-4000-8000-0000000000f1', 'Sample v. Example', 'us-wi', null, 'parent', 'Parent', 'party'));
select public.nora_accept_case_invitation(
  public.nora_invite_to_case(pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1',
    'worker@example.test', 'staff', false, null, 'agency', 'Agency'),
  '00000000-0000-4000-8000-0000000000a1', 'worker@example.test');

insert into public.nora_case_assistant_messages (id, case_id, user_id, role, body) values
  ('00000000-0000-4000-8000-00000000aa01', pg_temp.v('case'), '00000000-0000-4000-8000-0000000000f1', 'person', '{"text":"hi"}'),
  ('00000000-0000-4000-8000-00000000aa02', pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', 'person', '{"text":"hello"}'),
  ('00000000-0000-4000-8000-00000000aa03', pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', 'assistant', '{"blocks":[]}');
insert into public.nora_case_assistant_proposals (message_id, case_id, user_id, action_id) values
  ('00000000-0000-4000-8000-00000000aa03', pg_temp.v('case'), '00000000-0000-4000-8000-0000000000a1', 'adopt_proposal');

reset role;

-- 1. No client access.
do $$
begin
  perform pg_temp.expect(not has_table_privilege('authenticated', 'public.nora_case_assistant_messages', 'select'),
    'authenticated cannot read messages');
  perform pg_temp.expect(not has_table_privilege('anon', 'public.nora_case_assistant_messages', 'select'),
    'anon cannot read messages');
  perform pg_temp.expect(not has_table_privilege('authenticated', 'public.nora_case_assistant_proposals', 'insert'),
    'authenticated cannot write proposals');
  perform pg_temp.expect(not has_function_privilege('authenticated', 'public.nora_case_assistant_forget_member()', 'execute'),
    'authenticated cannot call the trigger function');
end;
$$;

set local role service_role;

-- 2. The worker leaves the case.
select public.nora_remove_case_member(
  pg_temp.v('case'),
  '00000000-0000-4000-8000-0000000000a1',
  (select id from public.nora_case_members
    where case_id = pg_temp.v('case') and user_id = '00000000-0000-4000-8000-0000000000a1'));

do $$
begin
  perform pg_temp.expect(
    (select count(*) from public.nora_case_assistant_messages
      where user_id = '00000000-0000-4000-8000-0000000000a1') = 0,
    'the leaver''s conversation is deleted');
  perform pg_temp.expect(
    (select count(*) from public.nora_case_assistant_proposals
      where user_id = '00000000-0000-4000-8000-0000000000a1') = 0,
    'the leaver''s proposals go with it');
  perform pg_temp.expect(
    (select count(*) from public.nora_case_assistant_messages
      where user_id = '00000000-0000-4000-8000-0000000000f1') = 1,
    'everyone else''s conversation stays');
end;
$$;

select 'nora-case-assistant.isolation: ok';

rollback;
