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
