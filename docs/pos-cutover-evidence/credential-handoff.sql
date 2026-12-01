-- One-time additive maintenance, not an automatic production migration.
-- Apply only after the exact disposable database test passes.
-- These columns share the existing credential table's verified ACL and RLS.
-- No new role, API grant, provider record, financial calculation or secret.
set lock_timeout = '5s';
set statement_timeout = '30s';
do $check$
begin
  if not exists (
    select 1 from pg_class where oid='public.toast_api_credentials'::regclass and relrowsecurity
  ) or has_table_privilege('anon','public.toast_api_credentials','SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('authenticated','public.toast_api_credentials','SELECT,INSERT,UPDATE,DELETE')
     or has_table_privilege('aicafe_business_reader','public.toast_api_credentials','SELECT,INSERT,UPDATE,DELETE')
     or not has_table_privilege('service_role','public.toast_api_credentials','SELECT,UPDATE') then
    raise exception 'Credential storage authorization precondition failed';
  end if;
end
$check$;
alter table public.toast_api_credentials
  add column cutover_client_secret_enc text,
  add column cutover_configuration_version bigint,
  add column cutover_validated_at timestamptz,
  add column cutover_activated_at timestamptz;
alter table public.toast_api_credentials add constraint toast_credential_cutover_state_check check (
  (cutover_client_secret_enc is null and cutover_configuration_version is null
    and cutover_validated_at is null and cutover_activated_at is null)
  or
  (cutover_client_secret_enc is not null and cutover_configuration_version is not null
    and (cutover_activated_at is null or cutover_validated_at is not null))
);
