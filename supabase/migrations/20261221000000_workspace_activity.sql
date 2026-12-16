-- One opaque revision per workspace owner. OpenAI still owns all session state.
create table aicafe_workforce.workspace_activity (
  business_id uuid not null,
  owner_id uuid not null,
  revision uuid not null default gen_random_uuid(),
  previous_revision uuid,
  changed_session text,
  recent_events text[] not null default '{}',
  primary key (business_id, owner_id)
);
alter table aicafe_workforce.workspace_activity enable row level security;
grant select on aicafe_workforce.workspace_activity to aicafe_workforce_app;
create policy read_activity on aicafe_workforce.workspace_activity for select
  to aicafe_workforce_app using (true);

-- A duplicate only needs suppression while recent. Older redelivery costs a
-- refresh and can never replay input, acknowledgements or owner actions.
create function aicafe_workforce.signal_activity(business uuid, account uuid, delivery text default null, changed text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into aicafe_workforce.workspace_activity as a (business_id, owner_id, recent_events)
    values (business, account, array_remove(array[delivery], null))
    on conflict (business_id, owner_id) do update
      set revision = gen_random_uuid(), previous_revision = a.revision, changed_session = changed,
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
revoke all on function aicafe_workforce.signal_activity(uuid,uuid,text,text) from public;
grant execute on function aicafe_workforce.signal_activity(uuid,uuid,text,text) to aicafe_workforce_app;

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

-- Verified lifecycle deliveries survive a cold start. Retain the deduplication
-- key beyond the provider's 72h redelivery window, never the raw webhook.
select pgmq.create('aicafe_session_events');
create table aicafe_workforce.session_deliveries (
  delivery text primary key,
  finished_at timestamptz
);
alter table aicafe_workforce.session_deliveries enable row level security;
create index session_deliveries_expiry on aicafe_workforce.session_deliveries(finished_at);
create function aicafe_workforce.enqueue_session_event(delivery_id text, event_kind text, session_id text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  insert into aicafe_workforce.session_deliveries(delivery) values (delivery_id) on conflict do nothing;
  if not found then return false; end if;
  perform pgmq.send('aicafe_session_events', jsonb_build_object(
    'delivery', delivery_id, 'kind', event_kind, 'session', session_id));
  return true;
end $$;
create function aicafe_workforce.claim_session_events(filter jsonb)
returns table(receipt text, payload jsonb, attempt integer) language sql security definer set search_path = ''
as $$ select msg_id::text, message, read_ct from pgmq.read('aicafe_session_events', 360, 5, filter); $$;
create function aicafe_workforce.finish_session_event(receipt bigint, delivery_id text, retry_seconds integer)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if retry_seconds > 0 then
    perform pgmq.set_vt('aicafe_session_events', receipt, retry_seconds);
  elsif pgmq.delete('aicafe_session_events', receipt) then
    update aicafe_workforce.session_deliveries set finished_at = now() where delivery = delivery_id;
    delete from aicafe_workforce.session_deliveries where finished_at < now() - interval '4 days';
  end if;
end $$;

-- A digest binds a random input key to its first admitted destination and
-- payload. Retain a tombstone so an old key cannot become a new submission.
create table aicafe_workforce.input_receipts (
  key_hash text primary key, binding text not null, first_attempt timestamptz not null default now()
);
alter table aicafe_workforce.input_receipts enable row level security;
create function aicafe_workforce.admit_input(input_key text, expected text, retry boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not retry then
    insert into aicafe_workforce.input_receipts(key_hash, binding) values(input_key, expected)
    on conflict do nothing;
  end if;
  return exists(select from aicafe_workforce.input_receipts where key_hash = input_key
    and binding = expected and first_attempt > clock_timestamp() - interval '24 hours');
end $$;
revoke all on function aicafe_workforce.enqueue_session_event(text,text,text),
  aicafe_workforce.claim_session_events(jsonb), aicafe_workforce.finish_session_event(bigint,text,integer),
  aicafe_workforce.admit_input(text,text,boolean) from public;
grant execute on function aicafe_workforce.enqueue_session_event(text,text,text),
  aicafe_workforce.claim_session_events(jsonb), aicafe_workforce.finish_session_event(bigint,text,integer),
  aicafe_workforce.admit_input(text,text,boolean) to aicafe_workforce_app;
