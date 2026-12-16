-- Existing messages stay in the same tenant-scoped chat. Keep only the previously
-- visible manager wait on migration. Never infer which historical message was answered.
alter table aicafe_workforce.staff_messages
  add column reply_to uuid,
  add column request boolean not null default false,
  add constraint staff_reply_scope foreign key (business_id, staff_user_id, reply_to)
    references aicafe_workforce.staff_messages (business_id, staff_user_id, id),
  add constraint staff_reply_author check ((reply_to is null or author='staff') and (not request or author='manager'));
create unique index staff_one_reply on aicafe_workforce.staff_messages (business_id, staff_user_id, reply_to)
  where reply_to is not null;
with latest as (
  select distinct on (business_id, staff_user_id) business_id, staff_user_id, id
  from aicafe_workforce.staff_messages order by business_id, staff_user_id, created_at desc, id desc
)
update aicafe_workforce.staff_messages m set request=true from latest l
where m.business_id=l.business_id and m.staff_user_id=l.staff_user_id and m.id=l.id and m.author='manager';

alter table aicafe_workforce.work_requests add column message_reply_to uuid, add column message_body_digest text;

-- Only administrators control app metadata. User-editable profile fields cannot enable contact.
create or replace function aicafe_workforce.staff_members(business uuid)
returns table(user_id uuid, name text) language plpgsql stable security definer set search_path = ''
as $members$ begin
  return query select m.user_id, coalesce(nullif(u.raw_user_meta_data->>'full_name', ''), u.email::text, 'Staff member')
    from public.memberships m join auth.users u on u.id = m.user_id
    where m.business_id = business and m.role = 'staff'
      and to_jsonb(u)#>>'{raw_app_meta_data,aicafe_test}' is distinct from 'true' order by 2;
end $members$;
