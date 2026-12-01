import {afterEach,describe,expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
import type {SupabaseClient} from "@supabase/supabase-js";
import {encryptToken,decryptToken} from "../security/tokenCrypto";
import {constants,generateKeyPairSync,publicEncrypt,randomBytes} from "node:crypto";
import {verifyStagedToastCredential} from "./credentialHandoff.server";
const target=Buffer.alloc(32,9).toString("base64");
function fixture({wrong=false,stale=false,none=false,replay=false,envelope=false}={}){
 vi.stubEnv("TOKEN_ENCRYPTION_KEY",target);
 const ciphertext=encryptToken("fixture-authorization");
 vi.stubEnv("TOKEN_ENCRYPTION_KEY",wrong?Buffer.alloc(32,8).toString("base64"):target);
 const pair=envelope?generateKeyPairSync("rsa",{modulusLength:3072,publicKeyEncoding:{type:"spki",format:"pem"},privateKeyEncoding:{type:"pkcs8",format:"pem"}}):null;
 const ephemeral=randomBytes(32).toString("base64");
 const row={cutover_public_key:pair?.publicKey??null,cutover_private_key_enc:pair?encryptToken(pair.privateKey):null,
  cutover_envelope:pair?{wrappedKey:publicEncrypt({key:pair.publicKey,oaepHash:"sha256",padding:constants.RSA_PKCS1_OAEP_PADDING},Buffer.from(ephemeral,"base64")).toString("base64"),ciphertext:encryptToken("fixture-authorization",ephemeral)}:null,
  business_id:"fixture",configuration_version:3,
  cutover_client_secret_enc:none?null:ciphertext,cutover_configuration_version:stale?2:3,
  cutover_validated_at:replay?"2026-12-01T00:00:00Z":null,cutover_activated_at:null};
 const read={select:vi.fn().mockReturnThis(),eq:vi.fn().mockResolvedValue({data:[row],error:null})};
 const write={eq:vi.fn().mockReturnThis(),is:vi.fn().mockReturnThis(),select:vi.fn().mockReturnThis(),
  maybeSingle:vi.fn().mockResolvedValue({data:{business_id:"fixture"},error:null})};
 const update=vi.fn().mockReturnValue(write);
 const from=vi.fn().mockReturnValueOnce(read).mockReturnValue({update});
 return {db:{from} as unknown as SupabaseClient,update,write};
}
afterEach(()=>vi.unstubAllEnvs());
describe("temporary Toast encrypted handoff",()=>{
 it("only records validation after decrypting with the actual destination key",async()=>{
  const {db,update,write}=fixture();
  expect(await verifyStagedToastCredential(db)).toEqual({staged:1,verified:1,activated:0});
  expect(update).toHaveBeenCalledWith({cutover_validated_at:expect.any(String)});
  expect(write.eq).toHaveBeenCalledWith("configuration_version",3);
 });
 it("refuses stale configuration and stages only a protected public-key receipt for different keys",async()=>{
  const stale=fixture({stale:true});
  await expect(verifyStagedToastCredential(stale.db)).rejects.toThrow();
  expect(stale.update).not.toHaveBeenCalled();
  const wrong=fixture({wrong:true});
  expect(await verifyStagedToastCredential(wrong.db)).toEqual({staged:1,verified:0,activated:0,publicKeyReady:true});
  const change=wrong.update.mock.calls[0][0] as Record<string,string>;
  expect(change.cutover_public_key).toContain("BEGIN PUBLIC KEY");
  expect(decryptToken(change.cutover_private_key_enc)).toContain("BEGIN PRIVATE KEY");
  expect(change).not.toHaveProperty("client_secret_enc");
 });
 it("unwraps only a destination-encrypted temporary private key and verifies replacement",async()=>{
  const {db,update}=fixture({wrong:true,envelope:true});
  expect(await verifyStagedToastCredential(db)).toEqual({staged:1,verified:1,activated:0});
  const change=update.mock.calls[0][0] as Record<string,string>;
  expect(decryptToken(change.cutover_client_secret_enc)).toBe("fixture-authorization");
  expect(change).not.toHaveProperty("client_secret_enc");
 });
 it("does not mutate missing or previously validated receipts",async()=>{
  const a=fixture({none:true});
  expect(await verifyStagedToastCredential(a.db)).toEqual({staged:0,verified:0,activated:0});
  expect(a.update).not.toHaveBeenCalled();
  const b=fixture({replay:true});
  expect(await verifyStagedToastCredential(b.db)).toEqual({staged:1,verified:1,activated:0});
  expect(b.update).not.toHaveBeenCalled();
 });
});
