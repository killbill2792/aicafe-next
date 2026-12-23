-- What each café may spend in a week, on its employees' OpenAI work, its computer and its meetings together, and what
-- it has spent. A café that reaches its limit is paused until the next week through the access rules it already has (20261227010000_cafe_approval.sql).
alter table public.cafe_access
  add column weekly_cents integer not null default 750 check (weekly_cents between 1 and 1000),
  -- Work from before this moment is not counted against the first week.
  add column metered_from timestamptz not null default now();

-- Amounts are millionths of a dollar, because most single answers cost less than a cent.
create table aicafe_workforce.ai_spend (
  business_id uuid not null references public.businesses(id) on delete cascade,
  week date not null,
  kind text not null check (kind in ('openai', 'computer', 'meeting')),
  micros bigint not null default 0,
  primary key (business_id, week, kind)
);
-- OpenAI sessions and café computers report one running total for their whole life, often over many weeks.
-- This is the total last read, so only what is new counts for the current week. The row stays after its session is
-- deleted, so a reading that was already under way counts nothing twice. A cost that is saved once has a row only
-- while it is being saved.
create table aicafe_workforce.ai_meters (
  meter text primary key,
  business_id uuid not null references public.businesses(id) on delete cascade,
  kind text not null check (kind in ('openai', 'computer', 'meeting')),
  -- Null while what was spent before the café was metered is not known yet.
  micros bigint,
  -- What a session could still spend when its own OpenAI limit was last set.
  headroom_cents integer,
  check_at timestamptz,
  -- The newest reading. Two of one session can overlap, and only the newest one's outcome holds.
  reading bigint not null default 0
);
create sequence aicafe_workforce.ai_readings;
grant usage on sequence aicafe_workforce.ai_readings to aicafe_workforce_app;
create index ai_meters_business on aicafe_workforce.ai_meters (business_id);
create index ai_meters_check_at on aicafe_workforce.ai_meters (check_at) where check_at is not null;
create index ai_meters_low_headroom on aicafe_workforce.ai_meters (business_id) where headroom_cents < 20;
alter table aicafe_workforce.ai_spend enable row level security;
alter table aicafe_workforce.ai_meters enable row level security;
revoke all on aicafe_workforce.ai_spend, aicafe_workforce.ai_meters from public, aicafe_workforce_app;
-- OpenAI reports no total while a session runs. So the minute check reads every existing session once now, the newest
-- first and about twenty a minute, instead of when its next answer has already added to it.
insert into aicafe_workforce.ai_meters (meter, business_id, kind, check_at)
  select s.native_id, s.business_id, 'openai', pg_catalog.now() + pg_catalog.row_number() over (order by s.native_confirmed_at desc nulls last) * interval '3 seconds'
  from aicafe_workforce.work_requests s join public.cafe_access a on a.business_id = s.business_id
  where s.kind in ('work', 'conversation') and s.native_id is not null;

-- A week starts on Monday where the café is.
create function aicafe_workforce.cafe_week(business uuid) returns date
language sql stable security definer set search_path = '' as $week$
  select pg_catalog.date_trunc('week', pg_catalog.now() at time zone coalesce(nullif(b.timezone, ''), 'UTC'))::date
  from public.businesses b where b.id = business
$week$;
revoke all on function aicafe_workforce.cafe_week(uuid) from public;

-- `used` is the whole percentage the owner sees.
create function aicafe_workforce.cafe_spend(business uuid)
returns table(micros bigint, limit_cents integer, used integer)
language sql stable security definer set search_path = '' as $spend$
  select w.micros, a.weekly_cents, least(100, floor(w.micros / (a.weekly_cents * 100.0)))::integer
  from public.cafe_access a cross join lateral (select coalesce(sum(s.micros), 0)::bigint as micros from aicafe_workforce.ai_spend s
    where s.business_id = a.business_id and s.week = aicafe_workforce.cafe_week(a.business_id)) w
  where a.business_id = business
$spend$;
revoke all on function aicafe_workforce.cafe_spend(uuid) from public;
grant execute on function aicafe_workforce.cafe_spend(uuid) to aicafe_workforce_app;

-- Adds a cost to the café's week and returns what is left of it, below zero when passed. With a meter, `amount` is
-- the meter's whole total and only the new part is added, so reading the same total again adds nothing. A running
-- session reports no total yet: `amount` is null and the last one read is returned. `reading_no` was taken before the
-- total was read: when a newer reading was here first, only the cost is added and `newest` is false.
-- The owner's open page learns of a new percentage, and of a new week, like of any other change.
create function aicafe_workforce.record_spend(business uuid, spend_kind text, amount bigint, meter_id text default null,
  started timestamptz default null, recheck interval default null, reading_no bigint default null,
  out left_micros bigint, out total_micros bigint, out newest boolean)
language plpgsql volatile security definer set search_path = '' as $record$
declare v_seen bigint; v_reading bigint; v_added bigint := coalesce(amount, 0); v_shown integer; v_used integer;
begin
  newest := true;
  if v_added < 0 or amount is null and meter_id is null then raise exception 'invalid_spend' using errcode = '22023'; end if;
  if meter_id is not null then
    insert into aicafe_workforce.ai_meters (meter, business_id, kind, micros)
      select meter_id, business, spend_kind, case when started >= a.metered_from then 0 end
      from public.cafe_access a where a.business_id = business
      on conflict (meter) do nothing;
    select m.micros, m.reading into v_seen, v_reading from aicafe_workforce.ai_meters m
      where m.meter = meter_id and m.business_id = business and m.kind = spend_kind for update;
    if found then
      -- What was spent before the café was metered is remembered, never counted.
      total_micros := greatest(v_seen, amount);
      v_added := coalesce(total_micros - v_seen, 0);
      newest := coalesce(reading_no, v_reading) >= v_reading;
      update aicafe_workforce.ai_meters m set micros = total_micros, reading = greatest(v_reading, reading_no),
        check_at = case when newest then pg_catalog.now() + recheck else m.check_at end where m.meter = meter_id;
    else raise exception 'unknown_meter' using errcode = '22023';
    end if;
  end if;
  if v_added > 0 then
    select c.used into v_shown from aicafe_workforce.cafe_spend(business) c where exists (select 1 from aicafe_workforce.ai_spend s
      where s.business_id = business and s.week = aicafe_workforce.cafe_week(business));
    insert into aicafe_workforce.ai_spend as s (business_id, week, kind, micros)
      values (business, aicafe_workforce.cafe_week(business), spend_kind, v_added)
      on conflict (business_id, week, kind) do update set micros = s.micros + excluded.micros;
  end if;
  select c.limit_cents * 10000::bigint - c.micros, c.used into left_micros, v_used from aicafe_workforce.cafe_spend(business) c;
  if v_added > 0 and v_used is distinct from v_shown then
    perform aicafe_workforce.signal_activity(business, m.user_id) from public.memberships m where m.business_id = business and m.role = 'owner';
  end if;
end $record$;
revoke all on function aicafe_workforce.record_spend(uuid, text, bigint, text, timestamptz, interval, bigint) from public;
grant execute on function aicafe_workforce.record_spend(uuid, text, bigint, text, timestamptz, interval, bigint) to aicafe_workforce_app;

-- The last step of reading a session: what it may still spend, and whether all that followed from its cost is done.
-- Only then is it not read again, so a limit or deletion OpenAI did not take is repeated.
-- A reading that a newer one has overtaken changes nothing. Without headroom the session has ended for good.
create function aicafe_workforce.finish_reading(meter_id text, reading_no bigint, headroom integer, done boolean) returns void
language sql volatile security definer set search_path = '' as $finish$
  update aicafe_workforce.ai_meters m set reading = reading_no, headroom_cents = headroom,
    check_at = case when not done then m.check_at end where m.meter = meter_id and m.reading <= reading_no
$finish$;
revoke all on function aicafe_workforce.finish_reading(text, bigint, integer, boolean) from public;
grant execute on function aicafe_workforce.finish_reading(text, bigint, integer, boolean) to aicafe_workforce_app;

-- Totals to read again: work that was running or had just ended, and sessions with less room than they should have:
-- 20 cents, or all their café has left when that is less. recordSessionSpend gives them room by the same rule. A row
-- taken here returns in two minutes if its reader fails.
create function aicafe_workforce.meters_due()
returns table(meter text, business_id uuid, kind text)
language sql volatile security definer set search_path = '' as $due$
  update aicafe_workforce.ai_meters m set check_at = pg_catalog.now() + interval '2 minutes'
  where m.meter in (
    select d.meter from aicafe_workforce.ai_meters d
    where d.check_at <= pg_catalog.now()
      or d.check_at is null and d.headroom_cents < 20 and exists (select 1 from aicafe_workforce.cafe_spend(d.business_id) c
        where d.headroom_cents < least(20, ceil((c.limit_cents * 10000::bigint - c.micros) / 10000.0)))
    order by d.check_at nulls last limit 20 for update skip locked)
  returning m.meter, m.business_id, m.kind
$due$;
revoke all on function aicafe_workforce.meters_due() from public;
grant execute on function aicafe_workforce.meters_due() to aicafe_workforce_app;

-- For a computer that no longer exists and a cost that is saved. What was spent stays in its week.
create function aicafe_workforce.forget_meter(meter_id text) returns void
language sql volatile security definer set search_path = '' as $forget$
  delete from aicafe_workforce.ai_meters m where m.meter = meter_id
$forget$;
revoke all on function aicafe_workforce.forget_meter(text) from public;
grant execute on function aicafe_workforce.forget_meter(text) to aicafe_workforce_app;

-- The one answer to whether a café may use its employees now also knows the week's limit: `limit` until Monday.
create or replace function aicafe_workforce.cafe_access(business uuid)
returns table(state text, until date, package_cents integer, price_cents integer)
language sql stable security definer set search_path = '' as $access$
  select case when s.state = 'open' and w.reached then 'limit' else s.state end,
    case when s.state = 'open' and w.reached then aicafe_workforce.cafe_week(business) + 7 else s.access_end end,
    s.package_cents, s.price_cents
  from (select case
      when a.approved_at is null then 'waiting'
      when a.mode = 'paused' then 'paused'
      when a.mode in ('grandfathered', 'package') then 'open'
      when a.access_end >= (pg_catalog.now() at time zone coalesce(nullif(b.timezone, ''), 'UTC'))::date then 'open'
      when a.package_cents is null then 'choose'
      else 'ended' end as state,
    a.access_end, a.package_cents, a.price_cents
    from public.businesses b left join public.cafe_access a on a.business_id = b.id where b.id = business) s
  left join lateral (select c.micros >= c.limit_cents * 10000::bigint as reached
    from aicafe_workforce.cafe_spend(business) c) w on true
$access$;

-- The refusal names the week's limit, so the owner is not sent to choose a package.
create or replace function aicafe_workforce.employee_cafe_access() returns trigger
language plpgsql security definer set search_path = '' as $guard$
declare v_state text;
begin
  if tg_op = 'UPDATE' and new.state is not distinct from old.state then return new; end if;
  v_state := coalesce((select a.state from aicafe_workforce.cafe_access(new.business_id) a), 'waiting');
  if new.state in ('provisioning', 'active') and v_state <> 'open' then
    raise exception using errcode = '42501', message = case v_state when 'limit' then 'cafe_limit_reached' else 'cafe_access_closed' end;
  end if;
  new.access_pause := case when tg_op = 'UPDATE' then case
    when new.state = 'paused' and old.state = 'active' and v_state <> 'open' then 'stopping'
    when new.state = 'active' and old.access_pause is not null then 'starting' end end;
  return new;
end $guard$;

-- The admin page shows each café's week next to its terms.
create or replace function public.admin_cafes() returns jsonb
language sql stable security definer set search_path = '' as $admin$
  select pg_catalog.jsonb_build_object(
    'cafes', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', b.id, 'name', b.name, 'city', l.city, 'region', l.region, 'owner', u.email, 'openedAt', m.created_at,
        'state', s.state, 'until', s.until, 'packageCents', s.package_cents, 'priceCents', s.price_cents,
        'week', (select pg_catalog.jsonb_build_object('spentCents', pg_catalog.ceil(c.micros / 10000.0), 'limitCents', c.limit_cents,
          'parts', coalesce((select pg_catalog.jsonb_object_agg(p.kind, pg_catalog.ceil(p.micros / 10000.0)) from aicafe_workforce.ai_spend p
            where p.business_id = b.id and p.week = aicafe_workforce.cafe_week(b.id)), '{}'::jsonb)) from aicafe_workforce.cafe_spend(b.id) c))
        order by s.state = 'waiting' desc, m.created_at desc, b.id)
      from public.businesses b
      cross join lateral aicafe_workforce.cafe_access(b.id) s
      join lateral (select o.user_id, o.created_at from public.memberships o
        where o.business_id = b.id and o.role = 'owner' order by o.created_at, o.user_id limit 1) m on true
      left join auth.users u on u.id = m.user_id
      left join lateral (select p.city, p.region from public.locations p
        where p.business_id = b.id order by p.name, p.id limit 1) l on true
      where not b.is_demo), '[]'::jsonb),
    'codes', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', c.id, 'hint', c.code_hint, 'note', c.note, 'trialDays', c.trial_days, 'percentOff', c.percent_off,
        'maxCafes', c.max_cafes, 'active', c.active,
        'used', (select pg_catalog.count(*) from public.free_access_code_uses x where x.code_id = c.id))
        order by c.active desc, c.created_at desc) from public.free_access_codes c), '[]'::jsonb))
$admin$;
