-- Migration date: 2026-12-10

-- NORA shared case workspace, phase 4: the visitation, permanency, barrier,
-- assistance and communication tracks. Design: docs/phase4-tracks.md.
--
-- Each track is made of statements one side makes and the others confirm or
-- dispute, so each is an ordinary entry, under its author's side, shared or
-- private, append-only, corrected by supersession:
--
--   visit               one visit: held, partly held, cancelled or missed,
--                       and whose doing; keyed by date so sides that record
--                       the same visit can be compared
--   visitation_change   visitation suspended, restricted, expanded or
--                       reinstated, from a date, on what authority
--   permanency_goal     the permanency goal (and concurrent goal) as set by
--                       an order or plan
--   barrier             something standing in the way of a requirement
--                       (phase 0 kind; structured when the body has a category)
--   assistance          help offered: a referral, a ride, a payment
--                       (phase 0 kind; structured when the body has a category)
--   assistance_outcome  what became of an offer: accepted, declined,
--                       provided, not provided, unusable
--   communication       one message between sides, and whether it asked for
--                       a reply
--
-- Nothing derived is stored: visitation status, suspension length, goal
-- history, whether a barrier is substantiated or addressed, and what awaits a
-- reply are computed on every read (src/modules/cases/cases.tracks.ts) from
-- the entries the reader may see. No new table: every link these entries make
-- (to a requirement, an order, another entry) is checked here, at insert, so
-- that a shared entry can never point at a private one, nor at a record of
-- another case.

-- ---------------------------------------------------------------------------
-- Entry kinds
-- ---------------------------------------------------------------------------

alter table public.nora_case_entries
  drop constraint if exists nora_case_entries_kind_check;
alter table public.nora_case_entries
  add constraint nora_case_entries_kind_check
    check (kind in ('note', 'statement', 'event', 'requirement', 'barrier',
                    'assistance', 'finding', 'order_version', 'stage_claim',
                    'case_fact', 'document_type', 'flag_resolution', 'request',
                    'visit', 'visitation_change', 'permanency_goal',
                    'assistance_outcome', 'communication'));

-- ---------------------------------------------------------------------------
-- References
-- ---------------------------------------------------------------------------

-- May an entry written by p_side_id with p_visibility on p_case_id refer to
-- p_ref? The referenced record must be on the same case, of the expected
-- kind, live, visible to the writing side, and shared if the new entry is
-- shared. p_target is 'entry' (with p_kind), 'requirement' or 'order'. The
-- answer is the same whether the record is missing or merely hidden, so a
-- refusal never tells a side that another side's draft exists.
create or replace function public.nora_case_track_ref_ok(
  p_case_id uuid,
  p_side_id uuid,
  p_visibility text,
  p_target text,
  p_kind text,
  p_ref text
)
returns boolean
language plpgsql
stable
set search_path = public
as $$
declare
  v_entry public.nora_case_entries%rowtype;
  v_entry_id uuid;
begin
  if p_ref is null or p_ref !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  if p_target = 'requirement' then
    select r.origin_entry_id into v_entry_id from public.nora_case_requirements r
    where r.id = p_ref::uuid and r.case_id = p_case_id;
  elsif p_target = 'order' then
    select o.entry_id into v_entry_id from public.nora_case_orders o
    where o.id = p_ref::uuid and o.case_id = p_case_id;
  else
    v_entry_id := p_ref::uuid;
  end if;
  if v_entry_id is null then
    return false;
  end if;
  select * into v_entry from public.nora_case_entries where id = v_entry_id;
  if not found or v_entry.case_id <> p_case_id or v_entry.withdrawn_at is not null then
    return false;
  end if;
  if p_target = 'entry' and v_entry.kind <> p_kind then
    return false;
  end if;
  if v_entry.visibility <> 'shared' and v_entry.side_id <> p_side_id then
    return false;
  end if;
  if p_visibility = 'shared' and v_entry.visibility <> 'shared' then
    return false;
  end if;
  return true;
end;
$$;

-- Check every reference a track entry body makes. A list holds at most 50.
create or replace function public.nora_case_track_refs_ok(p_entry public.nora_case_entries)
returns boolean
language plpgsql
stable
set search_path = public
as $$
declare
  v_body jsonb := p_entry.body;
  v_ref text;
  v_list text;
  v_target text;
  v_kind text;
begin
  -- Single references.
  foreach v_list in array array['requirement_id', 'order_id', 'assistance_id', 'in_reply_to'] loop
    if not (v_body ? v_list) or jsonb_typeof(v_body->v_list) = 'null' then
      continue;
    end if;
    v_target := case v_list when 'requirement_id' then 'requirement'
                            when 'order_id' then 'order' else 'entry' end;
    v_kind := case v_list when 'assistance_id' then 'assistance'
                          when 'in_reply_to' then 'communication' else null end;
    if jsonb_typeof(v_body->v_list) <> 'string'
       or not public.nora_case_track_ref_ok(p_entry.case_id, p_entry.side_id,
            p_entry.visibility, v_target, v_kind, v_body->>v_list) then
      return false;
    end if;
  end loop;
  -- Lists of references.
  foreach v_list in array array['requirement_ids', 'barrier_ids'] loop
    if not (v_body ? v_list) then
      continue;
    end if;
    if jsonb_typeof(v_body->v_list) <> 'array' or jsonb_array_length(v_body->v_list) > 50 then
      return false;
    end if;
    for v_ref in select value #>> '{}' from jsonb_array_elements(v_body->v_list) loop
      if not public.nora_case_track_ref_ok(p_entry.case_id, p_entry.side_id,
           p_entry.visibility,
           case v_list when 'requirement_ids' then 'requirement' else 'entry' end,
           case v_list when 'barrier_ids' then 'barrier' else null end,
           v_ref) then
        return false;
      end if;
    end loop;
  end loop;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

-- Phase 3's guard, extended: the bodies of the phase 4 kinds are
-- shape-checked, their references checked, and a correction keeps its
-- subject (the same visit, the outcome of the same offer). The service
-- validates every body in full before any query; this is what binds.
create or replace function public.nora_case_entries_kind_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_prior public.nora_case_entries%rowtype;
  v_date constant text := '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';
  v_track boolean := false;
begin
  if new.kind = 'case_fact' then
    if coalesce(new.body->>'fact', '') !~ '^[A-Za-z][A-Za-z0-9]{0,63}$'
       or not (new.body ? 'value')
       or (new.body ? 'collection'
           and (coalesce(new.body->>'collection', '') !~ '^[A-Za-z][A-Za-z0-9]{0,63}$'
                or coalesce(new.body->>'item_key', '') !~ '^[A-Za-z0-9._-]{1,80}$')) then
      raise exception 'a fact names the fact, its value and, for an item, the collection and key'
        using errcode = '23514';
    end if;
  elsif new.kind = 'flag_resolution' then
    if char_length(coalesce(new.body->>'flag_key', '')) not between 1 and 400
       or coalesce(new.body->>'state', '') not in ('not_applicable', 'resolved')
       or char_length(btrim(coalesce(new.body->>'reason', ''))) not between 1 and 10000 then
      raise exception 'a flag resolution names the flag, a state and a reason'
        using errcode = '23514';
    end if;
  elsif new.kind = 'request' then
    if char_length(btrim(coalesce(new.body->>'title', ''))) not between 1 and 300 then
      raise exception 'a request has a title' using errcode = '23514';
    end if;
  elsif new.kind = 'visit' then
    v_track := true;
    if coalesce(new.body->>'visit_key', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}(\.[0-9]{1,2})?$'
       or coalesce(new.body->>'on', '') !~ v_date
       or left(new.body->>'visit_key', 10) <> new.body->>'on'
       -- list: visit_status
       or coalesce(new.body->>'status', '') not in ('held', 'partly_held', 'cancelled', 'no_show')
       or (new.body->>'status' <> 'held'
           -- list: visit_cause
           and coalesce(new.body->>'cause', '') not in ('parent', 'agency', 'provider', 'placement',
                                                        'child', 'suspension', 'court', 'other')) then
      raise exception 'a visit has a date key, a status and, unless held, a cause'
        using errcode = '23514';
    end if;
  elsif new.kind = 'visitation_change' then
    v_track := true;
    -- list: visitation_change
    if coalesce(new.body->>'change', '') not in ('suspended', 'restricted', 'expanded', 'reinstated')
       or coalesce(new.body->>'effective_on', '') !~ v_date
       -- list: visitation_authority
       or coalesce(new.body->>'authority', '') not in ('court_order', 'agency_decision', 'agreement', 'other')
       or (new.body->>'change' in ('suspended', 'restricted')
           and char_length(btrim(coalesce(new.body->>'reason', ''))) not between 1 and 10000) then
      raise exception 'a visitation change has a change, an effective date, an authority and, to suspend or restrict, a reason'
        using errcode = '23514';
    end if;
  elsif new.kind = 'permanency_goal' then
    v_track := true;
    -- list: permanency_goal
    if coalesce(new.body->>'goal', '') not in ('reunification', 'adoption', 'guardianship',
                                               'relative_placement', 'sustaining_care',
                                               'appla', 'other')
       or (new.body ? 'concurrent_goal' and jsonb_typeof(new.body->'concurrent_goal') <> 'null'
           and coalesce(new.body->>'concurrent_goal', '') not in ('reunification', 'adoption', 'guardianship',
                                                                  'relative_placement', 'sustaining_care',
                                                                  'appla', 'other'))
       or coalesce(new.body->>'set_on', '') !~ v_date
       -- list: permanency_source
       or coalesce(new.body->>'source', '') not in ('court_order', 'permanency_plan', 'case_plan',
                                                    'staffing', 'other') then
      raise exception 'a permanency goal has a goal, the date it was set and its source'
        using errcode = '23514';
    end if;
  elsif new.kind = 'barrier' and new.body ? 'category' then
    v_track := true;
    -- list: barrier_category
    if coalesce(new.body->>'category', '') not in ('transportation', 'housing', 'employment', 'cost',
                                                   'health', 'schedule', 'distance', 'language',
                                                   'provider_availability', 'communication',
                                                   'documentation', 'childcare', 'other')
       or char_length(btrim(coalesce(new.body->>'text', ''))) not between 1 and 10000
       or coalesce(new.body->>'raised_on', '') !~ v_date
       -- list: barrier_status
       or coalesce(new.body->>'status', '') not in ('open', 'resolved') then
      raise exception 'a barrier has a category, a description, the date raised and a status'
        using errcode = '23514';
    end if;
  elsif new.kind = 'assistance' and new.body ? 'category' then
    v_track := true;
    -- list: assistance_category
    if coalesce(new.body->>'category', '') not in ('referral', 'transportation', 'payment', 'voucher',
                                                   'housing', 'scheduling', 'interpreter', 'childcare',
                                                   'documentation', 'other')
       or char_length(btrim(coalesce(new.body->>'text', ''))) not between 1 and 10000
       or coalesce(new.body->>'offered_on', '') !~ v_date then
      raise exception 'assistance has a category, a description and the date offered'
        using errcode = '23514';
    end if;
  elsif new.kind = 'assistance_outcome' then
    v_track := true;
    -- list: assistance_outcome
    if coalesce(new.body->>'outcome', '') not in ('accepted', 'declined', 'provided',
                                                  'not_provided', 'unusable')
       or coalesce(new.body->>'on', '') !~ v_date
       or not (new.body ? 'assistance_id') then
      raise exception 'an outcome names the offer, the outcome and its date'
        using errcode = '23514';
    end if;
  elsif new.kind = 'communication' then
    v_track := true;
    -- list: communication_channel
    if coalesce(new.body->>'channel', '') not in ('email', 'phone', 'text', 'letter', 'in_person',
                                                  'portal', 'voicemail', 'filing', 'other')
       or coalesce(new.body->>'sent_on', '') !~ v_date
       or char_length(btrim(coalesce(new.body->>'subject', ''))) not between 1 and 300
       or (new.body ? 'reply_by' and jsonb_typeof(new.body->'reply_by') <> 'null'
           and coalesce(new.body->>'reply_by', '') !~ v_date) then
      raise exception 'a communication has a channel, a date and a subject'
        using errcode = '23514';
    end if;
  end if;

  if v_track and not public.nora_case_track_refs_ok(new) then
    raise exception 'an entry refers only to live records of its case that its side may see, and a shared entry only to shared ones'
      using errcode = '23514';
  end if;

  if new.supersedes_id is null then
    return new;
  end if;
  select * into v_prior
  from public.nora_case_entries where id = new.supersedes_id;
  if new.kind = 'order_version' or v_prior.kind = 'order_version' then
    raise exception 'an order version is withdrawn, not superseded'
      using errcode = '23514';
  end if;
  if v_prior.kind in ('requirement', 'stage_claim', 'case_fact', 'document_type',
                      'flag_resolution', 'request', 'visit', 'visitation_change',
                      'permanency_goal', 'barrier', 'assistance', 'assistance_outcome',
                      'communication')
     or new.kind in ('requirement', 'stage_claim', 'case_fact', 'document_type',
                     'flag_resolution', 'request', 'visit', 'visitation_change',
                     'permanency_goal', 'barrier', 'assistance', 'assistance_outcome',
                     'communication') then
    if v_prior.kind is distinct from new.kind then
      raise exception 'an entry is superseded by an entry of the same kind'
        using errcode = '23514';
    end if;
  end if;
  if new.kind = 'case_fact' and (
       v_prior.body->>'fact' is distinct from new.body->>'fact'
       or v_prior.body->>'collection' is distinct from new.body->>'collection'
       or v_prior.body->>'item_key' is distinct from new.body->>'item_key') then
    raise exception 'a fact is corrected by the same fact about the same item'
      using errcode = '23514';
  end if;
  if new.kind = 'flag_resolution'
     and v_prior.body->>'flag_key' is distinct from new.body->>'flag_key' then
    raise exception 'a resolution is corrected by a resolution of the same flag'
      using errcode = '23514';
  end if;
  if new.kind = 'visit'
     and v_prior.body->>'visit_key' is distinct from new.body->>'visit_key' then
    raise exception 'a visit is corrected by a statement of the same visit'
      using errcode = '23514';
  end if;
  if new.kind = 'assistance_outcome'
     and v_prior.body->>'assistance_id' is distinct from new.body->>'assistance_id' then
    raise exception 'an outcome is corrected by an outcome of the same offer'
      using errcode = '23514';
  end if;
  if new.kind in ('barrier', 'assistance')
     and (v_prior.body ? 'category') is distinct from (new.body ? 'category') then
    raise exception 'a structured entry is corrected by a structured entry'
      using errcode = '23514';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Operation
-- ---------------------------------------------------------------------------

-- Write one track entry. Like a phase 3 statement, a shared one may cite only
-- shared documents of the case; the kind guard checks its other references.
create or replace function public.nora_add_case_track_entry(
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
  v_doc text;
begin
  if p_kind not in ('visit', 'visitation_change', 'permanency_goal', 'barrier',
                    'assistance', 'assistance_outcome', 'communication') then
    raise exception 'not a phase 4 track kind' using errcode = '22023';
  end if;
  if p_kind in ('barrier', 'assistance') and not (coalesce(p_body, '{}'::jsonb) ? 'category') then
    raise exception 'a tracked barrier or offer has a category' using errcode = '22023';
  end if;
  if public.nora_case_seat(p_case_id, p_user_id) is null then
    raise exception 'not on this case' using errcode = '42501';
  end if;
  for v_doc in
    select value->>'case_document_id'
    from jsonb_array_elements(coalesce(p_body->'evidence', '[]'::jsonb))
  loop
    if v_doc is null or v_doc !~ '^[0-9a-f-]{36}$' then
      raise exception 'evidence names a case document' using errcode = '22023';
    end if;
    perform public.nora_case_check_document(p_case_id, p_visibility,
                                            v_doc::uuid, p_user_id);
  end loop;
  return public.nora_add_case_entry(p_case_id, p_user_id, p_visibility, p_kind,
                                    p_body, p_supersedes_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges
-- ---------------------------------------------------------------------------

revoke all on function public.nora_case_track_ref_ok(uuid, uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.nora_case_track_refs_ok(public.nora_case_entries) from public, anon, authenticated;
revoke all on function public.nora_case_entries_kind_guard() from public, anon, authenticated;
revoke all on function public.nora_add_case_track_entry(uuid, uuid, text, text, jsonb, uuid) from public, anon, authenticated;

grant execute on function public.nora_case_track_ref_ok(uuid, uuid, text, text, text, text) to service_role;
grant execute on function public.nora_case_track_refs_ok(public.nora_case_entries) to service_role;
grant execute on function public.nora_add_case_track_entry(uuid, uuid, text, text, jsonb, uuid) to service_role;
