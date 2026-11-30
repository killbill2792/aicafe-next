-- Requires the native Vault and pg_net extensions on the target project.
-- The bearer stays in Vault and is never embedded in the trigger definition.
revoke usage on schema net from public;

create function aicafe_workforce.notify_owner_grant_revocation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  delivery jsonb;
begin
  if tg_op = 'UPDATE' and new.business_id = old.business_id
     and new.user_id = old.user_id and new.role = 'owner' and new.can_see_profit is true then
    return null;
  end if;

  select decrypted_secret::jsonb into delivery
  from vault.decrypted_secrets where name = 'aicafe_membership_webhook';
  if delivery is null or delivery->>'business_id' is distinct from old.business_id::text then
    return null;
  end if;

  perform net.http_post(
    url := delivery->>'url',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || (delivery->>'secret')),
    body := jsonb_build_object(
      'type', tg_op,
      'schema', tg_table_schema,
      'table', tg_table_name,
      'old_record', jsonb_build_object(
        'business_id', old.business_id, 'user_id', old.user_id,
        'role', old.role, 'can_see_profit', old.can_see_profit
      )
    ),
    timeout_milliseconds := 30000
  );
  return null;
exception when others then
  -- Membership changes must still take effect when webhook enqueue fails.
  -- Never include the delivery header or provider response in database logs.
  raise warning 'AI Cafe membership webhook enqueue failed (SQLSTATE %)', sqlstate;
  return null;
end;
$$;

revoke all on function aicafe_workforce.notify_owner_grant_revocation() from public;

create trigger aicafe_owner_grant_revoked
after update or delete on public.memberships
for each row
when (old.role = 'owner' and old.can_see_profit is true)
execute function aicafe_workforce.notify_owner_grant_revocation();
