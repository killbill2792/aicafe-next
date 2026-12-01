import {afterEach,describe,expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
import type {SupabaseClient} from "@supabase/supabase-js";
import {encryptToken} from "../security/tokenCrypto";
import {verifyStagedToastCredential} from "./credentialHandoff.server";
const target=Buffer.alloc(32,9).toString("base64");
function fixture({wrong=false,stale=false,none=false,replay=false}={}){
 vi.stubEnv("TOKEN_ENCRYPTION_KEY",target);
 const ciphertext=encryptToken("fixture-authorization");
 vi.stubEnv("TOKEN_ENCRYPTION_KEY",wrong?Buffer.alloc(32,8).toString("base64"):target);
 const row={business_id:"fixture",configuration_version:3,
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
 it("refuses wrong key or changed configuration without touching the active credential",async()=>{
  for(const options of [{wrong:true},{stale:true}]){
   const {db,update}=fixture(options);
   await expect(verifyStagedToastCredential(db)).rejects.toThrow();
   expect(update).not.toHaveBeenCalled();
  }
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
