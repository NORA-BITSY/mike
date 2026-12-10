-- Migration date: 2026-12-10

-- A native Dropbox connection per user, used to import files into a case
-- (src/lib/integrations/dropbox.ts). Read-only on the Dropbox side. Tokens
-- are encrypted by the backend before they reach these columns; like every
-- other backend-owned table, both are service-role only.

create table if not exists public.user_dropbox_connections (
  user_id uuid primary key references auth.users(id) on delete cascade,
  account_id text not null
    constraint user_dropbox_connections_account_id_length
      check (char_length(account_id) between 1 and 128),
  encrypted_refresh_token text not null,
  refresh_token_iv text not null,
  refresh_token_tag text not null,
  encrypted_access_token text,
  access_token_iv text,
  access_token_tag text,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.dropbox_oauth_states (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  state_hash text not null unique,
  encrypted_state_config text not null,
  state_config_iv text not null,
  state_config_tag text not null,
  expires_at timestamptz not null
);

create index if not exists idx_dropbox_oauth_states_user
  on public.dropbox_oauth_states(user_id);

alter table public.user_dropbox_connections enable row level security;
alter table public.dropbox_oauth_states enable row level security;
revoke all on public.user_dropbox_connections from public, anon, authenticated;
revoke all on public.dropbox_oauth_states from public, anon, authenticated;
grant select, insert, update, delete on public.user_dropbox_connections to service_role;
grant select, insert, update, delete on public.dropbox_oauth_states to service_role;
