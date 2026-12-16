-- One opaque revision per workspace owner. OpenAI still owns all session state.
create table aicafe_workforce.workspace_activity (
  business_id uuid not null,
  owner_id uuid not null,
  revision uuid not null default gen_random_uuid(),
  recent_events text[] not null default '{}',
  primary key (business_id, owner_id)
);
alter table aicafe_workforce.workspace_activity enable row level security;
grant select on aicafe_workforce.workspace_activity to aicafe_workforce_app;
create policy read_activity on aicafe_workforce.workspace_activity for select
  to aicafe_workforce_app using (true);

-- A duplicate only needs suppression while recent. Older redelivery costs a
-- refresh and can never replay input, acknowledgements or owner actions.
create function aicafe_workforce.signal_activity(business uuid, account uuid, delivery text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into aicafe_workforce.workspace_activity as a (business_id, owner_id, recent_events)
    values (business, account, array_remove(array[delivery], null))
    on conflict (business_id, owner_id) do update
      set revision = gen_random_uuid(),
          recent_events = case when delivery is null then a.recent_events
            else array_prepend(delivery, a.recent_events[1:63]) end
      where delivery is null or not (delivery = any(a.recent_events));
  if found and to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    begin
      perform realtime.send('{}'::jsonb, 'changed', 'workspace:' || account::text, true);
    exception when others then
      -- The authorized revision read recovers a missed wake-up.
      raise warning 'workspace notification unavailable (%)', sqlstate;
    end;
  end if;
end $$;
revoke all on function aicafe_workforce.signal_activity(uuid,uuid,text) from public;
grant execute on function aicafe_workforce.signal_activity(uuid,uuid,text) to aicafe_workforce_app;

create function aicafe_workforce.workspace_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'employees' then
    perform aicafe_workforce.signal_activity(new.business_id, new.authorized_by);
  elsif tg_table_name = 'work_requests' then
    perform aicafe_workforce.signal_activity(new.business_id, new.requester_id);
  else
    perform aicafe_workforce.signal_activity(new.business_id, new.owner_id);
  end if;
  return null;
end $$;
revoke all on function aicafe_workforce.workspace_changed() from public;
create trigger workforce_employee_activity after insert or update on aicafe_workforce.employees
  for each row execute function aicafe_workforce.workspace_changed();
create trigger workforce_session_activity after insert or update of native_id on aicafe_workforce.work_requests
  for each row when (new.kind = 'conversation' and new.native_id is not null)
  execute function aicafe_workforce.workspace_changed();
-- Discovery and date repair are part of reading a catalog. Only actual
-- answers and reminder claims should wake another reader. New questions
-- arrive via the signed native lifecycle hook.
create trigger workforce_question_activity after update of interaction on aicafe_workforce.widget_interactions
  for each row when (new.tool_call_id like 'question:%' and (
    new.interaction#>'{payload,settledAt}' is distinct from old.interaction#>'{payload,settledAt}' or
    new.interaction#>'{payload,reminders}' is distinct from old.interaction#>'{payload,reminders}'))
  execute function aicafe_workforce.workspace_changed();
create trigger workforce_answer_activity after insert on aicafe_workforce.widget_interactions
  for each row when (new.tool_call_id like 'question:%' and new.interaction#>>'{payload,settledAt}' is not null)
  execute function aicafe_workforce.workspace_changed();

-- Plain PostgreSQL fixtures have no Realtime extension. The topic conveys
-- only a wake-up. Account membership is checked on each subsequent HTTP read.
do $$
begin
  if to_regclass('realtime.messages') is not null then
    create policy workspace_activity_receive on realtime.messages for select to authenticated
      using (extension = 'broadcast' and realtime.topic() = 'workspace:' || auth.uid()::text);
  end if;
end $$;
