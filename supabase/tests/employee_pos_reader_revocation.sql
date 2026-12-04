\set ON_ERROR_STOP on
begin;

create role aicafe_workforce_app nologin;
create role aicafe_business_reader nologin;
create role aicafe_r_111111111111111111111111111111111111111111111111 login in role aicafe_business_reader;
create role synthetic_history_owner nologin;
create role synthetic_sync_writer nologin;
create schema aicafe_records;
create schema aicafe_workforce;
create table public.synthetic_toast_ingestion (id integer primary key);
grant insert on public.synthetic_toast_ingestion to synthetic_sync_writer;
grant usage on schema aicafe_records to aicafe_business_reader, synthetic_history_owner;
grant usage on schema aicafe_workforce to aicafe_workforce_app;

create table aicafe_records.synthetic_pos_replica (id integer primary key);
create table aicafe_records.synthetic_owner_copy (id integer primary key);
create table aicafe_workforce.synthetic_memory (id integer primary key);
create table aicafe_workforce.reader_businesses (login name primary key);
insert into aicafe_workforce.reader_businesses values ('aicafe_r_111111111111111111111111111111111111111111111111');
create function aicafe_workforce.reader_credential(uuid, text) returns integer language sql as $$ select 1 $$;
create function aicafe_records.synthetic_pos_lookup() returns integer language sql as $$ select 1 $$;
revoke execute on function aicafe_workforce.reader_credential(uuid, text) from public;
revoke execute on function aicafe_records.synthetic_pos_lookup() from public;
grant execute on function aicafe_workforce.reader_credential(uuid, text) to aicafe_workforce_app;
grant execute on function aicafe_records.synthetic_pos_lookup() to aicafe_business_reader;
grant select on aicafe_records.synthetic_pos_replica, aicafe_records.synthetic_owner_copy
  to aicafe_business_reader, synthetic_history_owner;
grant select, insert on aicafe_workforce.synthetic_memory to aicafe_workforce_app;

do $before$
declare employee_reader text := 'aicafe_r_111111111111111111111111111111111111111111111111';
begin
  if not (
    has_schema_privilege(employee_reader, 'aicafe_records', 'usage')
    and has_table_privilege(employee_reader, 'aicafe_records.synthetic_pos_replica', 'select')
    and has_table_privilege(employee_reader, 'aicafe_records.synthetic_owner_copy', 'select')
    and has_function_privilege(employee_reader, 'aicafe_records.synthetic_pos_lookup()', 'execute')
    and has_function_privilege('aicafe_workforce_app', 'aicafe_workforce.reader_credential(uuid,text)', 'execute')
    and (select rolcanlogin from pg_catalog.pg_roles where rolname = employee_reader)
  ) then
    raise exception 'Synthetic reader fixture did not establish the old grants';
  end if;
end
$before$;

\ir ../migrations/20261203085755_revoke_employee_pos_reader.sql

do $after$
declare employee_reader text := 'aicafe_r_111111111111111111111111111111111111111111111111';
begin
  if has_schema_privilege(employee_reader, 'aicafe_records', 'usage')
      or has_table_privilege(employee_reader, 'aicafe_records.synthetic_pos_replica', 'select')
      or has_table_privilege(employee_reader, 'aicafe_records.synthetic_owner_copy', 'select')
      or has_function_privilege(employee_reader, 'aicafe_records.synthetic_pos_lookup()', 'execute')
      or has_function_privilege('aicafe_workforce_app', 'aicafe_workforce.reader_credential(uuid,text)', 'execute')
      or (select rolcanlogin from pg_catalog.pg_roles where rolname = employee_reader) then
    raise exception 'An employee reader capability survived revocation';
  end if;
  if not (
    has_schema_privilege('aicafe_workforce_app', 'aicafe_workforce', 'usage')
    and has_table_privilege('aicafe_workforce_app', 'aicafe_workforce.synthetic_memory', 'select')
    and has_table_privilege('aicafe_workforce_app', 'aicafe_workforce.synthetic_memory', 'insert')
    and has_schema_privilege('synthetic_history_owner', 'aicafe_records', 'usage')
    and has_table_privilege('synthetic_history_owner', 'aicafe_records.synthetic_pos_replica', 'select')
    and has_table_privilege('synthetic_history_owner', 'aicafe_records.synthetic_owner_copy', 'select')
  ) then
    raise exception 'The workforce memory or the separate historical evidence privilege was revoked';
  end if;
end
$after$;

-- Actual database operations, not just catalog privilege checks.
set local role aicafe_r_111111111111111111111111111111111111111111111111;
do $deny$
begin
  perform 1 from aicafe_records.synthetic_pos_replica;
  raise exception 'Employee unexpectedly read a replica';
exception when insufficient_privilege then
  null;
end
$deny$;
reset role;
set local role synthetic_sync_writer;
insert into public.synthetic_toast_ingestion values (1);
reset role;
do $sync$
begin
  if not exists (select 1 from public.synthetic_toast_ingestion where id=1) then
    raise exception 'Independent sync writer could not persist a record';
  end if;
end
$sync$;
rollback;
