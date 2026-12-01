import "server-only";
import type {SupabaseClient} from "@supabase/supabase-js";
import {decryptToken} from "../security/tokenCrypto";

/** One-time key handoff receipt. No provider calls, no active credential or
 * grant changes, no secret output. Only used in the explicit prepare mode. */
export async function verifyStagedToastCredential(db:SupabaseClient){
 const {data,error}=await db.from("toast_api_credentials")
  .select("business_id,configuration_version,cutover_client_secret_enc,cutover_configuration_version,cutover_validated_at,cutover_activated_at")
  .eq("state","verified");
 if(error||data?.length!==1)throw new Error("credential_handoff_scope_unavailable");
 const row=data[0];
 if(row.cutover_activated_at)return {staged:0,verified:0,activated:1};
 if(!row.cutover_client_secret_enc)return {staged:0,verified:0,activated:0};
 if(row.cutover_configuration_version!==row.configuration_version)
  throw new Error("credential_handoff_configuration_changed");
 // AES-GCM authenticates ciphertext; prove Next holds the exact destination
 // key even on replay, without returning, storing or logging the plaintext.
 if(!decryptToken(row.cutover_client_secret_enc))throw new Error("credential_handoff_invalid");
 if(!row.cutover_validated_at){
  const {data:receipt,error:write}=await db.from("toast_api_credentials")
   .update({cutover_validated_at:new Date().toISOString()})
   .eq("business_id",row.business_id).eq("state","verified")
   .eq("configuration_version",row.configuration_version)
   .eq("cutover_configuration_version",row.configuration_version)
   .is("cutover_activated_at",null).is("cutover_validated_at",null)
   .select("business_id").maybeSingle();
  if(write||!receipt)throw new Error("credential_handoff_conflict");
 }
 return {staged:1,verified:1,activated:0};
}
