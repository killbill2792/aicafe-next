import {afterEach,describe,expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {GET as sourceCron} from "./route";
afterEach(()=>vi.unstubAllEnvs());
describe("source ownership transfer route",()=>{
 it("rejects unauthenticated requests, remains off by default and fails closed on missing credentials",async()=>{
  vi.stubEnv("CRON_SECRET","fixture-cron-secret");
  vi.stubEnv("AICAFE_POS_SOURCE_SYNC_ENABLED","false");
  vi.stubEnv("SUPABASE_SERVICE_ROLE","");
  vi.stubEnv("TOKEN_ENCRYPTION_KEY","");
  const request=(authorized:boolean)=>new Request("https://fixture.test/api/cron/pos-sources",{
   headers:authorized?{authorization:"Bearer fixture-cron-secret"}:{}});
  expect((await sourceCron(request(false))).status).toBe(401);
  expect((await sourceCron(request(true))).status).toBe(204);
  vi.stubEnv("AICAFE_POS_SOURCE_SYNC_ENABLED","prepare");
  expect((await sourceCron(request(true))).status).toBe(503);
  vi.stubEnv("AICAFE_POS_SOURCE_SYNC_ENABLED","true");
  expect((await sourceCron(request(true))).status).toBe(503);
 });
});
