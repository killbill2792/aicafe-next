-- Owner-connected apps: official provider-hosted MCP servers reached through OpenAI Vault credentials.
--
-- OAuth tokens are never stored here. They go straight into the native Vault credential, which OpenAI
-- refreshes. This schema keeps only the mapping from an owner's app to that native resource, and the
-- short-lived state of a sign-in that is still in progress.

create table aicafe_workforce.app_connections (
  business_id uuid not null,
  owner_id uuid not null,
  app_id text not null check (app_id ~ '^[a-z][a-z0-9-]{0,31}$'),
  vault_id text not null,
  credential_id text not null,
  scope text,
  connected_at timestamptz not null default now(),
  primary key (business_id, owner_id, app_id)
);

-- One row per sign-in in flight. `state` is the unguessable, single-use value the provider echoes back to the
-- callback, which has no bearer token. It binds the callback to the business and owner who started it.
create table aicafe_workforce.app_connect_attempts (
  state text primary key check (length(state) >= 32),
  business_id uuid not null,
  owner_id uuid not null,
  app_id text not null check (app_id ~ '^[a-z][a-z0-9-]{0,31}$'),
  redirect_url text not null,
  code_verifier text not null,
  client_information jsonb,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index app_connect_attempts_expiry on aicafe_workforce.app_connect_attempts (expires_at);

alter table aicafe_workforce.app_connections enable row level security;
alter table aicafe_workforce.app_connect_attempts enable row level security;

grant select, insert, update, delete on aicafe_workforce.app_connections to aicafe_workforce_app;
grant select, insert, update, delete on aicafe_workforce.app_connect_attempts to aicafe_workforce_app;

create policy workforce_application on aicafe_workforce.app_connections
  to aicafe_workforce_app using (true) with check (true);
create policy workforce_application on aicafe_workforce.app_connect_attempts
  to aicafe_workforce_app using (true) with check (true);
