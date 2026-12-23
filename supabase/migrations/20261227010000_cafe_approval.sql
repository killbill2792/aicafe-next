-- AI Cafe's admin decides which cafés may use their employees, on what package and price, and for how many
-- free days. It uses the access row every café already has and the code table that already exists.
alter table public.cafe_access
  add column approved_at timestamptz,
  add column approved_by uuid references auth.users(id) on delete set null,
  add column package_cents integer check (package_cents in (34900, 49900, 69900)),
  add column price_cents integer check (price_cents >= 0 and price_cents <= package_cents),
  add constraint cafe_access_price_check check ((package_cents is null) = (price_cents is null)),
  drop constraint cafe_access_mode_check,
  -- 'code' lasts until access_end. 'package' and 'grandfathered' have no end.
  add constraint cafe_access_mode_check check (mode in ('grandfathered', 'code', 'package', 'paused'));
create index cafe_access_approved_by on public.cafe_access (approved_by) where approved_by is not null;
create index cafe_access_code_id on public.cafe_access (code_id) where code_id is not null;
-- Cafés from before approval existed keep the access they have.
update public.cafe_access set approved_at = updated_at;

-- A code says how many free days it gives (0 starts the package at once) and what it takes off the price.
-- The table is empty; if it ever were not, adding the first column would stop this migration.
alter table public.free_access_codes add column trial_days integer not null check (trial_days between 0 and 365);
alter table public.free_access_codes
  add column percent_off integer not null default 0 check (percent_off between 0 and 100),
  drop constraint free_access_codes_check, drop column duration_months, drop column fixed_end_date;
-- One use of a code per café, so a code cannot be used again for more free days.
create table public.free_access_code_uses (
  code_id uuid not null references public.free_access_codes(id) on delete cascade,
  business_id uuid not null references public.businesses(id) on delete cascade,
  used_at timestamptz not null default now(),
  primary key (code_id, business_id)
);
create index free_access_code_uses_business on public.free_access_code_uses (business_id);
alter table public.free_access_code_uses enable row level security;
revoke all on public.free_access_code_uses from public, anon, authenticated;
grant select on public.free_access_code_uses to service_role;

-- Whether a café may use its employees now. A free day lasts until midnight where the café is.
create function aicafe_workforce.cafe_access(business uuid)
returns table(state text, until date, package_cents integer, price_cents integer)
language sql stable security definer set search_path = '' as $access$
  select case
      when a.approved_at is null then 'waiting'
      when a.mode = 'paused' then 'paused'
      when a.mode in ('grandfathered', 'package') then 'open'
      when a.access_end >= (pg_catalog.now() at time zone coalesce(nullif(b.timezone, ''), 'UTC'))::date then 'open'
      when a.package_cents is null then 'choose'
      else 'ended' end,
    a.access_end, a.package_cents, a.price_cents
  from public.businesses b left join public.cafe_access a on a.business_id = b.id where b.id = business
$access$;
revoke all on function aicafe_workforce.cafe_access(uuid) from public;
grant execute on function aicafe_workforce.cafe_access(uuid) to aicafe_workforce_app;

-- No employee is hired or started for a café without access, whichever way the request came. An employee
-- paused because access ended is remembered apart from one the owner paused, so only the first starts again.
-- 'stopping' and 'starting' stay until OpenAI confirmed the change, so an unconfirmed one is tried again.
alter table aicafe_workforce.employees add column access_pause text check (access_pause in ('stopping', 'stopped', 'starting'));
create function aicafe_workforce.employee_cafe_access() returns trigger
language plpgsql security definer set search_path = '' as $guard$
declare v_open boolean;
begin
  if tg_op = 'UPDATE' and new.state is not distinct from old.state then return new; end if;
  v_open := coalesce((select a.state = 'open' from aicafe_workforce.cafe_access(new.business_id) a), false);
  if new.state in ('provisioning', 'active') and not v_open then
    raise exception 'cafe_access_closed' using errcode = '42501';
  end if;
  new.access_pause := case when tg_op = 'UPDATE' then case
    when new.state = 'paused' and old.state = 'active' and not v_open then 'stopping'
    when new.state = 'active' and old.access_pause is not null then 'starting' end end;
  return new;
end $guard$;
revoke all on function aicafe_workforce.employee_cafe_access() from public;
create trigger employee_cafe_access before insert or update of state on aicafe_workforce.employees
  for each row execute function aicafe_workforce.employee_cafe_access();

-- What the minute check has to change: employees to stop where access ended, and to start where it returned.
create function aicafe_workforce.access_changes()
returns table(business_id uuid, owner_id uuid, employee_id uuid, state text)
language sql volatile security definer set search_path = '' as $changes$
  with cafes as materialized (
    select c.id, coalesce((select a.state = 'open' from aicafe_workforce.cafe_access(c.id) a), false) as open
    from (select distinct e.business_id as id from aicafe_workforce.employees e where e.state = 'active' or e.access_pause is not null) c
  )
  select e.business_id, e.authorized_by, e.id, case when c.open then 'active' else 'paused' end
  from aicafe_workforce.employees e join cafes c on c.id = e.business_id
  where case when c.open then e.access_pause is not null else e.state = 'active' or e.access_pause = 'stopping' end
    and aicafe_workforce.owner_authorized(e.business_id, e.authorized_by)
  -- One employee that cannot be confirmed never holds back the others.
  order by pg_catalog.random() limit 10
$changes$;
revoke all on function aicafe_workforce.access_changes() from public;
grant execute on function aicafe_workforce.access_changes() to aicafe_workforce_app;

-- An owner's open page learns of a changed package, price or trial like of any other change.
create function aicafe_workforce.cafe_access_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform aicafe_workforce.signal_activity(new.business_id, m.user_id)
    from public.memberships m where m.business_id = new.business_id and m.role = 'owner';
  return null;
end $$;
revoke all on function aicafe_workforce.cafe_access_changed() from public;
create trigger cafe_access_activity after update on public.cafe_access
  for each row execute function aicafe_workforce.cafe_access_changed();

-- An owner starts an approved café with a package and a code.
create function public.redeem_free_access_code(p_business uuid, p_code_hash text, p_package_cents integer)
returns void language plpgsql security definer set search_path = '' as $redeem$
declare v_access public.cafe_access; v_code public.free_access_codes; v_today date;
begin
  select * into v_access from public.cafe_access a where a.business_id = p_business for update;
  if v_access.approved_at is null then raise exception 'cafe_not_approved' using errcode = '42501'; end if;
  -- A café the admin paused, or one already on a package, is changed by the admin.
  if v_access.mode <> 'code' then raise exception 'cafe_access_set' using errcode = '55000'; end if;
  select * into v_code from public.free_access_codes c where c.code_hash = p_code_hash and c.active for update;
  if v_code.id is null
    or (select pg_catalog.count(*) from public.free_access_code_uses u where u.code_id = v_code.id) >= v_code.max_cafes
    or exists (select 1 from public.free_access_code_uses u where u.code_id = v_code.id and u.business_id = p_business) then
    raise exception 'code_unusable' using errcode = '22023';
  end if;
  select (pg_catalog.now() at time zone coalesce(nullif(b.timezone, ''), 'UTC'))::date into v_today
    from public.businesses b where b.id = p_business;
  insert into public.free_access_code_uses (code_id, business_id) values (v_code.id, p_business);
  update public.cafe_access a set code_id = v_code.id, package_cents = p_package_cents,
    price_cents = pg_catalog.round(p_package_cents * (100 - v_code.percent_off) / 100.0),
    mode = case when v_code.trial_days = 0 then 'package' else 'code' end,
    access_end = case when v_code.trial_days > 0 then greatest(v_today + v_code.trial_days, a.access_end) end,
    updated_at = pg_catalog.now()
    where a.business_id = p_business;
end $redeem$;
revoke all on function public.redeem_free_access_code(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.redeem_free_access_code(uuid, text, integer) to service_role;

-- The admin's own changes. This replaces the earlier version, which knew neither approval nor packages, and
-- the guard of a table that no longer exists.
drop function public.admin_change_cafe_access(uuid, text, date);
drop function public.guard_ai_team_rule_cafe_access();
create function public.admin_change_cafe_access(p_admin uuid, p_business uuid, p_action text,
  p_package_cents integer default null, p_price_cents integer default null, p_trial_days integer default null)
returns void language plpgsql security definer set search_path = '' as $change$
begin
  if p_action = 'approve' then
    update public.cafe_access a set approved_at = coalesce(a.approved_at, pg_catalog.now()),
      approved_by = coalesce(a.approved_by, p_admin), updated_at = pg_catalog.now() where a.business_id = p_business;
  elsif p_action = 'pause' then
    update public.cafe_access a set mode = 'paused', access_end = null, updated_at = pg_catalog.now()
      where a.business_id = p_business;
  elsif p_action = 'start' and p_package_cents is not null and p_price_cents is not null and p_trial_days between 0 and 365 then
    update public.cafe_access a set approved_at = coalesce(a.approved_at, pg_catalog.now()),
      approved_by = coalesce(a.approved_by, p_admin), package_cents = p_package_cents, price_cents = p_price_cents,
      mode = case when p_trial_days = 0 then 'package' else 'code' end,
      access_end = case when p_trial_days > 0 then
        (pg_catalog.now() at time zone coalesce(nullif(b.timezone, ''), 'UTC'))::date + p_trial_days end,
      updated_at = pg_catalog.now()
      from public.businesses b where a.business_id = p_business and b.id = a.business_id;
  else
    raise exception 'invalid_access_change' using errcode = '22023';
  end if;
  if not found then raise exception 'cafe_not_found' using errcode = 'P0002'; end if;
end $change$;
revoke all on function public.admin_change_cafe_access(uuid, uuid, text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.admin_change_cafe_access(uuid, uuid, text, integer, integer, integer) to service_role;

-- What the admin page shows. Nothing a café's employees know or its customers bought is in it.
create function public.admin_cafes() returns jsonb
language sql stable security definer set search_path = '' as $admin$
  select pg_catalog.jsonb_build_object(
    'cafes', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', b.id, 'name', b.name, 'city', l.city, 'region', l.region, 'owner', u.email, 'openedAt', m.created_at,
        'state', s.state, 'until', s.until, 'packageCents', s.package_cents, 'priceCents', s.price_cents)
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
revoke all on function public.admin_cafes() from public, anon, authenticated;
grant execute on function public.admin_cafes() to service_role;
