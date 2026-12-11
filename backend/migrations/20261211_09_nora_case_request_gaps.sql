-- Migration date: 2026-12-11

-- NORA shared case workspace: what a records request asked for against what
-- came back. Design: docs/nora-request-gaps.md.
--
-- Phase 3 gave a side a way to record a request to another side ("we asked
-- the department for the visit logs on ..."), and the manifest shows it as
-- waiting until that side answers. It did not say what the request asked
-- for, or what arrived. This migration adds both, as entries like every
-- other statement on the record:
--
--   request           may now list `expected` items: what the request asked
--                     for, one category each ("visit_logs", "case_notes").
--                     A side adds or changes items by superseding its own
--                     request, as before.
--   request_receipt   "On 2026-02-03 we received, for request R: visit logs
--                     (document D), case notes (no copy filed)". Any side
--                     that can see the request may record one; the side
--                     that answered can record what it sent, the side that
--                     asked can record what it got. Another side disputes it
--                     through the phase 0 responses.
--
-- The gap between the two is computed on every read
-- (src/modules/cases/cases.requestGaps.ts) and stored nowhere. It always
-- carries its limit: a category not seen in what came back does not show
-- that the record never existed or was withheld.
--
-- Requirement fields (authority, control, implementation owner, funding,
-- completion proof) ride in the requirement terms body that phase 2 already
-- defines, so they need no change here.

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
                    'assistance_outcome', 'communication', 'report_signoff',
                    'record_event', 'request_receipt'));

-- ---------------------------------------------------------------------------
-- Shape and visibility guard (insert only: entries are never edited)
-- ---------------------------------------------------------------------------

-- Expected items on a request, and the whole of a receipt, are checked here
-- so the generic entry route cannot write a malformed or leaking one. The
-- service validates them in full before any query.
create or replace function public.nora_case_entries_request_gap_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_item jsonb;
  v_request public.nora_case_entries%rowtype;
  v_prior public.nora_case_entries%rowtype;
  v_doc public.nora_case_documents%rowtype;
  v_doc_id text;
begin
  if new.kind = 'request' and new.body ? 'expected' then
    if jsonb_typeof(new.body->'expected') <> 'array'
       or jsonb_array_length(new.body->'expected') > 100 then
      raise exception 'expected items are a list of at most 100'
        using errcode = '23514';
    end if;
    for v_item in select value from jsonb_array_elements(new.body->'expected') loop
      if jsonb_typeof(v_item) <> 'object'
         or coalesce(v_item->>'category', '') !~ '^[a-z0-9_]{1,80}$'
         or char_length(btrim(coalesce(v_item->>'label', ''))) not between 1 and 300 then
        raise exception 'an expected item has a category and a label'
          using errcode = '23514';
      end if;
    end loop;
    if (select count(distinct value->>'category')
        from jsonb_array_elements(new.body->'expected'))
       <> jsonb_array_length(new.body->'expected') then
      raise exception 'each expected category is listed once' using errcode = '23514';
    end if;
  end if;

  if new.kind = 'request_receipt' then
    if coalesce(new.body->>'request_entry_id', '') !~ '^[0-9a-f-]{36}$'
       or coalesce(new.body->>'received_on', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or coalesce(new.body->>'completeness', '') not in ('said_complete', 'said_partial', 'not_said')
       or jsonb_typeof(coalesce(new.body->'items', 'null'::jsonb)) <> 'array'
       or jsonb_array_length(new.body->'items') > 200
       or (new.body ? 'responder_statement'
           and char_length(coalesce(new.body->>'responder_statement', '')) not between 1 and 2000) then
      raise exception 'a receipt names its request, the day it came and what came'
        using errcode = '23514';
    end if;

    select * into v_request
    from public.nora_case_entries where id = (new.body->>'request_entry_id')::uuid;
    if not found or v_request.case_id <> new.case_id or v_request.kind <> 'request' then
      raise exception 'a receipt answers a request on the same case'
        using errcode = '23514';
    end if;
    -- A private request belongs to its side: only that side may record what
    -- came back for it, and only privately, or the receipt would show it.
    if v_request.visibility <> 'shared'
       and (v_request.side_id <> new.side_id or new.visibility = 'shared') then
      raise exception 'a private request takes only its own side''s private receipts'
        using errcode = '23514';
    end if;

    for v_item in select value from jsonb_array_elements(new.body->'items') loop
      if jsonb_typeof(v_item) <> 'object'
         or coalesce(v_item->>'category', '') !~ '^[a-z0-9_]{1,80}$'
         or (v_item ? 'description'
             and char_length(coalesce(v_item->>'description', '')) not between 1 and 2000) then
        raise exception 'a received item has a category' using errcode = '23514';
      end if;
      v_doc_id := v_item->>'case_document_id';
      if v_doc_id is not null then
        if v_doc_id !~ '^[0-9a-f-]{36}$' then
          raise exception 'a received item names a case document' using errcode = '23514';
        end if;
        select * into v_doc from public.nora_case_documents where id = v_doc_id::uuid;
        if not found or v_doc.case_id <> new.case_id
           or (v_doc.visibility <> 'shared' and v_doc.side_id <> new.side_id) then
          raise exception 'no such document on this case' using errcode = '42501';
        end if;
        if new.visibility = 'shared' and v_doc.visibility <> 'shared' then
          raise exception 'a shared receipt cannot cite a private document'
            using errcode = '23514';
        end if;
      end if;
    end loop;
  end if;

  if new.supersedes_id is not null then
    select * into v_prior from public.nora_case_entries where id = new.supersedes_id;
    if found and (v_prior.kind = 'request_receipt' or new.kind = 'request_receipt') then
      if v_prior.kind is distinct from new.kind then
        raise exception 'an entry is superseded by an entry of the same kind'
          using errcode = '23514';
      end if;
      if v_prior.body->>'request_entry_id' is distinct from new.body->>'request_entry_id' then
        raise exception 'a receipt is corrected by a receipt for the same request'
          using errcode = '23514';
      end if;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists nora_case_entries_request_gap_guard on public.nora_case_entries;
create trigger nora_case_entries_request_gap_guard
  before insert on public.nora_case_entries
  for each row execute procedure public.nora_case_entries_request_gap_guard();

-- ---------------------------------------------------------------------------
-- Writing
-- ---------------------------------------------------------------------------

-- Phase 3's statement writer, now also for receipts. Unchanged otherwise:
-- a shared statement may cite only shared documents of the case. A receipt's
-- item documents are checked by the guard above.
create or replace function public.nora_add_case_statement(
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
  if p_kind not in ('case_fact', 'flag_resolution', 'request', 'request_receipt') then
    raise exception 'not a statement kind' using errcode = '22023';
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

revoke all on function public.nora_case_entries_request_gap_guard() from public, anon, authenticated;
revoke all on function public.nora_add_case_statement(uuid, uuid, text, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.nora_add_case_statement(uuid, uuid, text, text, jsonb, uuid) to service_role;
