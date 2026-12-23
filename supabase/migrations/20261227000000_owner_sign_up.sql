-- A new owner's café, from the details given on the sign-up page. The existing onboarding function still
-- creates the business and the owner's membership; this adds the time zone and the location in the same
-- transaction, once. The server calls it with the account Supabase Auth confirmed, never one a browser names.
alter table public.businesses add column shares_lessons_since timestamptz;
comment on column public.businesses.shares_lessons_since is
  'When the owner agreed that lessons from this café may help other cafés, without names, prices or customers. Null means no.';

create function public.open_owner_cafe(p_owner uuid, p_name text, p_timezone text, p_city text, p_region text, p_open_hours jsonb, p_shares_lessons boolean)
returns uuid language plpgsql set search_path = '' as $open$
declare v_business uuid;
begin
  if p_owner is null then raise exception 'invalid_onboarding_input' using errcode = '22023'; end if;
  -- The onboarding function takes the same lock, so two requests from one owner create one café.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('owner-onboarding:' || p_owner::text, 0));
  select m.business_id into v_business from public.memberships m
    where m.user_id = p_owner and m.role = 'owner' order by m.created_at, m.business_id limit 1;
  if v_business is not null then return v_business; end if;
  -- Someone on a café's staff does not become the owner of that café, or of another, by this route.
  if exists (select 1 from public.memberships m where m.user_id = p_owner) then
    raise exception 'staff_account_restricted' using errcode = '42501';
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names z where z.name = p_timezone)
    or pg_catalog.btrim(coalesce(p_city, '')) = '' or pg_catalog.btrim(coalesce(p_region, '')) = ''
    or pg_catalog.jsonb_typeof(p_open_hours) is distinct from 'object' then
    raise exception 'invalid_onboarding_input' using errcode = '22023';
  end if;
  v_business := public.ensure_owner_onboarding_business(p_owner, p_name,
    array['rent','utilities_power','water','internet','insurance','loan','software','supplies','repairs','other']);
  update public.businesses set timezone = p_timezone,
    shares_lessons_since = case when p_shares_lessons then pg_catalog.now() end where id = v_business;
  insert into public.locations (business_id, name, city, region, timezone, open_hours)
    values (v_business, p_name, p_city, p_region, p_timezone, p_open_hours);
  return v_business;
end $open$;
revoke all on function public.open_owner_cafe(uuid, text, text, text, text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.open_owner_cafe(uuid, text, text, text, text, jsonb, boolean) to service_role;

-- Employees read where the café is and when it is open with the rest of its profile. The three
-- existing columns keep their names, so the version already running reads them as before.
drop function aicafe_workforce.cafe_profile(uuid);
create function aicafe_workforce.cafe_profile(business uuid)
returns table(name text, timezone text, currency text, locations jsonb) language plpgsql stable security definer set search_path = ''
as $profile$ begin
  return query select b.name::text, b.timezone::text, b.currency::text,
    coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'name', l.name, 'city', l.city, 'region', l.region, 'open_hours', l.open_hours)) order by l.name, l.id)
      from public.locations l where l.business_id = b.id), '[]'::jsonb)
    from public.businesses b where b.id = business;
end $profile$;
revoke all on function aicafe_workforce.cafe_profile(uuid) from public;
grant execute on function aicafe_workforce.cafe_profile(uuid) to aicafe_workforce_app;
