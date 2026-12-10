-- Migration date: 2026-12-10

-- NORA phase 1: whether each case document shows the case's own number.
-- After a document is filed, a job (src/modules/cases/cases.checks.ts) reads
-- its text and records whether the case number appears as printed
-- ('matched'), only as a look-alike OCR misreading ('corrected'), or not at
-- all ('not_found'), and which reading decided it: the PDF's text layer or
-- the optional PaddleOCR second pass. The check is derived from the file and
-- can be run again, so a row is replaced, not appended. Service-role only;
-- a reader sees a check only beside a document nora_case_documents_for
-- already shows them.

create table if not exists public.nora_case_document_checks (
  case_document_id uuid primary key
    references public.nora_case_documents(id) on delete cascade,
  case_number_status text not null
    constraint nora_case_document_checks_status
      check (case_number_status in ('matched', 'corrected', 'not_found')),
  case_number_found text
    constraint nora_case_document_checks_found_length
      check (case_number_found is null or char_length(case_number_found) between 1 and 80),
  engine text not null
    constraint nora_case_document_checks_engine
      check (engine in ('text_layer', 'paddleocr')),
  checked_at timestamptz not null default now()
);

alter table public.nora_case_document_checks enable row level security;
revoke all on public.nora_case_document_checks from public, anon, authenticated;
grant select, insert, update, delete on public.nora_case_document_checks to service_role;

create or replace function public.nora_case_document_checks_for(
  p_case_id uuid,
  p_user_id uuid
)
returns table (
  case_document_id uuid,
  case_number_status text,
  case_number_found text,
  engine text,
  checked_at timestamptz
)
language sql
stable
set search_path = public
as $$
  select c.case_document_id, c.case_number_status, c.case_number_found,
         c.engine, c.checked_at
  from public.nora_case_documents_for(p_case_id, p_user_id) d
  join public.nora_case_document_checks c on c.case_document_id = d.id;
$$;

revoke all on function public.nora_case_document_checks_for(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.nora_case_document_checks_for(uuid, uuid) to service_role;
