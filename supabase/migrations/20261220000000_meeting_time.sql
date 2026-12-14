-- A single current balance per café. No audio, utterances or attendance log.
create table aicafe_workforce.meeting_time (
  business_id uuid primary key references public.businesses(id) on delete cascade,
  local_day date not null,
  used interval not null default interval '0',
  caller uuid, call_id uuid, started_at timestamptz, valid_until timestamptz
);
revoke all on aicafe_workforce.meeting_time from public, aicafe_workforce_app;

-- Called inside the existing owner authorization transaction. Serialize even
-- the first join. A lost browser can consume only its last granted interval.
create function aicafe_workforce.meeting_clock(business uuid, principal uuid, action text, token uuid)
returns table(remaining_ms integer, lease_ms integer, busy boolean)
language plpgsql security definer set search_path = '' as $clock$
declare
  balance aicafe_workforce.meeting_time;
  zone_name text;
  moment timestamptz;
  today date;
  midnight timestamptz;
  expires timestamptz;
begin
  select coalesce(nullif(timezone,''),'UTC') into strict zone_name
    from aicafe_workforce.cafe_profile(business);
  insert into aicafe_workforce.meeting_time(business_id,local_day)
    values (business, (clock_timestamp() at time zone zone_name)::date) on conflict do nothing;
  select * into strict balance from aicafe_workforce.meeting_time where business_id = business for update;
  moment := clock_timestamp();
  today := (moment at time zone zone_name)::date;
  midnight := (today + 1)::timestamp at time zone zone_name;
  if balance.local_day <> today then
    balance.used := interval '0';
    balance.call_id := null;
  elsif balance.call_id is not null then
    balance.used := balance.used + greatest(interval '0', least(moment,balance.valid_until) - balance.started_at);
    if balance.valid_until <= moment then balance.call_id := null; end if;
  end if;

  expires := least(midnight, moment + interval '30 minutes' - balance.used);
  remaining_ms := greatest(0, floor(extract(epoch from interval '30 minutes' - balance.used)*1000))::integer;
  if action = 'join' and balance.call_id is null and remaining_ms > 0 then
    balance.call_id := token;
    balance.caller := principal;
  end if;
  if balance.call_id is not null and balance.call_id = token and balance.caller = principal then
    if action = 'leave' then
      balance.call_id := null;
    elsif action in ('join','renew') then
      balance.valid_until := least(expires, moment + interval '30 seconds');
    end if;
  end if;
  busy := balance.call_id is not null;
  lease_ms := case when busy and balance.call_id = token and balance.caller = principal
    then floor(extract(epoch from balance.valid_until - moment)*1000)::integer else 0 end;
  if action in ('join','renew','leave') and (not busy or lease_ms > 0) then
    update aicafe_workforce.meeting_time set local_day = today, used = balance.used,
      caller = case when busy then balance.caller end, call_id = balance.call_id,
      started_at = case when busy then moment end, valid_until = case when busy then balance.valid_until end
      where business_id = business;
  end if;
  return next;
end $clock$;
revoke all on function aicafe_workforce.meeting_clock(uuid,uuid,text,uuid) from public;
grant execute on function aicafe_workforce.meeting_clock(uuid,uuid,text,uuid) to aicafe_workforce_app;
