-- Migration date: 2026-12-11

-- NORA case assistant conversations. Design: docs/nora-case-assistant.md.
--
-- One conversation per person per case, readable by that person only (the
-- backend checks the caller is the row's user and still on the case). It is
-- deleted when the person leaves or is removed from the case, or clears it.
-- Proposed changes are kept beside the message that proposed them with the
-- person's decision; the change itself is made by the ordinary case route
-- and recorded by it, so nothing here is a case record.
--
-- Service-role only, like the other derived NORA tables.

create table if not exists public.nora_case_assistant_messages (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references public.nora_cases(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null
    constraint nora_case_assistant_messages_role check (role in ('person', 'assistant')),
  body jsonb not null,
  -- The managed model id ("nora-quick"), null for the person and for command mode.
  model text,
  input_tokens integer not null default 0 check (input_tokens >= 0),
  output_tokens integer not null default 0 check (output_tokens >= 0),
  cost_usd numeric(12, 6) not null default 0 check (cost_usd >= 0),
  created_at timestamptz not null default now()
);

create index if not exists nora_case_assistant_messages_thread_idx
  on public.nora_case_assistant_messages (case_id, user_id, created_at);
create index if not exists nora_case_assistant_messages_day_idx
  on public.nora_case_assistant_messages (created_at);

alter table public.nora_case_assistant_messages enable row level security;
revoke all on public.nora_case_assistant_messages from public, anon, authenticated;
grant select, insert, update, delete on public.nora_case_assistant_messages to service_role;

create table if not exists public.nora_case_assistant_proposals (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references public.nora_case_assistant_messages(id) on delete cascade,
  case_id uuid not null references public.nora_cases(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  action_id text not null check (action_id ~ '^[a-z_]{1,64}$'),
  params jsonb not null default '{}'::jsonb,
  status text not null default 'proposed'
    constraint nora_case_assistant_proposals_status
      check (status in ('proposed', 'confirmed', 'declined')),
  decided_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists nora_case_assistant_proposals_thread_idx
  on public.nora_case_assistant_proposals (case_id, user_id);

alter table public.nora_case_assistant_proposals enable row level security;
revoke all on public.nora_case_assistant_proposals from public, anon, authenticated;
grant select, insert, update, delete on public.nora_case_assistant_proposals to service_role;

-- Leaving a case ends the person's conversation on it.
create or replace function public.nora_case_assistant_forget_member()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.removed_at is not null and old.removed_at is null then
    delete from public.nora_case_assistant_messages
      where case_id = new.case_id and user_id = new.user_id;
  end if;
  return new;
end;
$$;

revoke all on function public.nora_case_assistant_forget_member() from public, anon, authenticated;

drop trigger if exists nora_case_assistant_forget_member on public.nora_case_members;
create trigger nora_case_assistant_forget_member
  after update of removed_at on public.nora_case_members
  for each row execute function public.nora_case_assistant_forget_member();
