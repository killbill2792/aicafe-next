-- The application consumes the native queue directly. No HTTP credential is stored in a database request queue.
create function aicafe_workforce.claim_membership_revocations(business uuid)
returns table (receipt text, business_id uuid, owner_id uuid)
language sql security definer set search_path = ''
as $$
  select msg_id::text, (message->'old_record'->>'business_id')::uuid,
    (message->'old_record'->>'user_id')::uuid
  from pgmq.read('aicafe_membership_revocations', 120, 10,
    jsonb_build_object('old_record', jsonb_build_object('business_id', business)))
$$;
revoke all on function aicafe_workforce.claim_membership_revocations(uuid) from public;
grant execute on function aicafe_workforce.claim_membership_revocations(uuid) to aicafe_workforce_app;
