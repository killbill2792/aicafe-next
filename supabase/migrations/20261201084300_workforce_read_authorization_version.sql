-- Short-lived native row-version evidence; no extra authorization table.
-- The existing owner membership lock still protects effect transactions.
-- A read admitted before any committed membership update must not be delivered
-- after that update, even if authorization was subsequently restored.
create function aicafe_workforce.owner_authorization_version(business uuid, account uuid)
returns text language sql security definer set search_path = ''
as $version$
  select m.xmin::text || ':' || m.ctid::text from public.memberships m
  where m.business_id = business and m.user_id = account
    and m.role = 'owner' and m.can_see_profit
  for share of m
$version$;
revoke all on function aicafe_workforce.owner_authorization_version(uuid,uuid) from public;
grant execute on function aicafe_workforce.owner_authorization_version(uuid,uuid) to aicafe_workforce_app;

-- The existing receipt remains the native session-ID mapping (as in OpenAI's
-- Slack example). Never repeatedly reconcile every historical receipt.
-- This draft migration has not been applied to the shared project.
alter table aicafe_workforce.work_requests
  add column native_confirmed_at timestamptz,
  add column native_indexed_at timestamptz;
create index work_requests_pending_conversations on aicafe_workforce.work_requests
  (business_id, requester_id, native_confirmed_at desc nulls last, request_id)
  where kind='conversation' and native_id is not null and native_indexed_at is null;
