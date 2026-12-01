import "server-only";
import type {SupabaseClient} from "@supabase/supabase-js";
import {constants,generateKeyPairSync,privateDecrypt} from "node:crypto";
import {decryptToken,encryptToken} from "../security/tokenCrypto";

type HandoffReceipt={staged:number;verified:number;activated:number;publicKeyReady?:boolean};
/** Temporary maintenance only. If the independently entered symmetric keys
 * differ, publish a non-secret key for the operator to pin in the old runtime.
 * The temporary private key is encrypted under the actual destination key.
 * No plaintext, provider request, credential change or user grant is exposed. */
export async function verifyStagedToastCredential(db:SupabaseClient):Promise<HandoffReceipt>{
 const {data,error}=await db.from("toast_api_credentials")
  .select("business_id,configuration_version,cutover_client_secret_enc,cutover_configuration_version,cutover_validated_at,cutover_activated_at,cutover_public_key,cutover_private_key_enc,cutover_envelope")
  .eq("state","verified");
 if(error||data?.length!==1)throw new Error("credential_handoff_scope_unavailable");
 const row=data[0];
 if(row.cutover_activated_at)return {staged:0,verified:0,activated:1};
 if(!row.cutover_client_secret_enc)return {staged:0,verified:0,activated:0};
 if(String(row.cutover_configuration_version)!==String(row.configuration_version))
  throw new Error("credential_handoff_configuration_changed");
 let replacement=row.cutover_client_secret_enc as string;
 let plaintext:string;
 try{plaintext=decryptToken(replacement);}
 catch{
  // A new private key can only be persisted if Next's actual AES key is valid.
  // The public key is not trusted by legacy until an operator explicitly pins it.
  if(!row.cutover_public_key){
   const pair=generateKeyPairSync("rsa",{modulusLength:3072,
    publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}});
   const {data:receipt,error:write}=await db.from("toast_api_credentials").update({
    cutover_public_key:pair.publicKey,cutover_private_key_enc:encryptToken(pair.privateKey)
   }).eq("business_id",row.business_id).eq("state","verified")
    .eq("configuration_version",row.configuration_version)
    .eq("cutover_configuration_version",row.configuration_version)
    .is("cutover_public_key",null).is("cutover_activated_at",null)
    .select("business_id").maybeSingle();
   if(write||!receipt)throw new Error("credential_handoff_conflict");
   return {staged:1,verified:0,activated:0,publicKeyReady:true};
  }
  if(!row.cutover_envelope)return {staged:1,verified:0,activated:0,publicKeyReady:true};
  const envelope=row.cutover_envelope as {wrappedKey?:unknown;ciphertext?:unknown};
  if(typeof envelope.wrappedKey!=="string"||typeof envelope.ciphertext!=="string")
   throw new Error("credential_handoff_envelope_invalid");
  const privateKey=decryptToken(row.cutover_private_key_enc);
  const key=privateDecrypt({key:privateKey,oaepHash:"sha256",padding:constants.RSA_PKCS1_OAEP_PADDING},
   Buffer.from(envelope.wrappedKey,"base64")).toString("base64");
  plaintext=decryptToken(envelope.ciphertext,key);
  replacement=encryptToken(plaintext);
  if(decryptToken(replacement)!==plaintext)throw new Error("credential_handoff_roundtrip_failed");
 }
 if(!plaintext)throw new Error("credential_handoff_invalid");
 if(!row.cutover_validated_at){
  const {data:receipt,error:write}=await db.from("toast_api_credentials")
   .update({...(replacement!==row.cutover_client_secret_enc?{cutover_client_secret_enc:replacement}:{}),
    cutover_validated_at:new Date().toISOString()})
   .eq("business_id",row.business_id).eq("state","verified")
   .eq("configuration_version",row.configuration_version)
   .eq("cutover_configuration_version",row.configuration_version)
   .is("cutover_activated_at",null).is("cutover_validated_at",null)
   .select("business_id").maybeSingle();
  if(write||!receipt)throw new Error("credential_handoff_conflict");
 }
 return {staged:1,verified:1,activated:0};
}
