-- Migration date: 2026-12-10

-- NORA shared case workspace, phase 6: reports, exports and scores. Design:
-- docs/phase6-reports-scoring.md.
--
-- Reports, exports and scores are computed on every read from the shared
-- record (src/modules/cases/cases.report.ts, cases.scoring.ts); nothing about
-- them is stored. The one new statement is a side signing a report:
--
--   report_signoff   a side's sign-off on the case report as of a date,
--                    naming the report's SHA-256 digest. Always shared (a
--                    sign-off nobody else can see signs nothing), never
--                    superseded (a side that changes its mind withdraws it
--                    and signs again), written like any other entry.
--
-- The server checks the digest against the report it computes before
-- writing; the database checks the shape.

alter table public.nora_case_entries
  drop constraint if exists nora_case_entries_kind_check;
alter table public.nora_case_entries
  add constraint nora_case_entries_kind_check
    check (kind in ('note', 'statement', 'event', 'requirement', 'barrier',
                    'assistance', 'finding', 'order_version', 'stage_claim',
                    'case_fact', 'document_type', 'flag_resolution', 'request',
                    'visit', 'visitation_change', 'permanency_goal',
                    'assistance_outcome', 'communication', 'report_signoff'));

-- Checked on insert only: entries are never edited.
create or replace function public.nora_case_entries_signoff_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.kind = 'report_signoff' then
    if new.visibility <> 'shared' then
      raise exception 'a sign-off is shared' using errcode = '23514';
    end if;
    if coalesce(new.body->>'report_digest', '') !~ '^[0-9a-f]{64}$'
       or coalesce(new.body->>'as_of', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       or (new.body ? 'statement'
           and char_length(coalesce(new.body->>'statement', '')) not between 1 and 2000) then
      raise exception 'a sign-off names the report date and digest'
        using errcode = '23514';
    end if;
    if new.supersedes_id is not null then
      raise exception 'a sign-off is withdrawn, not superseded' using errcode = '23514';
    end if;
  elsif new.supersedes_id is not null and exists (
    select 1 from public.nora_case_entries
    where id = new.supersedes_id and kind = 'report_signoff'
  ) then
    raise exception 'a sign-off is withdrawn, not superseded' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists nora_case_entries_signoff_guard on public.nora_case_entries;
create trigger nora_case_entries_signoff_guard
  before insert on public.nora_case_entries
  for each row execute procedure public.nora_case_entries_signoff_guard();

revoke all on function public.nora_case_entries_signoff_guard() from public, anon, authenticated;
