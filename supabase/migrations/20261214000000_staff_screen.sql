-- Staff screen: a staff member signs in with Supabase Auth (native invite) and talks
-- with the general manager in one ordinary conversation the owner also sees.
alter table public.memberships drop constraint if exists memberships_role_check,
  add constraint memberships_role_check check (role in ('owner','manager','staff'));

-- The business owner a staff member's messages are delegated to (one owner per café).
create function aicafe_workforce.staff_delegate(account uuid)
returns table(business_id uuid, owner_id uuid) language sql security definer set search_path = ''
as $delegate$
  select s.business_id, o.user_id from public.memberships s
  join lateral (select m.user_id from public.memberships m
    where m.business_id = s.business_id and m.role = 'owner' and m.can_see_profit
    order by m.created_at, m.user_id limit 1) o on true
  where s.user_id = account and s.role = 'staff'
$delegate$;
revoke all on function aicafe_workforce.staff_delegate(uuid) from public;
grant execute on function aicafe_workforce.staff_delegate(uuid) to aicafe_workforce_app;

-- Each staff member's single conversation with the general manager.
create table aicafe_workforce.staff_conversations (
  business_id uuid not null references public.businesses(id),
  user_id uuid not null,
  session_id text not null,
  created_at timestamptz not null default now(),
  primary key (business_id, user_id)
);
alter table aicafe_workforce.staff_conversations enable row level security;
revoke all on aicafe_workforce.staff_conversations from public, anon, authenticated, aicafe_business_reader;
grant select, insert on aicafe_workforce.staff_conversations to aicafe_workforce_app;
create policy staff_conversations_application on aicafe_workforce.staff_conversations
  to aicafe_workforce_app
  using (business_id = nullif(current_setting('aicafe.staff_business', true),'')::uuid)
  with check (business_id = nullif(current_setting('aicafe.staff_business', true),'')::uuid);
