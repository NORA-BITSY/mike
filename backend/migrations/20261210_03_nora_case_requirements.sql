-- Migration date: 2026-12-10

-- NORA shared case workspace, phase 2: court orders, the requirements drawn
-- from them, and six stages per requirement that every side can claim,
-- confirm or dispute. Design: docs/phase2-requirements.md.
--
-- Nothing here adds a second way to say something on the record. Every
-- statement is still a row in public.nora_case_entries, written under the
-- author's own side, append-only, superseded or withdrawn but never edited:
--
--   * an order version is an entry of kind 'order_version';
--   * a requirement's terms are an entry of kind 'requirement' (a later
--     version of the terms supersedes the earlier one);
--   * a claim about a stage is an entry of kind 'stage_claim'.
--
-- The tables below hold identity and links that a JSON body cannot: an
-- order across its versions, the numbered clauses of each version and how
-- they continue from the prior version, the requirement a set of terms and
-- claims belongs to. Each row names the entry that created it, and has that
-- entry's visibility: there is no visibility column to get wrong.
--
-- Confirm and dispute are phase 0 responses on those entries, under phase 0's
-- guards. Standing (proposed, agreed, entered, contested) and stage state are
-- derived from the entries and responses when read, never stored.

-- ---------------------------------------------------------------------------
-- Entry kinds
-- ---------------------------------------------------------------------------

alter table public.nora_case_entries
  drop constraint if exists nora_case_entries_kind_check;
alter table public.nora_case_entries
  add constraint nora_case_entries_kind_check
    check (kind in ('note', 'statement', 'event', 'requirement', 'barrier',
                    'assistance', 'finding', 'order_version', 'stage_claim'));

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

-- One court order, across all its versions. Identity only.
create table if not exists public.nora_case_orders (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.nora_cases(id) on delete cascade,
  order_kind text not null
    constraint nora_case_orders_kind_check
      check (order_kind in ('temporary_custody', 'dispositional', 'permanency',
                            'revision', 'change_of_placement', 'visitation',
                            'other')),
  title text not null
    constraint nora_case_orders_title_length
      check (char_length(btrim(title)) between 1 and 200),
  -- The entry of the first version. The order has that entry's visibility.
  entry_id uuid not null unique references public.nora_case_entries(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (case_id, id)
);

create index if not exists idx_nora_case_orders_case
  on public.nora_case_orders(case_id, created_at, id);

-- What an order said at one point.
create table if not exists public.nora_case_order_versions (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null,
  order_id uuid not null,
  version_no integer not null
    constraint nora_case_order_versions_no_positive check (version_no >= 1),
  entry_id uuid not null unique references public.nora_case_entries(id) on delete cascade,
  prior_version_id uuid,
  signed_on date,
  effective_on date,
  -- The filed copy of the signed order, when there is one.
  case_document_id uuid references public.nora_case_documents(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (case_id, id),
  unique (order_id, version_no),
  constraint nora_case_order_versions_order_fk
    foreign key (case_id, order_id)
    references public.nora_case_orders(case_id, id) on delete cascade,
  constraint nora_case_order_versions_prior_fk
    foreign key (case_id, prior_version_id)
    references public.nora_case_order_versions(case_id, id) on delete cascade,
  constraint nora_case_order_versions_prior_not_self
    check (prior_version_id is null or prior_version_id <> id)
);

create index if not exists idx_nora_case_order_versions_order
  on public.nora_case_order_versions(order_id, version_no);

-- The numbered terms of one version, and how each continues from the prior
-- version. Written once, with the version.
create table if not exists public.nora_case_order_clauses (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null,
  version_id uuid not null,
  clause_key text not null
    constraint nora_case_order_clauses_key_length
      check (char_length(btrim(clause_key)) between 1 and 40),
  position integer not null,
  text text not null
    constraint nora_case_order_clauses_text_length
      check (char_length(text) between 1 and 20000),
  prior_clause_id uuid,
  change text not null
    constraint nora_case_order_clauses_change_check
      check (change in ('added', 'changed', 'unchanged', 'removed')),
  created_at timestamptz not null default now(),
  unique (case_id, id),
  unique (version_id, clause_key),
  unique (version_id, prior_clause_id),
  constraint nora_case_order_clauses_version_fk
    foreign key (case_id, version_id)
    references public.nora_case_order_versions(case_id, id) on delete cascade,
  constraint nora_case_order_clauses_prior_fk
    foreign key (case_id, prior_clause_id)
    references public.nora_case_order_clauses(case_id, id) on delete cascade,
  constraint nora_case_order_clauses_change_shape check (
    (change = 'added' and prior_clause_id is null)
    or (change <> 'added' and prior_clause_id is not null)
  )
);

create index if not exists idx_nora_case_order_clauses_version
  on public.nora_case_order_clauses(version_id, position);

-- One thing someone must do. Its terms are entries (see the next table).
create table if not exists public.nora_case_requirements (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.nora_cases(id) on delete cascade,
  -- The order clause it comes from. Null when it rests on something else.
  clause_id uuid,
  basis text not null
    constraint nora_case_requirements_basis_check
      check (basis in ('order', 'case_plan', 'statute', 'agreement', 'other')),
  category text not null
    constraint nora_case_requirements_category_check
      check (category in ('condition_for_return', 'service', 'visitation',
                          'testing', 'assessment', 'communication',
                          'court_action', 'other')),
  -- The first terms entry. The requirement has that entry's visibility.
  origin_entry_id uuid not null unique references public.nora_case_entries(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (case_id, id),
  constraint nora_case_requirements_clause_fk
    foreign key (case_id, clause_id)
    references public.nora_case_order_clauses(case_id, id) on delete cascade,
  constraint nora_case_requirements_basis_clause
    check ((basis = 'order') = (clause_id is not null))
);

create index if not exists idx_nora_case_requirements_case
  on public.nora_case_requirements(case_id, created_at, id);

-- Every terms entry of a requirement: the first, and each that superseded
-- the one before. The current terms are the linked entry with no successor.
create table if not exists public.nora_case_requirement_terms (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null,
  requirement_id uuid not null,
  entry_id uuid not null unique references public.nora_case_entries(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint nora_case_requirement_terms_requirement_fk
    foreign key (case_id, requirement_id)
    references public.nora_case_requirements(case_id, id) on delete cascade
);

create index if not exists idx_nora_case_requirement_terms_requirement
  on public.nora_case_requirement_terms(requirement_id, created_at);

-- One side's claim about one stage of one requirement. The 'required' stage
-- has no claims: it is the requirement's own terms entry, confirmed or
-- disputed like any other.
create table if not exists public.nora_case_stage_claims (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null,
  requirement_id uuid not null,
  stage text not null
    constraint nora_case_stage_claims_stage_check
      check (stage in ('communicated', 'enabled', 'attempted', 'completed',
                       'verified')),
  claim text not null
    constraint nora_case_stage_claims_claim_check
      check (claim in ('met', 'partly_met', 'not_met', 'not_applicable')),
  -- For a recurring requirement: which occurrence ('2027-01-14', '2027-W03').
  -- Empty string is "the requirement as a whole".
  occurrence text not null default ''
    constraint nora_case_stage_claims_occurrence_length
      check (char_length(occurrence) <= 40),
  entry_id uuid not null unique references public.nora_case_entries(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint nora_case_stage_claims_requirement_fk
    foreign key (case_id, requirement_id)
    references public.nora_case_requirements(case_id, id) on delete cascade
);

create index if not exists idx_nora_case_stage_claims_requirement
  on public.nora_case_stage_claims(requirement_id, stage, occurrence, created_at);
create index if not exists idx_nora_case_stage_claims_case
  on public.nora_case_stage_claims(case_id);

alter table public.nora_case_orders enable row level security;
alter table public.nora_case_order_versions enable row level security;
alter table public.nora_case_order_clauses enable row level security;
alter table public.nora_case_requirements enable row level security;
alter table public.nora_case_requirement_terms enable row level security;
alter table public.nora_case_stage_claims enable row level security;

revoke all on public.nora_case_orders from public, anon, authenticated;
revoke all on public.nora_case_order_versions from public, anon, authenticated;
revoke all on public.nora_case_order_clauses from public, anon, authenticated;
revoke all on public.nora_case_requirements from public, anon, authenticated;
revoke all on public.nora_case_requirement_terms from public, anon, authenticated;
revoke all on public.nora_case_stage_claims from public, anon, authenticated;

grant all on public.nora_case_orders to service_role;
grant all on public.nora_case_order_versions to service_role;
grant all on public.nora_case_order_clauses to service_role;
grant all on public.nora_case_requirements to service_role;
grant all on public.nora_case_requirement_terms to service_role;
grant all on public.nora_case_stage_claims to service_role;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

-- Structure rows are written once. While the case exists they are never
-- updated or deleted; the cascade from a deleted case still works. Every
-- foreign key above cascades for that reason: with these guards (and the
-- phase 0 and phase 1 guards on entries and documents) a cascade can only
-- start from a deleted case, and it has to be able to remove rows in any
-- order.
create or replace function public.nora_case_structure_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from public.nora_cases where id = old.case_id) then
      return old;
    end if;
    raise exception 'order and requirement records cannot be deleted'
      using errcode = '23514';
  end if;
  raise exception 'order and requirement records cannot be edited'
    using errcode = '23514';
end;
$$;

drop trigger if exists nora_case_orders_structure_guard on public.nora_case_orders;
create trigger nora_case_orders_structure_guard
  before update or delete on public.nora_case_orders
  for each row execute procedure public.nora_case_structure_guard();
drop trigger if exists nora_case_order_versions_structure_guard on public.nora_case_order_versions;
create trigger nora_case_order_versions_structure_guard
  before update or delete on public.nora_case_order_versions
  for each row execute procedure public.nora_case_structure_guard();
drop trigger if exists nora_case_order_clauses_structure_guard on public.nora_case_order_clauses;
create trigger nora_case_order_clauses_structure_guard
  before update or delete on public.nora_case_order_clauses
  for each row execute procedure public.nora_case_structure_guard();
drop trigger if exists nora_case_requirements_structure_guard on public.nora_case_requirements;
create trigger nora_case_requirements_structure_guard
  before update or delete on public.nora_case_requirements
  for each row execute procedure public.nora_case_structure_guard();
drop trigger if exists nora_case_requirement_terms_structure_guard on public.nora_case_requirement_terms;
create trigger nora_case_requirement_terms_structure_guard
  before update or delete on public.nora_case_requirement_terms
  for each row execute procedure public.nora_case_structure_guard();
drop trigger if exists nora_case_stage_claims_structure_guard on public.nora_case_stage_claims;
create trigger nora_case_stage_claims_structure_guard
  before update or delete on public.nora_case_stage_claims
  for each row execute procedure public.nora_case_structure_guard();

-- A structure row points at a live entry of the right kind on the same case.
create or replace function public.nora_case_structure_entry_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_entry public.nora_case_entries%rowtype;
  v_entry_id uuid;
  v_kind text;
begin
  case tg_table_name
    when 'nora_case_orders' then
      v_entry_id := new.entry_id; v_kind := 'order_version';
    when 'nora_case_order_versions' then
      v_entry_id := new.entry_id; v_kind := 'order_version';
    when 'nora_case_requirements' then
      v_entry_id := new.origin_entry_id; v_kind := 'requirement';
    when 'nora_case_requirement_terms' then
      v_entry_id := new.entry_id; v_kind := 'requirement';
    when 'nora_case_stage_claims' then
      v_entry_id := new.entry_id; v_kind := 'stage_claim';
  end case;
  select * into v_entry from public.nora_case_entries where id = v_entry_id;
  if not found or v_entry.case_id <> new.case_id or v_entry.kind <> v_kind
     or v_entry.withdrawn_at is not null then
    raise exception 'a % row needs a live % entry of the same case',
      tg_table_name, v_kind using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists nora_case_orders_entry_guard on public.nora_case_orders;
create trigger nora_case_orders_entry_guard
  before insert on public.nora_case_orders
  for each row execute procedure public.nora_case_structure_entry_guard();
drop trigger if exists nora_case_order_versions_entry_guard on public.nora_case_order_versions;
create trigger nora_case_order_versions_entry_guard
  before insert on public.nora_case_order_versions
  for each row execute procedure public.nora_case_structure_entry_guard();
drop trigger if exists nora_case_requirements_entry_guard on public.nora_case_requirements;
create trigger nora_case_requirements_entry_guard
  before insert on public.nora_case_requirements
  for each row execute procedure public.nora_case_structure_entry_guard();
drop trigger if exists nora_case_requirement_terms_entry_guard on public.nora_case_requirement_terms;
create trigger nora_case_requirement_terms_entry_guard
  before insert on public.nora_case_requirement_terms
  for each row execute procedure public.nora_case_structure_entry_guard();
drop trigger if exists nora_case_stage_claims_entry_guard on public.nora_case_stage_claims;
create trigger nora_case_stage_claims_entry_guard
  before insert on public.nora_case_stage_claims
  for each row execute procedure public.nora_case_structure_entry_guard();

-- Supersession keeps its kind. An order version is never superseded: a
-- mistake is withdrawn and recorded again, a new order is a new version.
create or replace function public.nora_case_entries_kind_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_prior_kind text;
begin
  if new.supersedes_id is null then
    return new;
  end if;
  select kind into v_prior_kind
  from public.nora_case_entries where id = new.supersedes_id;
  if new.kind = 'order_version' or v_prior_kind = 'order_version' then
    raise exception 'an order version is withdrawn, not superseded'
      using errcode = '23514';
  end if;
  if v_prior_kind in ('requirement', 'stage_claim')
     or new.kind in ('requirement', 'stage_claim') then
    if v_prior_kind is distinct from new.kind then
      raise exception 'an entry is superseded by an entry of the same kind'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists nora_case_entries_kind_guard on public.nora_case_entries;
create trigger nora_case_entries_kind_guard
  before insert on public.nora_case_entries
  for each row execute procedure public.nora_case_entries_kind_guard();

-- At commit: an order version or stage claim entry has its structure row,
-- and an entry that supersedes requirement terms is itself linked as terms.
-- This is what stops the generic entry route from writing either kind.
create or replace function public.nora_case_entries_link_check()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not exists (select 1 from public.nora_case_entries where id = new.id) then
    return null;
  end if;
  if new.kind = 'order_version' and not exists (
    select 1 from public.nora_case_order_versions where entry_id = new.id
  ) then
    raise exception 'an order version entry is written with its version'
      using errcode = '23514';
  end if;
  if new.kind = 'stage_claim' and not exists (
    select 1 from public.nora_case_stage_claims where entry_id = new.id
  ) then
    raise exception 'a stage claim entry is written with its claim'
      using errcode = '23514';
  end if;
  if new.kind = 'requirement' and new.supersedes_id is not null
     and exists (
       select 1 from public.nora_case_requirement_terms
       where entry_id = new.supersedes_id
     )
     and not exists (
       select 1 from public.nora_case_requirement_terms where entry_id = new.id
     ) then
    raise exception 'new terms of a requirement are written through the requirement'
      using errcode = '23514';
  end if;
  return null;
end;
$$;

drop trigger if exists nora_case_entries_link_check on public.nora_case_entries;
create constraint trigger nora_case_entries_link_check
  after insert on public.nora_case_entries
  deferrable initially deferred
  for each row execute procedure public.nora_case_entries_link_check();

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

-- The caller's live seat, or 42501.
create or replace function public.nora_case_seat(p_case_id uuid, p_user_id uuid)
returns uuid
language sql
stable
set search_path = public
as $$
  select m.side_id from public.nora_case_members m
  where m.case_id = p_case_id and m.user_id = p_user_id and m.removed_at is null;
$$;

-- Can this reader see this entry? Same rule as nora_case_entries_for.
create or replace function public.nora_case_entry_visible(p_entry_id uuid, p_user_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
  select exists (
    select 1
    from public.nora_case_entries e
    join public.nora_case_members m
      on m.case_id = e.case_id and m.user_id = p_user_id and m.removed_at is null
    where e.id = p_entry_id
      and (e.visibility = 'shared' or e.side_id = m.side_id)
  );
$$;

-- A shared statement may not lean on something only one side can see.
create or replace function public.nora_case_check_reference(
  p_visibility text,
  p_ref_entry_id uuid,
  p_user_id uuid
)
returns void
language plpgsql
stable
set search_path = public
as $$
begin
  if not public.nora_case_entry_visible(p_ref_entry_id, p_user_id) then
    raise exception 'no such record on this case' using errcode = '42501';
  end if;
  if p_visibility = 'shared' and
     (select visibility from public.nora_case_entries where id = p_ref_entry_id) <> 'shared' then
    raise exception 'a shared entry cannot refer to a private one'
      using errcode = '23514';
  end if;
end;
$$;

-- A case document cited by an entry: on this case, visible to the caller,
-- and shared if the citing entry is shared.
create or replace function public.nora_case_check_document(
  p_case_id uuid,
  p_visibility text,
  p_case_document_id uuid,
  p_user_id uuid
)
returns void
language plpgsql
stable
set search_path = public
as $$
declare
  v_doc public.nora_case_documents%rowtype;
  v_side uuid := public.nora_case_seat(p_case_id, p_user_id);
begin
  select * into v_doc from public.nora_case_documents where id = p_case_document_id;
  if not found or v_doc.case_id <> p_case_id
     or (v_doc.visibility <> 'shared' and v_doc.side_id is distinct from v_side) then
    raise exception 'no such document on this case' using errcode = '42501';
  end if;
  if p_visibility = 'shared' and v_doc.visibility <> 'shared' then
    raise exception 'a shared entry cannot cite a private document'
      using errcode = '23514';
  end if;
end;
$$;

-- Write the clauses of a version from a JSON array, pairing each with a
-- clause of the prior version (explicitly by prior_clause_key, else by its
-- own key), then record the prior clauses that did not continue as removed.
create or replace function public.nora_case_write_clauses(
  p_case_id uuid,
  p_version_id uuid,
  p_prior_version_id uuid,
  p_clauses jsonb
)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_clause jsonb;
  v_pos integer := 0;
  v_key text;
  v_text text;
  v_prior_key text;
  v_prior public.nora_case_order_clauses%rowtype;
  v_change text;
begin
  if jsonb_typeof(p_clauses) <> 'array' or jsonb_array_length(p_clauses) = 0
     or jsonb_array_length(p_clauses) > 500 then
    raise exception 'an order version has 1 to 500 clauses' using errcode = '22023';
  end if;
  for v_clause in select value from jsonb_array_elements(p_clauses) loop
    v_pos := v_pos + 1;
    v_key := btrim(v_clause->>'clause_key');
    v_text := v_clause->>'text';
    v_prior_key := nullif(btrim(coalesce(v_clause->>'prior_clause_key', '')), '');
    v_prior := null;
    if p_prior_version_id is not null then
      select * into v_prior from public.nora_case_order_clauses
      where version_id = p_prior_version_id
        and clause_key = coalesce(v_prior_key, v_key)
        and change <> 'removed';
      if v_prior_key is not null and v_prior.id is null then
        raise exception 'prior_clause_key names no clause of the prior version'
          using errcode = '22023';
      end if;
    elsif v_prior_key is not null then
      raise exception 'a first version has no prior clauses' using errcode = '22023';
    end if;
    if v_prior.id is null then
      v_change := 'added';
    elsif v_prior.text = v_text then
      v_change := 'unchanged';
    else
      v_change := 'changed';
    end if;
    insert into public.nora_case_order_clauses
      (case_id, version_id, clause_key, position, text, prior_clause_id, change)
    values
      (p_case_id, p_version_id, v_key, v_pos, v_text, v_prior.id, v_change);
  end loop;

  if p_prior_version_id is not null then
    insert into public.nora_case_order_clauses
      (case_id, version_id, clause_key, position, text, prior_clause_id, change)
    select p_case_id, p_version_id,
           -- A removed clause keeps its key unless a new clause took it.
           case when exists (
             select 1 from public.nora_case_order_clauses n
             where n.version_id = p_version_id and n.clause_key = old.clause_key
           ) then left('removed:' || old.clause_key, 40) else old.clause_key end,
           v_pos + row_number() over (order by old.position),
           old.text, old.id, 'removed'
    from public.nora_case_order_clauses old
    where old.version_id = p_prior_version_id
      and old.change <> 'removed'
      and not exists (
        select 1 from public.nora_case_order_clauses n
        where n.version_id = p_version_id and n.prior_clause_id = old.id
      );
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Operations. Each takes the acting user; the side always comes from the
-- caller's membership, through nora_add_case_entry.
-- ---------------------------------------------------------------------------

create or replace function public.nora_record_case_order(
  p_case_id uuid,
  p_user_id uuid,
  p_visibility text,
  p_order_kind text,
  p_title text,
  p_signed_on date,
  p_effective_on date,
  p_case_document_id uuid,
  p_clauses jsonb
)
returns table (order_id uuid, version_id uuid, entry_id uuid)
language plpgsql
set search_path = public
as $$
declare
  v_entry uuid;
  v_order uuid;
  v_version uuid;
begin
  if public.nora_case_seat(p_case_id, p_user_id) is null then
    raise exception 'not on this case' using errcode = '42501';
  end if;
  if p_case_document_id is not null then
    perform public.nora_case_check_document(p_case_id, p_visibility, p_case_document_id, p_user_id);
  end if;
  v_entry := public.nora_add_case_entry(
    p_case_id, p_user_id, p_visibility, 'order_version',
    jsonb_build_object(
      'text', btrim(p_title),
      'order_kind', p_order_kind,
      'title', btrim(p_title),
      'version_no', 1,
      'signed_on', p_signed_on,
      'effective_on', p_effective_on,
      'case_document_id', p_case_document_id,
      'clauses', p_clauses
    ),
    null);
  insert into public.nora_case_orders (case_id, order_kind, title, entry_id)
  values (p_case_id, p_order_kind, btrim(p_title), v_entry)
  returning id into v_order;
  insert into public.nora_case_order_versions
    (case_id, order_id, version_no, entry_id, prior_version_id, signed_on,
     effective_on, case_document_id)
  values (p_case_id, v_order, 1, v_entry, null, p_signed_on, p_effective_on,
          p_case_document_id)
  returning id into v_version;
  perform public.nora_case_write_clauses(p_case_id, v_version, null, p_clauses);
  return query select v_order, v_version, v_entry;
end;
$$;

create or replace function public.nora_revise_case_order(
  p_order_id uuid,
  p_user_id uuid,
  p_visibility text,
  p_prior_version_id uuid,
  p_signed_on date,
  p_effective_on date,
  p_case_document_id uuid,
  p_clauses jsonb
)
returns table (version_id uuid, entry_id uuid)
language plpgsql
set search_path = public
as $$
declare
  v_order public.nora_case_orders%rowtype;
  v_prior public.nora_case_order_versions%rowtype;
  v_entry uuid;
  v_version uuid;
  v_no integer;
begin
  select * into v_order from public.nora_case_orders where id = p_order_id;
  if not found or not public.nora_case_entry_visible(v_order.entry_id, p_user_id) then
    raise exception 'no such order on this case' using errcode = '42501';
  end if;
  -- A private order stays private: its revisions cannot be shared.
  perform public.nora_case_check_reference(p_visibility, v_order.entry_id, p_user_id);
  select * into v_prior from public.nora_case_order_versions
  where id = p_prior_version_id and order_id = p_order_id;
  if not found then
    raise exception 'prior_version_id is not a version of this order'
      using errcode = '22023';
  end if;
  perform public.nora_case_check_reference(p_visibility, v_prior.entry_id, p_user_id);
  if p_case_document_id is not null then
    perform public.nora_case_check_document(v_order.case_id, p_visibility,
                                            p_case_document_id, p_user_id);
  end if;
  -- Serialise version numbers per order.
  perform 1 from public.nora_cases where id = v_order.case_id for update;
  select coalesce(max(version_no), 0) + 1 into v_no
  from public.nora_case_order_versions where order_id = p_order_id;

  v_entry := public.nora_add_case_entry(
    v_order.case_id, p_user_id, p_visibility, 'order_version',
    jsonb_build_object(
      'text', v_order.title,
      'order_id', p_order_id,
      'order_kind', v_order.order_kind,
      'title', v_order.title,
      'version_no', v_no,
      'prior_version_id', p_prior_version_id,
      'signed_on', p_signed_on,
      'effective_on', p_effective_on,
      'case_document_id', p_case_document_id,
      'clauses', p_clauses
    ),
    null);
  insert into public.nora_case_order_versions
    (case_id, order_id, version_no, entry_id, prior_version_id, signed_on,
     effective_on, case_document_id)
  values (v_order.case_id, p_order_id, v_no, v_entry, p_prior_version_id,
          p_signed_on, p_effective_on, p_case_document_id)
  returning id into v_version;
  perform public.nora_case_write_clauses(v_order.case_id, v_version,
                                         p_prior_version_id, p_clauses);
  return query select v_version, v_entry;
end;
$$;

create or replace function public.nora_record_case_requirement(
  p_case_id uuid,
  p_user_id uuid,
  p_visibility text,
  p_clause_id uuid,
  p_basis text,
  p_category text,
  p_terms jsonb
)
returns table (requirement_id uuid, entry_id uuid)
language plpgsql
set search_path = public
as $$
declare
  v_clause_entry uuid;
  v_entry uuid;
  v_requirement uuid;
begin
  if public.nora_case_seat(p_case_id, p_user_id) is null then
    raise exception 'not on this case' using errcode = '42501';
  end if;
  if p_clause_id is not null then
    select v.entry_id into v_clause_entry
    from public.nora_case_order_clauses c
    join public.nora_case_order_versions v on v.id = c.version_id
    where c.id = p_clause_id and c.case_id = p_case_id and c.change <> 'removed';
    if not found then
      raise exception 'no such clause on this case' using errcode = '42501';
    end if;
    perform public.nora_case_check_reference(p_visibility, v_clause_entry, p_user_id);
  end if;
  v_entry := public.nora_add_case_entry(
    p_case_id, p_user_id, p_visibility, 'requirement', p_terms, null);
  insert into public.nora_case_requirements
    (case_id, clause_id, basis, category, origin_entry_id)
  values (p_case_id, p_clause_id, p_basis, p_category, v_entry)
  returning id into v_requirement;
  insert into public.nora_case_requirement_terms (case_id, requirement_id, entry_id)
  values (p_case_id, v_requirement, v_entry);
  return query select v_requirement, v_entry;
end;
$$;

-- New terms supersede the current ones. Only the side that wrote the
-- current terms can do this (phase 0's supersession rule); another side
-- that disagrees disputes the terms instead.
create or replace function public.nora_revise_case_requirement_terms(
  p_requirement_id uuid,
  p_user_id uuid,
  p_terms jsonb
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_req public.nora_case_requirements%rowtype;
  v_current public.nora_case_entries%rowtype;
  v_entry uuid;
begin
  select * into v_req from public.nora_case_requirements where id = p_requirement_id;
  if not found or not public.nora_case_entry_visible(v_req.origin_entry_id, p_user_id) then
    raise exception 'no such requirement on this case' using errcode = '42501';
  end if;
  select e.* into v_current
  from public.nora_case_requirement_terms t
  join public.nora_case_entries e on e.id = t.entry_id
  where t.requirement_id = p_requirement_id
    and not exists (
      select 1 from public.nora_case_entries s where s.supersedes_id = e.id
    );
  if v_current.withdrawn_at is not null then
    raise exception 'the requirement has been withdrawn' using errcode = '55000';
  end if;
  if v_current.side_id is distinct from public.nora_case_seat(v_req.case_id, p_user_id) then
    raise exception 'only the side that wrote the terms can revise them'
      using errcode = '42501';
  end if;
  v_entry := public.nora_add_case_entry(
    v_req.case_id, p_user_id, v_current.visibility, 'requirement', p_terms,
    v_current.id);
  insert into public.nora_case_requirement_terms (case_id, requirement_id, entry_id)
  values (v_req.case_id, p_requirement_id, v_entry);
  return v_entry;
end;
$$;

create or replace function public.nora_add_case_stage_claim(
  p_requirement_id uuid,
  p_user_id uuid,
  p_visibility text,
  p_stage text,
  p_claim text,
  p_occurrence text,
  p_body jsonb,
  p_supersedes_id uuid
)
returns table (claim_id uuid, entry_id uuid)
language plpgsql
set search_path = public
as $$
declare
  v_req public.nora_case_requirements%rowtype;
  v_prior public.nora_case_stage_claims%rowtype;
  v_doc text;
  v_entry uuid;
  v_claim uuid;
begin
  select * into v_req from public.nora_case_requirements where id = p_requirement_id;
  if not found or not public.nora_case_entry_visible(v_req.origin_entry_id, p_user_id) then
    raise exception 'no such requirement on this case' using errcode = '42501';
  end if;
  perform public.nora_case_check_reference(p_visibility, v_req.origin_entry_id, p_user_id);
  if p_supersedes_id is not null then
    select c.* into v_prior from public.nora_case_stage_claims c
    where c.entry_id = p_supersedes_id;
    if not found or v_prior.requirement_id <> p_requirement_id
       or v_prior.stage <> p_stage
       or v_prior.occurrence <> coalesce(p_occurrence, '') then
      raise exception 'a claim is corrected by a claim on the same stage'
        using errcode = '23514';
    end if;
  end if;
  for v_doc in
    select value->>'case_document_id'
    from jsonb_array_elements(coalesce(p_body->'evidence', '[]'::jsonb))
  loop
    if v_doc is null or v_doc !~ '^[0-9a-f-]{36}$' then
      raise exception 'evidence names a case document' using errcode = '22023';
    end if;
    perform public.nora_case_check_document(v_req.case_id, p_visibility,
                                            v_doc::uuid, p_user_id);
  end loop;
  v_entry := public.nora_add_case_entry(
    v_req.case_id, p_user_id, p_visibility, 'stage_claim',
    p_body || jsonb_build_object(
      'requirement_id', p_requirement_id,
      'stage', p_stage,
      'claim', p_claim,
      'occurrence', coalesce(p_occurrence, '')),
    p_supersedes_id);
  insert into public.nora_case_stage_claims
    (case_id, requirement_id, stage, claim, occurrence, entry_id)
  values (v_req.case_id, p_requirement_id, p_stage, p_claim,
          coalesce(p_occurrence, ''), v_entry)
  returning id into v_claim;
  return query select v_claim, v_entry;
end;
$$;

-- ---------------------------------------------------------------------------
-- Read paths. Each returns only rows whose entry the reader may see; a
-- removed member reads nothing.
-- ---------------------------------------------------------------------------

create or replace function public.nora_case_orders_for(p_case_id uuid, p_user_id uuid)
returns setof public.nora_case_orders
language sql
stable
set search_path = public
as $$
  select o.* from public.nora_case_orders o
  join public.nora_case_entries e on e.id = o.entry_id
  join public.nora_case_members m
    on m.case_id = o.case_id and m.user_id = p_user_id and m.removed_at is null
  where o.case_id = p_case_id
    and (e.visibility = 'shared' or e.side_id = m.side_id)
  order by o.created_at, o.id;
$$;

create or replace function public.nora_case_order_versions_for(p_case_id uuid, p_user_id uuid)
returns setof public.nora_case_order_versions
language sql
stable
set search_path = public
as $$
  select v.* from public.nora_case_order_versions v
  join public.nora_case_entries e on e.id = v.entry_id
  join public.nora_case_members m
    on m.case_id = v.case_id and m.user_id = p_user_id and m.removed_at is null
  where v.case_id = p_case_id
    and (e.visibility = 'shared' or e.side_id = m.side_id)
  order by v.order_id, v.version_no;
$$;

create or replace function public.nora_case_order_clauses_for(p_case_id uuid, p_user_id uuid)
returns setof public.nora_case_order_clauses
language sql
stable
set search_path = public
as $$
  select c.* from public.nora_case_order_clauses c
  join public.nora_case_order_versions v on v.id = c.version_id
  join public.nora_case_entries e on e.id = v.entry_id
  join public.nora_case_members m
    on m.case_id = c.case_id and m.user_id = p_user_id and m.removed_at is null
  where c.case_id = p_case_id
    and (e.visibility = 'shared' or e.side_id = m.side_id)
  order by c.version_id, c.position;
$$;

create or replace function public.nora_case_requirements_for(p_case_id uuid, p_user_id uuid)
returns setof public.nora_case_requirements
language sql
stable
set search_path = public
as $$
  select r.* from public.nora_case_requirements r
  join public.nora_case_entries e on e.id = r.origin_entry_id
  join public.nora_case_members m
    on m.case_id = r.case_id and m.user_id = p_user_id and m.removed_at is null
  where r.case_id = p_case_id
    and (e.visibility = 'shared' or e.side_id = m.side_id)
  order by r.created_at, r.id;
$$;

create or replace function public.nora_case_requirement_terms_for(p_case_id uuid, p_user_id uuid)
returns setof public.nora_case_requirement_terms
language sql
stable
set search_path = public
as $$
  select t.* from public.nora_case_requirement_terms t
  join public.nora_case_entries e on e.id = t.entry_id
  join public.nora_case_members m
    on m.case_id = t.case_id and m.user_id = p_user_id and m.removed_at is null
  where t.case_id = p_case_id
    and (e.visibility = 'shared' or e.side_id = m.side_id)
  order by t.requirement_id, t.created_at, t.id;
$$;

create or replace function public.nora_case_stage_claims_for(p_case_id uuid, p_user_id uuid)
returns setof public.nora_case_stage_claims
language sql
stable
set search_path = public
as $$
  select c.* from public.nora_case_stage_claims c
  join public.nora_case_entries e on e.id = c.entry_id
  join public.nora_case_members m
    on m.case_id = c.case_id and m.user_id = p_user_id and m.removed_at is null
  where c.case_id = p_case_id
    and (e.visibility = 'shared' or e.side_id = m.side_id)
  order by c.requirement_id, c.stage, c.occurrence, c.created_at, c.id;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

revoke all on function public.nora_case_structure_guard() from public, anon, authenticated;
revoke all on function public.nora_case_structure_entry_guard() from public, anon, authenticated;
revoke all on function public.nora_case_entries_kind_guard() from public, anon, authenticated;
revoke all on function public.nora_case_entries_link_check() from public, anon, authenticated;
revoke all on function public.nora_case_seat(uuid, uuid) from public, anon, authenticated;
revoke all on function public.nora_case_entry_visible(uuid, uuid) from public, anon, authenticated;
revoke all on function public.nora_case_check_reference(text, uuid, uuid) from public, anon, authenticated;
revoke all on function public.nora_case_check_document(uuid, text, uuid, uuid) from public, anon, authenticated;
revoke all on function public.nora_case_write_clauses(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.nora_record_case_order(uuid, uuid, text, text, text, date, date, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.nora_revise_case_order(uuid, uuid, text, uuid, date, date, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.nora_record_case_requirement(uuid, uuid, text, uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.nora_revise_case_requirement_terms(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public.nora_add_case_stage_claim(uuid, uuid, text, text, text, text, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.nora_case_orders_for(uuid, uuid) from public, anon, authenticated;
revoke all on function public.nora_case_order_versions_for(uuid, uuid) from public, anon, authenticated;
revoke all on function public.nora_case_order_clauses_for(uuid, uuid) from public, anon, authenticated;
revoke all on function public.nora_case_requirements_for(uuid, uuid) from public, anon, authenticated;
revoke all on function public.nora_case_requirement_terms_for(uuid, uuid) from public, anon, authenticated;
revoke all on function public.nora_case_stage_claims_for(uuid, uuid) from public, anon, authenticated;

grant execute on function public.nora_case_seat(uuid, uuid) to service_role;
grant execute on function public.nora_case_entry_visible(uuid, uuid) to service_role;
grant execute on function public.nora_case_check_reference(text, uuid, uuid) to service_role;
grant execute on function public.nora_case_check_document(uuid, text, uuid, uuid) to service_role;
grant execute on function public.nora_case_write_clauses(uuid, uuid, uuid, jsonb) to service_role;
grant execute on function public.nora_record_case_order(uuid, uuid, text, text, text, date, date, uuid, jsonb) to service_role;
grant execute on function public.nora_revise_case_order(uuid, uuid, text, uuid, date, date, uuid, jsonb) to service_role;
grant execute on function public.nora_record_case_requirement(uuid, uuid, text, uuid, text, text, jsonb) to service_role;
grant execute on function public.nora_revise_case_requirement_terms(uuid, uuid, jsonb) to service_role;
grant execute on function public.nora_add_case_stage_claim(uuid, uuid, text, text, text, text, jsonb, uuid) to service_role;
grant execute on function public.nora_case_orders_for(uuid, uuid) to service_role;
grant execute on function public.nora_case_order_versions_for(uuid, uuid) to service_role;
grant execute on function public.nora_case_order_clauses_for(uuid, uuid) to service_role;
grant execute on function public.nora_case_requirements_for(uuid, uuid) to service_role;
grant execute on function public.nora_case_requirement_terms_for(uuid, uuid) to service_role;
grant execute on function public.nora_case_stage_claims_for(uuid, uuid) to service_role;
