-- Owner-chosen presentation of each employee. It is display data only and grants no authority.
alter table aicafe_workforce.employees
  add column appearance jsonb not null default '{}'::jsonb
  check (jsonb_typeof(appearance) = 'object' and pg_column_size(appearance) <= 512);
