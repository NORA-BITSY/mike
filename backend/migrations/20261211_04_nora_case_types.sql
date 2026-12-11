-- Migration date: 2026-12-11

-- NORA case types. Design: docs/nora-case-types.md.
--
-- Until now every case was a Wisconsin CHIPS case in all but name: the
-- jurisdiction pack, the visitation/permanency/barrier/assistance tracks and
-- the scoring all assumed it. A case now says what kind of matter it is, so
-- the workspace can offer the CHIPS pack and tracks only to CHIPS cases and
-- the generic parts (documents, orders and requirements, communications,
-- flags) to every case.
--
-- No behaviour change for existing cases: every row that exists when this
-- runs is a CHIPS case, and the column default gives it 'chips'. The default
-- also keeps callers that do not yet send a case type working as before.

alter table public.nora_cases
  add column if not exists case_type text not null default 'chips';

-- list: case_type (cases.caseTypes.ts CASE_TYPES; noraCaseTypes.migration.test.ts keeps them in step)
alter table public.nora_cases
  drop constraint if exists nora_cases_case_type_check;
alter table public.nora_cases
  add constraint nora_cases_case_type_check
    check (case_type in ('chips', 'family', 'housing_eviction', 'school_accommodations',
                         'public_benefits', 'general_civil'));

-- Create a case with its type. The old seven-argument form is dropped rather
-- than overloaded, so there is one way in; p_case_type defaults to 'chips'.
drop function if exists public.nora_create_case(uuid, text, text, text, text, text, text);

create or replace function public.nora_create_case(
  p_user_id uuid,
  p_title text,
  p_jurisdiction text,
  p_case_number text,
  p_side_kind text,
  p_side_label text,
  p_role text,
  p_case_type text default 'chips'
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_case uuid;
  v_side uuid;
begin
  insert into public.nora_cases (title, jurisdiction, case_number, case_type, created_by)
  values (p_title, coalesce(p_jurisdiction, 'us-federal'), p_case_number,
          coalesce(p_case_type, 'chips'), p_user_id)
  returning id into v_case;

  insert into public.nora_case_sides (case_id, kind, label, created_by)
  values (v_case, p_side_kind, p_side_label, p_user_id)
  returning id into v_side;

  insert into public.nora_case_members (case_id, side_id, user_id, role, is_admin)
  values (v_case, v_side, p_user_id, p_role, true);

  return v_case;
end;
$$;

-- The membership gate now also returns the case type (last column, so the
-- existing columns keep their positions). A changed result type needs a drop.
drop function if exists public.nora_case_memberships(uuid, uuid);

create or replace function public.nora_case_memberships(
  p_user_id uuid,
  p_case_id uuid default null
)
returns table (
  case_id uuid,
  title text,
  jurisdiction text,
  case_number text,
  status text,
  created_at timestamptz,
  updated_at timestamptz,
  member_id uuid,
  side_id uuid,
  side_kind text,
  side_label text,
  role text,
  is_admin boolean,
  case_type text
)
language sql
stable
set search_path = public
as $$
  select c.id, c.title, c.jurisdiction, c.case_number, c.status,
         c.created_at, c.updated_at,
         m.id, s.id, s.kind, s.label, m.role, m.is_admin, c.case_type
  from public.nora_case_members m
  join public.nora_cases c on c.id = m.case_id
  join public.nora_case_sides s on s.id = m.side_id
  where m.user_id = p_user_id
    and m.removed_at is null
    and (p_case_id is null or m.case_id = p_case_id)
  order by c.updated_at desc, c.id;
$$;

revoke all on function public.nora_create_case(uuid, text, text, text, text, text, text, text)
  from public, anon, authenticated;
revoke all on function public.nora_case_memberships(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.nora_create_case(uuid, text, text, text, text, text, text, text) to service_role;
grant execute on function public.nora_case_memberships(uuid, uuid) to service_role;
