-- Persist only Assistant UI's latest widget snapshot, not a second transcript.
create table aicafe_workforce.widget_interactions (
  business_id uuid not null,
  owner_id uuid not null,
  employee_id uuid not null,
  session_id text not null,
  tool_call_id text not null check(length(tool_call_id) between 1 and 256),
  interaction jsonb not null check(jsonb_typeof(interaction)='object' and octet_length(interaction::text)<=65536),
  updated_at timestamptz not null default now(),
  primary key(business_id,owner_id,employee_id,session_id,tool_call_id),
  foreign key(business_id,employee_id) references aicafe_workforce.employees(business_id,id)
);
alter table aicafe_workforce.widget_interactions enable row level security;
revoke all on aicafe_workforce.widget_interactions from public,anon,authenticated;
grant select,insert,update,delete on aicafe_workforce.widget_interactions to aicafe_workforce_app;
create policy workforce_application on aicafe_workforce.widget_interactions to aicafe_workforce_app using(true) with check(true);
