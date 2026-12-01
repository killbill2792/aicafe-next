-- AI Cafe owns the shared project. Preserve the authenticated PostgreSQL
-- login as the immutable scope for arbitrary model-written SQL. No owner
-- action, per-cafe environment variable, or privileged model connection.
-- Requires existing Supabase Vault and the migration role's ADMIN OPTION
-- on aicafe_business_reader. No permissions on Vault are granted to the app.
create function aicafe_workforce.reader_credential(employee uuid, digest text)
returns table (reader_login text, reader_password text, business_id uuid, owner_id uuid)
language plpgsql security definer set search_path = ''
as $reader$
declare
  scoped_business uuid;
  scoped_owner uuid;
  role_name text;
  secret_name text;
  secret_value text;
begin
  select e.business_id, e.authorized_by into scoped_business, scoped_owner
  from aicafe_workforce.employees e
  join public.memberships m on m.business_id=e.business_id and m.user_id=e.authorized_by
  where e.id=employee and e.grant_digest=digest and e.state='active'
    and e.agent_id is not null and m.role='owner' and m.can_see_profit
  for share of e,m;
  if not found then
    raise exception 'Employee reader grant unavailable' using errcode='42501';
  end if;

  role_name := 'aicafe_r_' || substr(encode(sha256(convert_to(scoped_business::text || '/' || scoped_owner::text, 'UTF8')), 'hex'),1,48);
  secret_name := 'aicafe.reader.' || role_name;

  -- Serialize first creation for a scope across all app instances. The lock
  -- ends with this short transaction, never spans a reader or provider call.
  perform pg_advisory_xact_lock(hashtextextended(secret_name,0));
  if exists (select 1 from pg_roles r where r.rolname=role_name) then
    if not exists (select 1 from aicafe_workforce.reader_businesses b
      where b.login=role_name::name and b.business_id=scoped_business and b.owner_id=scoped_owner) then
      raise exception 'Reader identity binding mismatch' using errcode='42501';
    end if;
    select v.decrypted_secret into strict secret_value from vault.decrypted_secrets v where v.name=secret_name;
  else
    if exists (select 1 from aicafe_workforce.reader_businesses b where b.login=role_name::name)
      or exists (select 1 from vault.decrypted_secrets v where v.name=secret_name) then
      raise exception 'Reader identity requires internal reconciliation' using errcode='42501';
    end if;
    secret_value := replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','');
    -- No privileged runtime connection is created. Native role and existing
    -- reader_context enforce scope even if the model changes session GUCs.
    execute format('create role %I login inherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls password %L',role_name,secret_value);
    execute format('grant aicafe_business_reader to %I',role_name);
    insert into aicafe_workforce.reader_businesses(login,business_id,owner_id)
    values(role_name::name,scoped_business,scoped_owner);
    perform vault.create_secret(secret_value,secret_name,'AI Cafe scoped PostgreSQL reader');
  end if;
  return query select role_name,secret_value,scoped_business,scoped_owner;
exception when others then
  -- Do not return SQL context, the role password or Vault values to the caller.
  raise exception 'Scoped reader credential unavailable' using errcode=sqlstate;
end;
$reader$;
revoke all on function aicafe_workforce.reader_credential(uuid,text) from public,anon,authenticated;
grant execute on function aicafe_workforce.reader_credential(uuid,text) to aicafe_workforce_app;
