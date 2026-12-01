-- AI Cafe owns one shared project. Native queue claims are service-owned,
-- never selected by a café owner or an agent. A non-null filter remains
-- available for explicit internal tests and maintenance.
create or replace function aicafe_workforce.claim_membership_revocations(business uuid)
returns table (receipt text, business_id uuid, owner_id uuid)
language sql security definer set search_path = ''
as $claim$
  select msg_id::text, (message->'old_record'->>'business_id')::uuid,
    (message->'old_record'->>'user_id')::uuid
  from pgmq.read('aicafe_membership_revocations', 120, 10,
    case when business is null then '{}'::jsonb
         else jsonb_build_object('old_record', jsonb_build_object('business_id', business)) end)
$claim$;
revoke all on function aicafe_workforce.claim_membership_revocations(uuid) from public;
grant execute on function aicafe_workforce.claim_membership_revocations(uuid) to aicafe_workforce_app;
