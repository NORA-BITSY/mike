-- Migration date: 2026-12-11

-- NORA One alpha: which in-app notices each user has acknowledged.
--
-- The first time a user opens a case workspace they are asked to confirm
-- that NORA is an alpha that may contain errors, is not legal advice and
-- does not replace a lawyer. One row per user and notice records when they
-- did, so the notice is shown once per user (not per browser). A changed
-- notice gets a new key, so everyone sees the new wording once.
--
-- Only the backend (service role) reads or writes this table, and it
-- filters by the caller's user id.

create table if not exists public.nora_notice_acknowledgements (
  user_id uuid not null references auth.users(id) on delete cascade,
  notice_key text not null
    constraint nora_notice_acknowledgements_key_format
      check (notice_key ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  acknowledged_at timestamptz not null default now(),
  primary key (user_id, notice_key)
);

alter table public.nora_notice_acknowledgements enable row level security;
revoke all on public.nora_notice_acknowledgements from public, anon, authenticated;
grant all on public.nora_notice_acknowledgements to service_role;
