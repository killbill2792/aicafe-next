-- Each café's own name, time zone and currency for its employees' profile, read from that
-- café's business record. The workforce role has no access to public.businesses; this
-- function returns only these three fields for the café it is asked about.
create function aicafe_workforce.cafe_profile(business uuid)
returns table(name text, timezone text, currency text) language plpgsql stable security definer set search_path = ''
as $profile$ begin
  return query select b.name::text, b.timezone::text, b.currency::text from public.businesses b where b.id = business;
end $profile$;
revoke all on function aicafe_workforce.cafe_profile(uuid) from public;
grant execute on function aicafe_workforce.cafe_profile(uuid) to aicafe_workforce_app;
