-- pg_net grants PUBLIC schema usage by default. Its request queue contains the bearer.
revoke usage on schema net from public;

select pgmq.create('aicafe_membership_revocations');

create function aicafe_workforce.enqueue_membership_revocation()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.business_id = old.business_id and new.user_id = old.user_id
      and new.role = 'owner' and new.can_see_profit is true then
      return null;
    end if;
  end if;
  if not exists (
    select 1 from aicafe_workforce.employees
    where business_id = old.business_id and authorized_by = old.user_id
  ) then
    return null;
  end if;
  -- A committed grant change and its durable revocation message are atomic.
  perform pgmq.send('aicafe_membership_revocations', jsonb_build_object(
    'type', tg_op, 'schema', tg_table_schema, 'table', tg_table_name,
    'old_record', jsonb_build_object(
      'business_id', old.business_id, 'user_id', old.user_id,
      'role', old.role, 'can_see_profit', old.can_see_profit
    )
  ));
  return null;
end;
$$;
revoke all on function aicafe_workforce.enqueue_membership_revocation() from public;

create trigger aicafe_owner_grant_revoked
after update or delete on public.memberships
for each row
when (old.role = 'owner' and old.can_see_profit is true)
execute function aicafe_workforce.enqueue_membership_revocation();

create function aicafe_workforce.deliver_membership_revocations()
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  delivery jsonb;
  business uuid;
begin
  select decrypted_secret::jsonb into delivery
  from vault.decrypted_secrets where name = 'aicafe_membership_webhook';
  if nullif(delivery->>'secret', '') is null or nullif(delivery->>'business_id', '') is null
    or (delivery->>'url') is null or (delivery->>'url') not like 'https://%' then
    return;
  end if;
  business := (delivery->>'business_id')::uuid;

  -- Supabase Queues makes unacknowledged messages visible again after the lease.
  perform net.http_post(
    url := delivery->>'url',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || (delivery->>'secret')),
    body := message || jsonb_build_object('queue_id', msg_id::text),
    timeout_milliseconds := 30000
  )
  from pgmq.read('aicafe_membership_revocations', 120, 10,
    jsonb_build_object('old_record', jsonb_build_object('business_id', business)));
end;
$$;
revoke all on function aicafe_workforce.deliver_membership_revocations() from public;

create function aicafe_workforce.acknowledge_membership_revocation(receipt bigint, business uuid, account uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform pgmq.delete('aicafe_membership_revocations', receipt)
  where exists (
    select 1 from pgmq.q_aicafe_membership_revocations
    where msg_id = receipt and message->'old_record' @> jsonb_build_object('business_id', business, 'user_id', account)
  );
end;
$$;
revoke all on function aicafe_workforce.acknowledge_membership_revocation(bigint, uuid, uuid) from public;
grant execute on function aicafe_workforce.acknowledge_membership_revocation(bigint, uuid, uuid) to aicafe_workforce_app;
