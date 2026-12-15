-- Questions an employee asks the owner or a staff member are followed up by the app, not by a model run
-- (docs/owner-requests.md, "Following up without AI").

-- One row per owner question (an open `prompt_user` call), recorded when the asking session goes idle.
-- Only a digest of the question's words is kept, never the words. A repeat of a question the same employee
-- still has open is recorded as closed ('repeat') and never shown. An open question older than 12 hours is
-- closed when read ('expired'); the owner's answer closes it ('answered').
create table aicafe_workforce.owner_questions (
  business_id uuid not null references public.businesses(id),
  employee_id uuid not null,
  session_id text not null check (length(session_id) between 1 and 200),
  call_id text not null check (length(call_id) between 1 and 200),
  question_digest text not null check (question_digest ~ '^[a-f0-9]{64}$'),
  asked_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_reason text check (closed_reason in ('answered', 'repeat', 'expired')),
  check ((closed_at is null) = (closed_reason is null)),
  primary key (business_id, session_id, call_id)
);
create index owner_questions_open on aicafe_workforce.owner_questions (business_id, employee_id, question_digest)
  where closed_at is null;
alter table aicafe_workforce.owner_questions enable row level security;
revoke all on aicafe_workforce.owner_questions from public, anon, authenticated, aicafe_business_reader;
grant select, insert, update on aicafe_workforce.owner_questions to aicafe_workforce_app;
create policy owner_questions_application on aicafe_workforce.owner_questions
  to aicafe_workforce_app
  using (business_id = nullif(current_setting('aicafe.question_business', true),'')::uuid)
  with check (business_id = nullif(current_setting('aicafe.question_business', true),'')::uuid);

-- A reminder repeats a general manager's staff text that has had no reply. It names the text it repeats.
alter table aicafe_workforce.staff_messages add column reminder_of uuid;

-- Every 3 hours without a staff reply, up to 3 reminders (at 3, 6 and 9 hours); after 12 hours, none.
-- Plain text into the staff member's chat: no model runs, and a staff reply still reaches the session that asked.
-- The id is derived from the original and the reminder number, so concurrent cron deliveries insert it once.
create function aicafe_workforce.remind_unanswered_staff()
returns integer language plpgsql security definer set search_path = ''
as $remind$
declare added integer;
begin
  with latest as (
    select distinct on (business_id, staff_user_id) business_id, staff_user_id, id, author, body, employee_session_id, created_at
      from aicafe_workforce.staff_messages where reminder_of is null
      order by business_id, staff_user_id, created_at desc
  ), due as (
    select l.*, least(3, floor(extract(epoch from now() - l.created_at) / 10800))::int as owed,
      (select count(*) from aicafe_workforce.staff_messages r
        where r.business_id = l.business_id and r.staff_user_id = l.staff_user_id and r.reminder_of = l.id)::int as sent
      from latest l
     where l.author = 'manager' and l.created_at > now() - interval '12 hours' and l.created_at <= now() - interval '3 hours'
       and not exists (select 1 from aicafe_workforce.staff_messages s where s.business_id = l.business_id
         and s.staff_user_id = l.staff_user_id and s.author = 'staff' and s.created_at > l.created_at)
  )
  insert into aicafe_workforce.staff_messages (business_id, staff_user_id, id, author, body, employee_session_id, reminder_of)
  select business_id, staff_user_id, md5(id::text || ':reminder:' || owed)::uuid, 'manager',
         left('Reminder: ' || body, 4000), employee_session_id, id
    from due where owed > sent
  on conflict do nothing;
  get diagnostics added = row_count;
  return added;
end $remind$;
revoke all on function aicafe_workforce.remind_unanswered_staff() from public;
grant execute on function aicafe_workforce.remind_unanswered_staff() to aicafe_workforce_app;
