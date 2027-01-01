-- The owner's saved website logins (docs/cafe-computer-plan.md, section 4a), one for each website. The café computer is
-- one for each owner, and so are these. Name and password arrive already encrypted by the server, as the Google send
-- grant does, so the database never holds them readable. Employees have no tool that reads this table.
create table aicafe_workforce.site_logins (
  id uuid primary key,
  business_id uuid not null references public.businesses(id),
  owner_id uuid not null,
  -- The website it is typed on, such as https://login.example.com, and the page a sign-in there starts from. Both are the
  -- ones the owner saw. An employee can ask for the website again, but cannot choose another page for it.
  site text not null check (site ~ '^https://[^/?#@[:space:]]+$'),
  page text not null check (page ~ '^https://'),
  login_enc text not null check (length(login_enc) > 0),
  -- The request the app last used it for by itself, when, and how that went. No outcome while it is under way.
  tried_call text,
  tried_at timestamptz,
  outcome text check (outcome in ('signed_in','refused','more','elsewhere','blocked','no_form','unreachable')),
  unique (business_id, owner_id, site)
);
alter table aicafe_workforce.site_logins enable row level security;
revoke all on aicafe_workforce.site_logins from public, anon, authenticated, aicafe_business_reader;
grant select, insert, update, delete on aicafe_workforce.site_logins to aicafe_workforce_app;
create policy site_logins_application on aicafe_workforce.site_logins
  to aicafe_workforce_app
  using (business_id = nullif(current_setting('aicafe.send_business', true),'')::uuid)
  with check (business_id = nullif(current_setting('aicafe.send_business', true),'')::uuid);
