-- Retire the PostgreSQL path for employee POS and copied business-system data.
-- The application keeps its existing workforce and memory grants.
revoke execute on function aicafe_workforce.reader_credential(uuid, text) from aicafe_workforce_app;
revoke usage on schema aicafe_records from aicafe_business_reader;
revoke all privileges on all tables in schema aicafe_records from aicafe_business_reader;
revoke all privileges on all routines in schema aicafe_records from aicafe_business_reader;

-- Disable only logins issued by the workforce reader credential function.
do $retire_readers$
declare reader name;
begin
  for reader in
    select bindings.login
    from aicafe_workforce.reader_businesses as bindings
    join pg_catalog.pg_roles as roles on roles.rolname = bindings.login
    where roles.rolcanlogin and bindings.login ~ '^aicafe_r_[0-9a-f]{48}$'
  loop
    execute format('alter role %I nologin', reader);
  end loop;
end
$retire_readers$;
