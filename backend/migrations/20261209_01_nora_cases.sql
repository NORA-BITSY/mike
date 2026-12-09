-- Migration date: 2026-12-09
--
-- NORA shared case workspace, phase 0: a case, its sides, the people on each
-- side, consent-based invitations, and the two-sided record.
--
-- A child-welfare case is not a team: the people on it are opposed. They
-- share one record and must not be able to read another side's private notes
-- or rewrite another side's entries. The project model (owner/editor/viewer
-- inside one trusted group) cannot express that, so a case carries its own
-- membership model here. See docs/cases.md.
--
-- Like every other table the backend owns, these are reached only through
-- the service role: RLS is enabled with no policies, and anon/authenticated
-- hold no privileges. What is different is that the rules that keep the sides
-- apart are held in the database as well, because a missed filter in one
-- service function must not be enough to cross them:
--
--   * a user sits on at most one side of a case, for the life of the case
--     (removal is a tombstone, so "leave and join the other side" is refused);
--   * a role must fit the kind of side it is on;
--   * an entry is written under the author's own side, and is append-only:
--     it can be withdrawn or superseded, never edited or deleted;
--   * a side cannot confirm or dispute its own entry, and nothing can be
--     said in response to a private entry;
--   * the only read paths for entries and responses are the *_for functions,
--     which take the reader and return what that reader's side may see.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.nora_cases (
  id uuid primary key default gen_random_uuid(),
  title text not null
    constraint nora_cases_title_length
      check (char_length(title) between 1 and 200),
  -- Jurisdiction pack id, e.g. 'us-federal', 'us-wi', 'us-wi-pierce'.
  jurisdiction text not null default 'us-federal'
    constraint nora_cases_jurisdiction_format
      check (jurisdiction ~ '^[a-z]{2}(-[a-z0-9]{2,12}){0,2}$'),
  case_number text
    constraint nora_cases_case_number_length
      check (case_number is null or char_length(case_number) between 1 and 80),
  status text not null default 'active'
    constraint nora_cases_status_check check (status in ('active', 'closed')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- A side is a group that speaks with one voice on the record: "Father",
-- "Mother", "Department", "Guardian ad litem", "Court". Two parents are two
-- sides, because they may be opposed to each other as well as to the agency.
create table if not exists public.nora_case_sides (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.nora_cases(id) on delete cascade,
  kind text not null
    constraint nora_case_sides_kind_check
      check (kind in ('parent', 'agency', 'child', 'court')),
  label text not null
    constraint nora_case_sides_label_length
      check (char_length(label) between 1 and 80),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  -- Target of the composite foreign keys below: a member, invitation or
  -- entry can only name a side of its own case.
  constraint nora_case_sides_case_id_id_key unique (case_id, id)
);

create unique index if not exists nora_case_sides_label_unique
  on public.nora_case_sides(case_id, lower(label));
create unique index if not exists nora_case_sides_one_court
  on public.nora_case_sides(case_id) where kind = 'court';

create table if not exists public.nora_case_members (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null,
  side_id uuid not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null
    constraint nora_case_members_role_check
      check (role in ('party', 'counsel', 'staff', 'supervisor', 'advocate',
                      'judicial_officer', 'clerk')),
  -- May invite to, and remove from, this member's own side.
  is_admin boolean not null default false,
  created_at timestamptz not null default now(),
  -- Removal is a tombstone, never a delete: the row keeps holding the
  -- (case, user) slot so the same person cannot later join another side.
  removed_at timestamptz,
  removed_by uuid references auth.users(id) on delete set null,
  constraint nora_case_members_one_side_per_user unique (case_id, user_id),
  constraint nora_case_members_side_fk
    foreign key (case_id, side_id)
    references public.nora_case_sides(case_id, id) on delete cascade
);

create index if not exists idx_nora_case_members_user
  on public.nora_case_members(user_id) where removed_at is null;
create index if not exists idx_nora_case_members_side
  on public.nora_case_members(side_id);

-- Joining a case exposes confidential material, so membership needs the
-- recipient's consent, exactly as org_invitations does: a pending invitation
-- grants nothing. Addressed by normalized email so it can be created before
-- the recipient has an account. Expiry is evaluated on read and on accept.
create table if not exists public.nora_case_invitations (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null,
  side_id uuid not null,
  email text not null,
  role text not null
    constraint nora_case_invitations_role_check
      check (role in ('party', 'counsel', 'staff', 'supervisor', 'advocate',
                      'judicial_officer', 'clerk')),
  is_admin boolean not null default false,
  invited_by uuid references auth.users(id) on delete set null,
  status text not null default 'pending'
    constraint nora_case_invitations_status_check
      check (status in ('pending', 'accepted', 'declined', 'cancelled')),
  expires_at timestamptz not null default (now() + interval '14 days'),
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  declined_at timestamptz,
  cancelled_at timestamptz,
  constraint nora_case_invitations_email_lowercase check (email = lower(email)),
  constraint nora_case_invitations_side_fk
    foreign key (case_id, side_id)
    references public.nora_case_sides(case_id, id) on delete cascade
);

create unique index if not exists nora_case_invitations_active_unique
  on public.nora_case_invitations(case_id, email) where status = 'pending';
create index if not exists idx_nora_case_invitations_email
  on public.nora_case_invitations(email) where status = 'pending';
create index if not exists idx_nora_case_invitations_side
  on public.nora_case_invitations(side_id);

-- The record. One row is one statement by one side. 'shared' entries are
-- visible to every side; 'side' entries only to the authoring side.
create table if not exists public.nora_case_entries (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null,
  side_id uuid not null,
  author_user_id uuid references auth.users(id) on delete set null,
  visibility text not null
    constraint nora_case_entries_visibility_check
      check (visibility in ('shared', 'side')),
  kind text not null
    constraint nora_case_entries_kind_check
      check (kind in ('note', 'statement', 'event', 'requirement', 'barrier',
                      'assistance', 'finding')),
  body jsonb not null
    constraint nora_case_entries_body_object
      check (jsonb_typeof(body) = 'object' and pg_column_size(body) <= 65536),
  -- A correction is a new entry that points at the one it replaces.
  supersedes_id uuid references public.nora_case_entries(id),
  withdrawn_at timestamptz,
  withdrawn_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  -- The cascades exist so a deleted case can take its record with it. They
  -- do not let a side that has spoken be deleted on its own: the delete
  -- guard below refuses every entry delete while the case still exists.
  constraint nora_case_entries_side_fk
    foreign key (case_id, side_id)
    references public.nora_case_sides(case_id, id) on delete cascade,
  constraint nora_case_entries_case_fk
    foreign key (case_id) references public.nora_cases(id) on delete cascade
);

create index if not exists idx_nora_case_entries_case
  on public.nora_case_entries(case_id, created_at, id);
create unique index if not exists nora_case_entries_one_successor
  on public.nora_case_entries(supersedes_id) where supersedes_id is not null;

-- What another side says about a shared entry.
create table if not exists public.nora_case_entry_responses (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references public.nora_case_entries(id) on delete cascade,
  case_id uuid not null,
  side_id uuid not null,
  author_user_id uuid references auth.users(id) on delete set null,
  response text not null
    constraint nora_case_entry_responses_response_check
      check (response in ('confirm', 'dispute', 'comment')),
  body jsonb not null default '{}'::jsonb
    constraint nora_case_entry_responses_body_object
      check (jsonb_typeof(body) = 'object' and pg_column_size(body) <= 65536),
  created_at timestamptz not null default now(),
  constraint nora_case_entry_responses_side_fk
    foreign key (case_id, side_id)
    references public.nora_case_sides(case_id, id) on delete cascade
);

create index if not exists idx_nora_case_entry_responses_entry
  on public.nora_case_entry_responses(entry_id, created_at, id);
create index if not exists idx_nora_case_entry_responses_case
  on public.nora_case_entry_responses(case_id);

alter table public.nora_cases enable row level security;
alter table public.nora_case_sides enable row level security;
alter table public.nora_case_members enable row level security;
alter table public.nora_case_invitations enable row level security;
alter table public.nora_case_entries enable row level security;
alter table public.nora_case_entry_responses enable row level security;

revoke all on public.nora_cases from public, anon, authenticated;
revoke all on public.nora_case_sides from public, anon, authenticated;
revoke all on public.nora_case_members from public, anon, authenticated;
revoke all on public.nora_case_invitations from public, anon, authenticated;
revoke all on public.nora_case_entries from public, anon, authenticated;
revoke all on public.nora_case_entry_responses from public, anon, authenticated;

grant all on public.nora_cases to service_role;
grant all on public.nora_case_sides to service_role;
grant all on public.nora_case_members to service_role;
grant all on public.nora_case_invitations to service_role;
grant all on public.nora_case_entries to service_role;
grant all on public.nora_case_entry_responses to service_role;

-- ---------------------------------------------------------------------------
-- Guards (triggers). These hold for every writer, the service role included.
-- ---------------------------------------------------------------------------

create or replace function public.nora_case_role_fits_side(p_role text, p_kind text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select case p_kind
    when 'parent' then p_role in ('party', 'counsel', 'advocate')
    when 'child'  then p_role in ('party', 'counsel', 'advocate')
    when 'agency' then p_role in ('staff', 'supervisor', 'counsel')
    when 'court'  then p_role in ('judicial_officer', 'clerk')
    else false
  end;
$$;

-- Members and invitations: the role must fit the side's kind.
create or replace function public.nora_case_guard_role()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_kind text;
begin
  select kind into v_kind
  from public.nora_case_sides
  where id = new.side_id and case_id = new.case_id;
  if v_kind is null
     or not public.nora_case_role_fits_side(new.role, v_kind) then
    raise exception 'role "%" does not fit a "%" side',
      new.role, coalesce(v_kind, 'missing')
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists nora_case_members_role_guard on public.nora_case_members;
create trigger nora_case_members_role_guard
  before insert or update of role on public.nora_case_members
  for each row execute procedure public.nora_case_guard_role();

drop trigger if exists nora_case_invitations_role_guard on public.nora_case_invitations;
create trigger nora_case_invitations_role_guard
  before insert or update of role on public.nora_case_invitations
  for each row execute procedure public.nora_case_guard_role();

-- A membership never changes case, side or person, and is never deleted
-- while its case exists. security definer so the auth.users probe works
-- regardless of the calling role, mirroring org_members_protect_last_owner.
create or replace function public.nora_case_members_guard_identity()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    -- Cascades stand aside: the case is going, or the account is.
    if not exists (select 1 from public.nora_cases where id = old.case_id)
       or not exists (select 1 from auth.users where id = old.user_id) then
      return old;
    end if;
    raise exception 'a case membership is removed with removed_at, not deleted'
      using errcode = '23514';
  end if;
  if new.case_id is distinct from old.case_id
     or new.side_id is distinct from old.side_id
     or new.user_id is distinct from old.user_id then
    raise exception 'a case membership cannot change case, side or person'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists nora_case_members_identity_guard on public.nora_case_members;
create trigger nora_case_members_identity_guard
  before update or delete on public.nora_case_members
  for each row execute procedure public.nora_case_members_guard_identity();

-- Entries: written under the author's own side; append-only.
create or replace function public.nora_case_entries_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_prior public.nora_case_entries%rowtype;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.nora_cases where id = old.case_id) then
      return old;
    end if;
    raise exception 'a record entry cannot be deleted; withdraw it instead'
      using errcode = '23514';
  end if;

  if tg_op = 'INSERT' then
    if new.author_user_id is null or not exists (
      select 1 from public.nora_case_members m
      where m.case_id = new.case_id
        and m.side_id = new.side_id
        and m.user_id = new.author_user_id
        and m.removed_at is null
    ) then
      raise exception 'an entry is written by a current member of its side'
        using errcode = '42501';
    end if;
    if new.withdrawn_at is not null or new.withdrawn_by is not null then
      raise exception 'an entry cannot be created already withdrawn'
        using errcode = '23514';
    end if;
    if new.supersedes_id is not null then
      select * into v_prior
      from public.nora_case_entries where id = new.supersedes_id;
      if not found
         or v_prior.case_id <> new.case_id
         or v_prior.side_id <> new.side_id
         or v_prior.visibility <> new.visibility
         or v_prior.withdrawn_at is not null then
        raise exception 'an entry can only supersede a live entry of the same side and visibility'
          using errcode = '23514';
      end if;
    end if;
    return new;
  end if;

  -- UPDATE: the only changes are a one-time withdrawal, and the author link
  -- going null when the account is deleted.
  if new.id is distinct from old.id
     or new.case_id is distinct from old.case_id
     or new.side_id is distinct from old.side_id
     or new.visibility is distinct from old.visibility
     or new.kind is distinct from old.kind
     or new.body is distinct from old.body
     or new.supersedes_id is distinct from old.supersedes_id
     or new.created_at is distinct from old.created_at
     or (new.author_user_id is distinct from old.author_user_id
         and new.author_user_id is not null) then
    raise exception 'a record entry cannot be edited; supersede it instead'
      using errcode = '23514';
  end if;
  if old.withdrawn_at is not null
     and new.withdrawn_at is distinct from old.withdrawn_at then
    raise exception 'a withdrawal cannot be changed or undone'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists nora_case_entries_guard on public.nora_case_entries;
create trigger nora_case_entries_guard
  before insert or update or delete on public.nora_case_entries
  for each row execute procedure public.nora_case_entries_guard();

-- Responses: only to shared entries, only by a current member of the
-- responding side, never a side confirming or disputing itself; append-only.
create or replace function public.nora_case_entry_responses_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_entry public.nora_case_entries%rowtype;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.nora_cases where id = old.case_id) then
      return old;
    end if;
    raise exception 'a response cannot be deleted' using errcode = '23514';
  end if;

  if tg_op = 'UPDATE' then
    if new.id is distinct from old.id
       or new.entry_id is distinct from old.entry_id
       or new.case_id is distinct from old.case_id
       or new.side_id is distinct from old.side_id
       or new.response is distinct from old.response
       or new.body is distinct from old.body
       or new.created_at is distinct from old.created_at
       or (new.author_user_id is distinct from old.author_user_id
           and new.author_user_id is not null) then
      raise exception 'a response cannot be edited' using errcode = '23514';
    end if;
    return new;
  end if;

  select * into v_entry
  from public.nora_case_entries where id = new.entry_id;
  if not found or v_entry.case_id <> new.case_id then
    raise exception 'the entry does not belong to this case'
      using errcode = '23514';
  end if;
  if v_entry.visibility <> 'shared' then
    raise exception 'only a shared entry can be responded to'
      using errcode = '42501';
  end if;
  if new.author_user_id is null or not exists (
    select 1 from public.nora_case_members m
    where m.case_id = new.case_id
      and m.side_id = new.side_id
      and m.user_id = new.author_user_id
      and m.removed_at is null
  ) then
    raise exception 'a response is written by a current member of its side'
      using errcode = '42501';
  end if;
  if new.response in ('confirm', 'dispute') then
    if v_entry.side_id = new.side_id then
      raise exception 'a side cannot confirm or dispute its own entry'
        using errcode = '23514';
    end if;
    if v_entry.withdrawn_at is not null then
      raise exception 'a withdrawn entry cannot be confirmed or disputed'
        using errcode = '55000';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists nora_case_entry_responses_guard on public.nora_case_entry_responses;
create trigger nora_case_entry_responses_guard
  before insert or update or delete on public.nora_case_entry_responses
  for each row execute procedure public.nora_case_entry_responses_guard();

-- ---------------------------------------------------------------------------
-- Operations. Each takes the acting user and derives that user's side; none
-- accepts a side from the caller for a write to the record. Error codes the
-- service maps: 42501 not allowed, 23505 conflict, 23514/22023 invalid,
-- 55000 wrong state.
-- ---------------------------------------------------------------------------

create or replace function public.nora_create_case(
  p_user_id uuid,
  p_title text,
  p_jurisdiction text,
  p_case_number text,
  p_side_kind text,
  p_side_label text,
  p_role text
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_case uuid;
  v_side uuid;
begin
  insert into public.nora_cases (title, jurisdiction, case_number, created_by)
  values (p_title, coalesce(p_jurisdiction, 'us-federal'), p_case_number, p_user_id)
  returning id into v_case;

  insert into public.nora_case_sides (case_id, kind, label, created_by)
  values (v_case, p_side_kind, p_side_label, p_user_id)
  returning id into v_side;

  insert into public.nora_case_members (case_id, side_id, user_id, role, is_admin)
  values (v_case, v_side, p_user_id, p_role, true);

  return v_case;
end;
$$;

-- The caller's current memberships, one row per case. With p_case_id, the
-- gate every case route passes first: no row means "not found".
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
  is_admin boolean
)
language sql
stable
set search_path = public
as $$
  select c.id, c.title, c.jurisdiction, c.case_number, c.status,
         c.created_at, c.updated_at,
         m.id, s.id, s.kind, s.label, m.role, m.is_admin
  from public.nora_case_members m
  join public.nora_cases c on c.id = m.case_id
  join public.nora_case_sides s on s.id = m.side_id
  where m.user_id = p_user_id
    and m.removed_at is null
    and (p_case_id is null or m.case_id = p_case_id)
  order by c.updated_at desc, c.id;
$$;

-- Invite to the caller's own side, to a side nobody is on yet, or to a new
-- side. A side with members is only ever added to by its own admins.
create or replace function public.nora_invite_to_case(
  p_case_id uuid,
  p_user_id uuid,
  p_email text,
  p_role text,
  p_is_admin boolean,
  p_side_id uuid,
  p_new_side_kind text,
  p_new_side_label text
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_me public.nora_case_members%rowtype;
  v_side uuid;
  v_admin boolean := coalesce(p_is_admin, false);
  v_invitation uuid;
begin
  select * into v_me
  from public.nora_case_members
  where case_id = p_case_id and user_id = p_user_id and removed_at is null;
  if not found or not v_me.is_admin then
    raise exception 'only an admin of a side may invite' using errcode = '42501';
  end if;

  if p_side_id is not null then
    perform 1 from public.nora_case_sides
    where id = p_side_id and case_id = p_case_id
    for update;
    if not found then
      raise exception 'no such side in this case' using errcode = '22023';
    end if;
    if p_side_id <> v_me.side_id then
      if exists (
        select 1 from public.nora_case_members
        where side_id = p_side_id and removed_at is null
      ) then
        raise exception 'a side with members is added to by its own admins'
          using errcode = '42501';
      end if;
      -- First person onto an empty side must be able to run it.
      v_admin := true;
    end if;
    v_side := p_side_id;
  else
    insert into public.nora_case_sides (case_id, kind, label, created_by)
    values (p_case_id, p_new_side_kind, p_new_side_label, p_user_id)
    returning id into v_side;
    v_admin := true;
  end if;

  insert into public.nora_case_invitations
    (case_id, side_id, email, role, is_admin, invited_by)
  values
    (p_case_id, v_side, lower(btrim(p_email)), p_role, v_admin, p_user_id)
  returning id into v_invitation;

  return v_invitation;
end;
$$;

-- p_email is the caller's CONFIRMED address ('' when unconfirmed), so an
-- account that has not proved it owns the address can accept nothing.
create or replace function public.nora_accept_case_invitation(
  p_invitation_id uuid,
  p_user_id uuid,
  p_email text
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_inv public.nora_case_invitations%rowtype;
  v_existing public.nora_case_members%rowtype;
begin
  select * into v_inv
  from public.nora_case_invitations
  where id = p_invitation_id
  for update;
  if not found
     or coalesce(p_email, '') = ''
     or v_inv.email <> lower(p_email) then
    raise exception 'no such invitation' using errcode = '42501';
  end if;
  if v_inv.status <> 'pending' or v_inv.expires_at <= now() then
    raise exception 'the invitation is no longer open' using errcode = '55000';
  end if;

  select * into v_existing
  from public.nora_case_members
  where case_id = v_inv.case_id and user_id = p_user_id
  for update;
  if found then
    if v_existing.side_id <> v_inv.side_id then
      raise exception 'this account has already been on another side of the case'
        using errcode = '23505';
    end if;
    if v_existing.removed_at is null then
      raise exception 'this account is already on the case'
        using errcode = '23505';
    end if;
    update public.nora_case_members
    set removed_at = null, removed_by = null,
        role = v_inv.role, is_admin = v_inv.is_admin
    where id = v_existing.id;
  else
    insert into public.nora_case_members (case_id, side_id, user_id, role, is_admin)
    values (v_inv.case_id, v_inv.side_id, p_user_id, v_inv.role, v_inv.is_admin);
  end if;

  update public.nora_case_invitations
  set status = 'accepted', accepted_at = now()
  where id = v_inv.id;

  return v_inv.case_id;
end;
$$;

-- An admin removes a member of their own side; anyone may remove themselves.
-- A side with other members keeps at least one admin.
create or replace function public.nora_remove_case_member(
  p_case_id uuid,
  p_user_id uuid,
  p_member_id uuid
)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_me public.nora_case_members%rowtype;
  v_target public.nora_case_members%rowtype;
begin
  select * into v_me
  from public.nora_case_members
  where case_id = p_case_id and user_id = p_user_id and removed_at is null;
  if not found then
    raise exception 'not on this case' using errcode = '42501';
  end if;

  -- Serialize removals on a side so two admins cannot remove each other.
  perform 1 from public.nora_case_sides where id = v_me.side_id for update;

  select * into v_target
  from public.nora_case_members
  where id = p_member_id and case_id = p_case_id and removed_at is null
  for update;
  if not found or v_target.side_id <> v_me.side_id then
    raise exception 'no such member on your side' using errcode = '42501';
  end if;
  if v_target.id <> v_me.id and not v_me.is_admin then
    raise exception 'only an admin of a side may remove its members'
      using errcode = '42501';
  end if;

  if v_target.is_admin
     and exists (
       select 1 from public.nora_case_members
       where side_id = v_target.side_id and removed_at is null
         and id <> v_target.id
     )
     and not exists (
       select 1 from public.nora_case_members
       where side_id = v_target.side_id and removed_at is null
         and id <> v_target.id and is_admin
     ) then
    raise exception 'a side with members must keep an admin'
      using errcode = '23514';
  end if;

  update public.nora_case_members
  set removed_at = now(), removed_by = p_user_id, is_admin = false
  where id = v_target.id;
end;
$$;

-- THE read path for the record: shared entries, plus the reader's own side's
-- private ones. A removed member reads nothing.
create or replace function public.nora_case_entries_for(
  p_case_id uuid,
  p_user_id uuid
)
returns setof public.nora_case_entries
language sql
stable
set search_path = public
as $$
  select e.*
  from public.nora_case_entries e
  join public.nora_case_members m
    on m.case_id = e.case_id
   and m.user_id = p_user_id
   and m.removed_at is null
  where e.case_id = p_case_id
    and (e.visibility = 'shared' or e.side_id = m.side_id)
  order by e.created_at, e.id;
$$;

create or replace function public.nora_case_entry_responses_for(
  p_case_id uuid,
  p_user_id uuid
)
returns setof public.nora_case_entry_responses
language sql
stable
set search_path = public
as $$
  select r.*
  from public.nora_case_entry_responses r
  where r.case_id = p_case_id
    and exists (
      select 1 from public.nora_case_members m
      where m.case_id = r.case_id
        and m.user_id = p_user_id
        and m.removed_at is null
    )
  order by r.created_at, r.id;
$$;

create or replace function public.nora_add_case_entry(
  p_case_id uuid,
  p_user_id uuid,
  p_visibility text,
  p_kind text,
  p_body jsonb,
  p_supersedes_id uuid
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_side uuid;
  v_entry uuid;
begin
  select m.side_id into v_side
  from public.nora_case_members m
  join public.nora_cases c on c.id = m.case_id
  where m.case_id = p_case_id and m.user_id = p_user_id
    and m.removed_at is null
  for update of c;
  if not found then
    raise exception 'not on this case' using errcode = '42501';
  end if;
  if (select status from public.nora_cases where id = p_case_id) <> 'active' then
    raise exception 'the case is closed' using errcode = '55000';
  end if;

  insert into public.nora_case_entries
    (case_id, side_id, author_user_id, visibility, kind, body, supersedes_id)
  values
    (p_case_id, v_side, p_user_id, p_visibility, p_kind, p_body, p_supersedes_id)
  returning id into v_entry;

  update public.nora_cases set updated_at = now() where id = p_case_id;
  return v_entry;
end;
$$;

create or replace function public.nora_withdraw_case_entry(
  p_entry_id uuid,
  p_user_id uuid
)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_entry public.nora_case_entries%rowtype;
begin
  select * into v_entry
  from public.nora_case_entries where id = p_entry_id for update;
  if not found or not exists (
    select 1 from public.nora_case_members m
    where m.case_id = v_entry.case_id
      and m.side_id = v_entry.side_id
      and m.user_id = p_user_id
      and m.removed_at is null
  ) then
    raise exception 'no such entry on your side' using errcode = '42501';
  end if;
  if v_entry.withdrawn_at is not null then
    raise exception 'the entry is already withdrawn' using errcode = '55000';
  end if;
  update public.nora_case_entries
  set withdrawn_at = now(), withdrawn_by = p_user_id
  where id = p_entry_id;
  update public.nora_cases set updated_at = now() where id = v_entry.case_id;
end;
$$;

create or replace function public.nora_respond_to_case_entry(
  p_entry_id uuid,
  p_user_id uuid,
  p_response text,
  p_body jsonb
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_entry public.nora_case_entries%rowtype;
  v_side uuid;
  v_response uuid;
begin
  select * into v_entry
  from public.nora_case_entries where id = p_entry_id;
  if found then
    select m.side_id into v_side
    from public.nora_case_members m
    where m.case_id = v_entry.case_id and m.user_id = p_user_id
      and m.removed_at is null;
  end if;
  -- A private entry of another side is indistinguishable from no entry.
  if v_side is null
     or (v_entry.visibility <> 'shared' and v_entry.side_id <> v_side) then
    raise exception 'no such entry' using errcode = '42501';
  end if;

  insert into public.nora_case_entry_responses
    (entry_id, case_id, side_id, author_user_id, response, body)
  values
    (p_entry_id, v_entry.case_id, v_side, p_user_id, p_response,
     coalesce(p_body, '{}'::jsonb))
  returning id into v_response;

  update public.nora_cases set updated_at = now() where id = v_entry.case_id;
  return v_response;
end;
$$;

revoke all on function public.nora_case_members_guard_identity()
  from public, anon, authenticated;
revoke all on function public.nora_case_role_fits_side(text, text)
  from public, anon, authenticated;
revoke all on function public.nora_create_case(uuid, text, text, text, text, text, text)
  from public, anon, authenticated;
revoke all on function public.nora_case_memberships(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.nora_invite_to_case(uuid, uuid, text, text, boolean, uuid, text, text)
  from public, anon, authenticated;
revoke all on function public.nora_accept_case_invitation(uuid, uuid, text)
  from public, anon, authenticated;
revoke all on function public.nora_remove_case_member(uuid, uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.nora_case_entries_for(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.nora_case_entry_responses_for(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.nora_add_case_entry(uuid, uuid, text, text, jsonb, uuid)
  from public, anon, authenticated;
revoke all on function public.nora_withdraw_case_entry(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.nora_respond_to_case_entry(uuid, uuid, text, jsonb)
  from public, anon, authenticated;

grant execute on function public.nora_case_role_fits_side(text, text) to service_role;
grant execute on function public.nora_create_case(uuid, text, text, text, text, text, text) to service_role;
grant execute on function public.nora_case_memberships(uuid, uuid) to service_role;
grant execute on function public.nora_invite_to_case(uuid, uuid, text, text, boolean, uuid, text, text) to service_role;
grant execute on function public.nora_accept_case_invitation(uuid, uuid, text) to service_role;
grant execute on function public.nora_remove_case_member(uuid, uuid, uuid) to service_role;
grant execute on function public.nora_case_entries_for(uuid, uuid) to service_role;
grant execute on function public.nora_case_entry_responses_for(uuid, uuid) to service_role;
grant execute on function public.nora_add_case_entry(uuid, uuid, text, text, jsonb, uuid) to service_role;
grant execute on function public.nora_withdraw_case_entry(uuid, uuid) to service_role;
grant execute on function public.nora_respond_to_case_entry(uuid, uuid, text, jsonb) to service_role;
