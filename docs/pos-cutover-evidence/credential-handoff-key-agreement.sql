-- Temporary fallback for independently configured destination keys.
-- Same existing credential RLS/ACL; no provider or employee permission change.
set lock_timeout = '5s';
alter table public.toast_api_credentials
 add column cutover_public_key text,
 add column cutover_private_key_enc text,
 add column cutover_envelope jsonb;
alter table public.toast_api_credentials add constraint toast_credential_cutover_envelope_check check(
 (cutover_public_key is null and cutover_private_key_enc is null and cutover_envelope is null)
 or (cutover_public_key is not null and cutover_private_key_enc is not null
  and cutover_client_secret_enc is not null and cutover_configuration_version is not null)
);
