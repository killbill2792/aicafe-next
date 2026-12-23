-- The café's full address, so employees can find what is near it. The columns were already there and employees
-- could not read them; sign-up now fills them. Every café's lessons may help other cafés, so owners are not asked.
update public.businesses set shares_lessons_since = pg_catalog.now() where shares_lessons_since is null;
alter table public.businesses alter column shares_lessons_since set default now(), alter column shares_lessons_since set not null;
comment on column public.businesses.shares_lessons_since is
  'Since when lessons from this café may help other cafés, without names, prices, recipes or customers. On for every café.';

drop function public.open_owner_cafe(uuid, text, text, text, text, jsonb, boolean);
create function public.open_owner_cafe(p_owner uuid, p_name text, p_timezone text, p_address text, p_suite text, p_city text, p_region text,
  p_postal_code text, p_open_hours jsonb)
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
    or pg_catalog.btrim(coalesce(p_address, '')) = '' or pg_catalog.btrim(coalesce(p_city, '')) = ''
    or pg_catalog.btrim(coalesce(p_region, '')) = '' or pg_catalog.btrim(coalesce(p_postal_code, '')) = ''
    or pg_catalog.jsonb_typeof(p_open_hours) is distinct from 'object' then
    raise exception 'invalid_onboarding_input' using errcode = '22023';
  end if;
  v_business := public.ensure_owner_onboarding_business(p_owner, p_name,
    array['rent','utilities_power','water','internet','insurance','loan','software','supplies','repairs','other']);
  update public.businesses set timezone = p_timezone where id = v_business;
  -- New cafés are in the United States, like the dollars the onboarding function gives them.
  insert into public.locations (business_id, name, address_line1, address_line2, city, region, postal_code, country_code, timezone, open_hours)
    values (v_business, p_name, p_address, nullif(pg_catalog.btrim(p_suite), ''), p_city, p_region, p_postal_code, 'US', p_timezone, p_open_hours);
  return v_business;
end $open$;
revoke all on function public.open_owner_cafe(uuid, text, text, text, text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.open_owner_cafe(uuid, text, text, text, text, text, text, text, jsonb) to service_role;

create or replace function aicafe_workforce.cafe_profile(business uuid)
returns table(name text, timezone text, currency text, locations jsonb) language plpgsql stable security definer set search_path = ''
as $profile$ begin
  return query select b.name::text, b.timezone::text, b.currency::text,
    coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'name', l.name, 'address', l.address_line1, 'suite', l.address_line2, 'city', l.city, 'region', l.region,
      'postal_code', l.postal_code, 'country', l.country_code, 'open_hours', l.open_hours)) order by l.name, l.id)
      from public.locations l where l.business_id = b.id), '[]'::jsonb)
    from public.businesses b where b.id = business;
end $profile$;
