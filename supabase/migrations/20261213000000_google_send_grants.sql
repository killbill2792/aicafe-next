-- The owner's Google refresh token, encrypted, used only when the owner presses Send on an employee's
-- email card. OpenAI Vault keeps its own copy for the employees' Google tools and never reveals it,
-- so sending (which Google's Gmail tools do not offer) needs this one server-held grant.
create table aicafe_workforce.google_send_grants (
  business_id uuid not null references public.businesses(id),
  user_id uuid not null,
  google_sub text not null check (length(google_sub) > 0),
  email text not null check (length(email) > 0),
  refresh_token_enc text not null check (length(refresh_token_enc) > 0),
  recorded_at timestamptz not null default now(),
  primary key (business_id,user_id)
);
alter table aicafe_workforce.google_send_grants enable row level security;
revoke all on aicafe_workforce.google_send_grants from public, anon, authenticated, aicafe_business_reader;
grant select, insert, update, delete on aicafe_workforce.google_send_grants to aicafe_workforce_app;
create policy google_send_grants_application on aicafe_workforce.google_send_grants
  to aicafe_workforce_app
  using (business_id = nullif(current_setting('aicafe.send_business', true),'')::uuid)
  with check (business_id = nullif(current_setting('aicafe.send_business', true),'')::uuid);
-- One receipt per email request: an owner Send press sends at most once, even when its result is retried.
alter table aicafe_workforce.work_requests
  drop constraint work_requests_kind_check,
  add constraint work_requests_kind_check check (kind in ('conversation','peer','routine','work','agent','vault','credential','memory','history','message','email'));
