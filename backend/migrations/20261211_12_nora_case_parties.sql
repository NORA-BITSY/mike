-- Migration date: 2026-12-11

-- NORA case parties and party roles. Design: docs/nora-case-parties.md
-- (phase U1 of the universal litigation core).
--
-- 1. More case types, so every practice area NORA One serves has a choice in
--    the picker. Existing values keep their meaning; nothing is renamed.
-- 2. A side says which procedural role it plays (plaintiff, tenant,
--    respondent, ...) in party_role. The stored side kinds (parent, agency,
--    child, court) stay as they are, because the isolation rules are written
--    against them; existing sides get the role their kind meant in the
--    CHIPS cases they were made for.
-- 3. A party is a named person or organization in the case, on a side, with
--    or without an account. A landlord, lender or agency that never signs
--    up can now be named. Party names are part of the shared case record:
--    every member of the case can read them.
--
-- nora_create_case is not changed: the app sets the creator's side role
-- with nora_set_case_side_role right after creating the case, so there is
-- still one create function and older callers are unaffected.
--
-- No behaviour change for existing cases: they keep their type, sides,
-- members and entries; their sides gain a role and they have no party rows
-- until someone adds one.

-- 1. Case types ---------------------------------------------------------------

-- list: case_type (cases.caseTypes.ts CASE_TYPES; noraCaseParties.migration.test.ts keeps them in step)
alter table public.nora_cases
  drop constraint if exists nora_cases_case_type_check;
alter table public.nora_cases
  add constraint nora_cases_case_type_check
    check (case_type in ('chips', 'family', 'housing_eviction', 'school_accommodations',
                         'public_benefits', 'general_civil', 'consumer', 'criminal_defense',
                         'probate', 'employment', 'civil_rights', 'small_claims',
                         'administrative', 'appeal', 'post_judgment'));

-- 2. Party role on a side --------------------------------------------------------

alter table public.nora_case_sides
  add column if not exists party_role text;

-- list: party_role (cases.parties.ts PARTY_ROLES; noraCaseParties.migration.test.ts keeps them in step)
alter table public.nora_case_sides
  drop constraint if exists nora_case_sides_party_role_check;
alter table public.nora_case_sides
  add constraint nora_case_sides_party_role_check
    check (party_role is null or party_role in (
      'plaintiff', 'defendant', 'petitioner', 'respondent', 'appellant', 'appellee',
      'creditor', 'debtor', 'tenant', 'landlord', 'employee', 'employer',
      'guardian_ad_litem', 'agency', 'court', 'other'));

-- Sides made before roles existed were made for CHIPS cases: the agency
-- petitions, a parent responds, the child's side is the guardian ad litem.
update public.nora_case_sides
set party_role = case kind
  when 'parent' then 'respondent'
  when 'agency' then 'petitioner'
  when 'child' then 'guardian_ad_litem'
  when 'court' then 'court'
end
where party_role is null;

-- 3. Parties -------------------------------------------------------------------

create table if not exists public.nora_case_parties (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.nora_cases(id) on delete cascade,
  side_id uuid not null,
  name text not null
    constraint nora_case_parties_name_length
      check (char_length(btrim(name)) between 1 and 200),
  entity text not null
    constraint nora_case_parties_entity_check
      check (entity in ('person', 'organization', 'government')),
  -- Null: the party has the side's role.
  party_role text
    constraint nora_case_parties_party_role_check
      check (party_role is null or party_role in (
        'plaintiff', 'defendant', 'petitioner', 'respondent', 'appellant', 'appellee',
        'creditor', 'debtor', 'tenant', 'landlord', 'employee', 'employer',
        'guardian_ad_litem', 'agency', 'court', 'other')),
  added_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid references auth.users(id) on delete set null,
  constraint nora_case_parties_side_fk
    foreign key (case_id, side_id)
    references public.nora_case_sides(case_id, id) on delete cascade,
  constraint nora_case_parties_removed_pair
    check ((removed_at is null) = (removed_by is null))
);

create index if not exists idx_nora_case_parties_case
  on public.nora_case_parties(case_id, created_at, id);
create index if not exists idx_nora_case_parties_side
  on public.nora_case_parties(side_id);
create index if not exists idx_nora_case_parties_added_by
  on public.nora_case_parties(added_by);
create index if not exists idx_nora_case_parties_removed_by
  on public.nora_case_parties(removed_by);

alter table public.nora_case_parties enable row level security;
revoke all on public.nora_case_parties from public, anon, authenticated;
grant all on public.nora_case_parties to service_role;

-- 4. Functions -----------------------------------------------------------------

-- Who may speak for a side's parties and role: its own active members, or
-- any active member of the case while the side has no members yet (an
-- opponent who is not on NORA is named by the people who are).
create or replace function public.nora_case_side_writable(
  p_user_id uuid,
  p_case_id uuid,
  p_side_id uuid
)
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (
    select 1
    from public.nora_case_members me
    join public.nora_case_sides s on s.case_id = me.case_id and s.id = p_side_id
    where me.case_id = p_case_id
      and me.user_id = p_user_id
      and me.removed_at is null
      and (
        me.side_id = p_side_id
        or not exists (
          select 1 from public.nora_case_members other
          where other.side_id = p_side_id and other.removed_at is null
        )
      )
  );
$$;

create or replace function public.nora_add_case_party(
  p_user_id uuid,
  p_case_id uuid,
  p_side_id uuid,
  p_name text,
  p_entity text,
  p_party_role text default null
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_party uuid;
begin
  if not exists (
    select 1 from public.nora_case_members
    where case_id = p_case_id and user_id = p_user_id and removed_at is null
  ) then
    raise exception 'not a member of this case' using errcode = '42501';
  end if;
  perform 1 from public.nora_case_sides
  where id = p_side_id and case_id = p_case_id
  for update;
  if not found then
    raise exception 'no such side in this case' using errcode = '22023';
  end if;
  if not public.nora_case_side_writable(p_user_id, p_case_id, p_side_id) then
    raise exception 'a side with members names its own parties' using errcode = '42501';
  end if;

  insert into public.nora_case_parties (case_id, side_id, name, entity, party_role, added_by)
  values (p_case_id, p_side_id, btrim(p_name), p_entity, p_party_role, p_user_id)
  returning id into v_party;
  return v_party;
end;
$$;

-- A party is removed, never deleted: the record keeps who named it.
create or replace function public.nora_remove_case_party(
  p_user_id uuid,
  p_case_id uuid,
  p_party_id uuid
)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_party public.nora_case_parties%rowtype;
begin
  select * into v_party
  from public.nora_case_parties
  where id = p_party_id and case_id = p_case_id
  for update;
  if not found then
    raise exception 'no such party' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.nora_case_members
    where case_id = p_case_id and user_id = p_user_id and removed_at is null
  ) then
    raise exception 'not a member of this case' using errcode = '42501';
  end if;
  if v_party.added_by is distinct from p_user_id
     and not public.nora_case_side_writable(p_user_id, p_case_id, v_party.side_id) then
    raise exception 'only the side or the person who named a party may remove it'
      using errcode = '42501';
  end if;
  if v_party.removed_at is not null then
    raise exception 'the party was already removed' using errcode = '55000';
  end if;
  update public.nora_case_parties
  set removed_at = now(), removed_by = p_user_id
  where id = p_party_id;
end;
$$;

create or replace function public.nora_set_case_side_role(
  p_user_id uuid,
  p_case_id uuid,
  p_side_id uuid,
  p_party_role text
)
returns void
language plpgsql
set search_path = public
as $$
begin
  perform 1 from public.nora_case_sides
  where id = p_side_id and case_id = p_case_id
  for update;
  if not found then
    raise exception 'no such side in this case' using errcode = '22023';
  end if;
  if not public.nora_case_side_writable(p_user_id, p_case_id, p_side_id) then
    raise exception 'a side with members sets its own role' using errcode = '42501';
  end if;
  update public.nora_case_sides set party_role = p_party_role where id = p_side_id;
end;
$$;

-- 5. Privileges ----------------------------------------------------------------

revoke all on function public.nora_case_side_writable(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.nora_add_case_party(uuid, uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.nora_remove_case_party(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.nora_set_case_side_role(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.nora_case_side_writable(uuid, uuid, uuid) to service_role;
grant execute on function public.nora_add_case_party(uuid, uuid, uuid, text, text, text) to service_role;
grant execute on function public.nora_remove_case_party(uuid, uuid, uuid) to service_role;
grant execute on function public.nora_set_case_side_role(uuid, uuid, uuid, text) to service_role;
