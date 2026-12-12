-- Staff chat is plain text between a staff member and the general manager. Messages reach
-- the general manager through the colleague message queue; staff never see her work, other
-- employees or the owner's decisions. Replaces the staff-as-owner-conversation link.
drop table aicafe_workforce.staff_conversations;

create table aicafe_workforce.staff_messages (
  business_id uuid not null references public.businesses(id),
  staff_user_id uuid not null,
  id uuid not null,
  author text not null check (author in ('staff', 'manager')),
  body text not null check (length(body) between 1 and 4000),
  -- The general manager session that wrote a message; a staff reply goes back to it.
  employee_session_id text,
  created_at timestamptz not null default now(),
  primary key (business_id, staff_user_id, id)
);
create index staff_messages_order on aicafe_workforce.staff_messages (business_id, staff_user_id, created_at);
alter table aicafe_workforce.staff_messages enable row level security;
revoke all on aicafe_workforce.staff_messages from public, anon, authenticated, aicafe_business_reader;
grant select, insert on aicafe_workforce.staff_messages to aicafe_workforce_app;
create policy staff_messages_application on aicafe_workforce.staff_messages
  to aicafe_workforce_app
  using (business_id = nullif(current_setting('aicafe.staff_business', true),'')::uuid)
  with check (business_id = nullif(current_setting('aicafe.staff_business', true),'')::uuid);

-- The café's staff and their names, for the general manager's colleague list.
create function aicafe_workforce.staff_members(business uuid)
returns table(user_id uuid, name text) language plpgsql stable security definer set search_path = ''
as $members$ begin
  return query select m.user_id, coalesce(nullif(u.raw_user_meta_data->>'full_name', ''), u.email::text, 'Staff member')
    from public.memberships m join auth.users u on u.id = m.user_id
    where m.business_id = business and m.role = 'staff' order by 2;
end $members$;
revoke all on function aicafe_workforce.staff_members(uuid) from public;
grant execute on function aicafe_workforce.staff_members(uuid) to aicafe_workforce_app;
