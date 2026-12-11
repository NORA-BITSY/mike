-- Migration date: 2026-12-11

-- NORA court record status. Design: docs/nora-record-status.md.
--
-- A filed case document says nothing, on its own, about what the court did
-- with it. A proposed order is not an order; a declined proposed order shows
-- only what was asked for and refused; an appeal does not stay anything.
-- Each of those steps is now a statement a side makes about a case document:
-- a `record_event` entry ("this order was entered on 2026-03-02"), with a
-- write-once structure row naming the document, the event and its dates.
--
-- The document's status (proposed, declined, signed, entered, stayed,
-- vacated, superseded) and whether it is operative are derived from the
-- events the reader can see, in cases.recordStatus.ts, never stored. The
-- rules apply to every case type: nothing here reads a jurisdiction pack.

alter table public.nora_case_entries
  drop constraint if exists nora_case_entries_kind_check;
alter table public.nora_case_entries
  add constraint nora_case_entries_kind_check
    check (kind in ('note', 'statement', 'event', 'requirement', 'barrier',
                    'assistance', 'finding', 'order_version', 'stage_claim',
                    'case_fact', 'document_type', 'flag_resolution', 'request',
                    'visit', 'visitation_change', 'permanency_goal',
                    'assistance_outcome', 'communication', 'report_signoff',
                    'record_event'));

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------

-- One side's statement that a court record step happened to a filed case
-- document on a given day.
create table if not exists public.nora_case_record_events (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null
    references public.nora_cases(id) on delete cascade,
  case_document_id uuid not null
    references public.nora_case_documents(id) on delete cascade,
  entry_id uuid not null
    references public.nora_case_entries(id) on delete cascade,
  -- list: record_event (cases.recordStatus.ts RECORD_EVENTS; noraCaseRecordStatus.migration.test.ts keeps them in step)
  event text not null
    constraint nora_case_record_events_event_check
      check (event in ('filed', 'proposed', 'declined', 'signed', 'entered',
                       'served', 'stayed', 'stay_lifted', 'vacated',
                       'superseded', 'appealed', 'mandate_issued')),
  occurred_on date not null,
  -- Only an entered order may say when its terms take effect.
  effective_on date,
  -- The other document the step points at: the order that vacated or
  -- replaced this one, the stay order, the notice of appeal, the mandate.
  related_document_id uuid
    references public.nora_case_documents(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint nora_case_record_events_entry_unique unique (entry_id),
  constraint nora_case_record_events_effective_only_entered
    check (effective_on is null or event = 'entered'),
  constraint nora_case_record_events_not_self
    check (related_document_id is distinct from case_document_id)
);

create index if not exists idx_nora_case_record_events_case
  on public.nora_case_record_events(case_id, case_document_id, occurred_on, created_at, id);

alter table public.nora_case_record_events enable row level security;
revoke all on public.nora_case_record_events from public, anon, authenticated;
grant all on public.nora_case_record_events to service_role;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

-- Write-once, like every other structure row.
drop trigger if exists nora_case_record_events_structure_guard on public.nora_case_record_events;
create trigger nora_case_record_events_structure_guard
  before update or delete on public.nora_case_record_events
  for each row execute procedure public.nora_case_structure_guard();

-- A record event row points at a live record_event entry of the same case,
-- and names documents of that case.
create or replace function public.nora_case_record_events_entry_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_entry public.nora_case_entries%rowtype;
begin
  select * into v_entry from public.nora_case_entries where id = new.entry_id;
  if not found or v_entry.case_id <> new.case_id or v_entry.kind <> 'record_event'
     or v_entry.withdrawn_at is not null then
    raise exception 'a record event needs a live record_event entry of the same case'
      using errcode = '23514';
  end if;
  if not exists (
    select 1 from public.nora_case_documents d
    where d.id = new.case_document_id and d.case_id = new.case_id
  ) then
    raise exception 'a record event names a document of the same case'
      using errcode = '23514';
  end if;
  if new.related_document_id is not null and not exists (
    select 1 from public.nora_case_documents d
    where d.id = new.related_document_id and d.case_id = new.case_id
  ) then
    raise exception 'a record event names a document of the same case'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists nora_case_record_events_entry_guard on public.nora_case_record_events;
create trigger nora_case_record_events_entry_guard
  before insert on public.nora_case_record_events
  for each row execute procedure public.nora_case_record_events_entry_guard();

-- A record event is corrected only by a record event: neither side of a
-- supersession may change kind.
create or replace function public.nora_case_entries_record_event_kind_guard()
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
  if (new.kind = 'record_event' or v_prior_kind = 'record_event')
     and v_prior_kind is distinct from new.kind then
    raise exception 'an entry is superseded by an entry of the same kind'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists nora_case_entries_record_event_kind_guard on public.nora_case_entries;
create trigger nora_case_entries_record_event_kind_guard
  before insert on public.nora_case_entries
  for each row execute procedure public.nora_case_entries_record_event_kind_guard();

-- At commit: a record_event entry has its structure row. This is what stops
-- the generic entry route from writing one.
create or replace function public.nora_case_entries_record_event_link_check()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.kind <> 'record_event' then
    return null;
  end if;
  if not exists (select 1 from public.nora_case_entries where id = new.id) then
    return null;
  end if;
  if not exists (
    select 1 from public.nora_case_record_events where entry_id = new.id
  ) then
    raise exception 'a record event entry is written with its event'
      using errcode = '23514';
  end if;
  return null;
end;
$$;

drop trigger if exists nora_case_entries_record_event_link_check on public.nora_case_entries;
create constraint trigger nora_case_entries_record_event_link_check
  after insert on public.nora_case_entries
  deferrable initially deferred
  for each row execute procedure public.nora_case_entries_record_event_link_check();

-- ---------------------------------------------------------------------------
-- Writing
-- ---------------------------------------------------------------------------

-- Record that a court record step happened to a filed document. A shared
-- statement needs shared documents; a correction supersedes the side's
-- earlier statement about the same document.
create or replace function public.nora_add_case_record_event(
  p_case_document_id uuid,
  p_user_id uuid,
  p_visibility text,
  p_event text,
  p_occurred_on date,
  p_effective_on date,
  p_related_document_id uuid,
  p_body jsonb,
  p_supersedes_id uuid
)
returns table (record_event_id uuid, entry_id uuid)
language plpgsql
set search_path = public
as $$
declare
  v_doc public.nora_case_documents%rowtype;
  v_prior public.nora_case_record_events%rowtype;
  v_entry uuid;
  v_row uuid;
begin
  select * into v_doc from public.nora_case_documents where id = p_case_document_id;
  if not found then
    raise exception 'no such document on this case' using errcode = '42501';
  end if;
  perform public.nora_case_check_document(v_doc.case_id, p_visibility,
                                          p_case_document_id, p_user_id);
  if v_doc.withdrawn_at is not null then
    raise exception 'the document is withdrawn' using errcode = '55000';
  end if;
  if p_related_document_id is not null then
    perform public.nora_case_check_document(v_doc.case_id, p_visibility,
                                            p_related_document_id, p_user_id);
  end if;
  if p_supersedes_id is not null then
    select r.* into v_prior from public.nora_case_record_events r
    where r.entry_id = p_supersedes_id;
    if not found or v_prior.case_document_id <> p_case_document_id then
      raise exception 'a record event is corrected for the same document'
        using errcode = '23514';
    end if;
  end if;
  v_entry := public.nora_add_case_entry(
    v_doc.case_id, p_user_id, p_visibility, 'record_event',
    coalesce(p_body, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
      'case_document_id', p_case_document_id,
      'event', p_event,
      'occurred_on', p_occurred_on,
      'effective_on', p_effective_on,
      'related_document_id', p_related_document_id)),
    p_supersedes_id);
  insert into public.nora_case_record_events
    (case_id, case_document_id, entry_id, event, occurred_on, effective_on,
     related_document_id)
  values (v_doc.case_id, p_case_document_id, v_entry, p_event, p_occurred_on,
          p_effective_on, p_related_document_id)
  returning id into v_row;
  return query select v_row, v_entry;
end;
$$;

-- ---------------------------------------------------------------------------
-- Read path
-- ---------------------------------------------------------------------------

-- Record events whose entry the reader may see, about documents the reader
-- may see, and pointing only at documents the reader may see. A removed
-- member reads nothing.
create or replace function public.nora_case_record_events_for(p_case_id uuid, p_user_id uuid)
returns setof public.nora_case_record_events
language sql
stable
set search_path = public
as $$
  select r.* from public.nora_case_record_events r
  join public.nora_case_entries e on e.id = r.entry_id
  join public.nora_case_documents d on d.id = r.case_document_id
  join public.nora_case_members m
    on m.case_id = r.case_id and m.user_id = p_user_id and m.removed_at is null
  left join public.nora_case_documents rd on rd.id = r.related_document_id
  where r.case_id = p_case_id
    and (e.visibility = 'shared' or e.side_id = m.side_id)
    and (d.visibility = 'shared' or d.side_id = m.side_id)
    and (rd.id is null or rd.visibility = 'shared' or rd.side_id = m.side_id)
  order by r.case_document_id, r.occurred_on, r.created_at, r.id;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

revoke all on function public.nora_case_record_events_entry_guard() from public, anon, authenticated;
revoke all on function public.nora_case_entries_record_event_kind_guard() from public, anon, authenticated;
revoke all on function public.nora_case_entries_record_event_link_check() from public, anon, authenticated;
revoke all on function public.nora_add_case_record_event(uuid, uuid, text, text, date, date, uuid, jsonb, uuid) from public, anon, authenticated;
revoke all on function public.nora_case_record_events_for(uuid, uuid) from public, anon, authenticated;

grant execute on function public.nora_add_case_record_event(uuid, uuid, text, text, date, date, uuid, jsonb, uuid) to service_role;
grant execute on function public.nora_case_record_events_for(uuid, uuid) to service_role;
