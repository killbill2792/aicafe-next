import {describe,expect,it,vi,beforeEach,afterEach} from "vitest";
vi.mock("server-only",()=>({}));
import {trustedToastOrigin,ToastApiError,createToastClient,toastNextPageQuery} from "./client";
import {encryptToken} from "../security/tokenCrypto";
import type {SupabaseClient} from "@supabase/supabase-js";
import {z} from "zod";
const key=Buffer.alloc(32,7).toString("base64");
const sandbox="https://ws-sandbox-api.toasttab.com";
beforeEach(()=>{
  vi.stubEnv("TOKEN_ENCRYPTION_KEY",key);
  vi.stubEnv("TOAST_ALLOWED_API_HOSTS","ws-api.toasttab.com,"+new URL(sandbox).hostname);
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
it("rejects redirects to outside Toast, embedded credentials, non-HTTPS and unapproved Toast hosts",()=>{
  for(const input of ["https://evil.com","http://ws-api.toasttab.com","https://a@ws-api.toasttab.com",
    "https://ws-api.toasttab.com/secret","https://unapproved.toasttab.com"])
    expect(()=>trustedToastOrigin(input)).toThrow(ToastApiError);
  expect(trustedToastOrigin("https://ws-api.toasttab.com")).toBe("https://ws-api.toasttab.com");
});
describe("Toast ordersBulk Link continuation",()=>{
  const current="/orders/v2/ordersBulk?businessDate=20261201&page=1&pageSize=100";
  const next=sandbox+"/orders/v2/ordersBulk?businessDate=20261201&page=2&pageSize=100";
  it("extracts only a validated next query from the provider Link header",()=>{
    const header="<"+sandbox+"/orders/v2/ordersBulk?businessDate=20261201&page=1&pageSize=100>; rel=\"first\", <"+next+">; rel=\"next\", <"+sandbox+"/orders/v2/ordersBulk?businessDate=20261201&page=100&pageSize=100>; rel=\"last\"";
    expect(toastNextPageQuery(header,sandbox,current)).toEqual({
      businessDate:"20261201",page:"2",pageSize:"100",
    });
  });
  it("treats a full final page without rel=next as terminal",()=>{
    const header="<"+sandbox+"/orders/v2/ordersBulk?businessDate=20261201&page=1&pageSize=100>; rel=\"self\"";
    expect(toastNextPageQuery(header,sandbox,current)).toBeNull();
  });
  it.each([
    "<https://evil.example/orders/v2/ordersBulk?businessDate=20261201&page=2&pageSize=100>; rel=\"next\"",
    "<"+sandbox+"/orders/v2/orders/other?businessDate=20261201&page=2&pageSize=100>; rel=\"next\"",
    "<"+sandbox+"/orders/v2/ordersBulk?businessDate=20261202&page=2&pageSize=100>; rel=\"next\"",
    "<"+sandbox+"/orders/v2/ordersBulk?businessDate=20261201&page=3&pageSize=100>; rel=\"next\"",
  ])("rejects unsafe or altered continuation links",header=>{
    expect(()=>toastNextPageQuery(header,sandbox,current)).toThrow(ToastApiError);
  });
});
function fakeDB(onCredentialRead?:(read:number)=>Record<string,unknown>|undefined){
  const row={api_origin:"https://ws-api.toasttab.com",client_id:"test-id",
    client_secret_enc:encryptToken("test-secret"),
    configuration_version:1,scopes_available:{labor:true},
    state:"connected",retry_after:null as string|null,
    bearer_token_enc:null as string|null,bearer_expires_at:null as string|null};
  let logins=0;let responses=0;let credentialReads=0;
  const thenable=(data:unknown)=>({maybeSingle:async()=>({data,error:null}),
    then:(ok:(v:unknown)=>unknown)=>Promise.resolve({data,error:null}).then(ok)});
  const db={
    from:(table:string)=>({
      select:()=>({eq:()=>({neq:()=>{
        Object.assign(row,onCredentialRead?.(++credentialReads));
        return thenable({...row});
      },eq:()=>thenable({verified_at:"2026-10-12T00:00:00Z"})})}),
      update:(value:Record<string,unknown>)=>{
        let matches=table==="toast_api_credentials";
        const query={
          eq(column:string,expected:unknown){
            if(column!=="business_id")matches&&=row[column as keyof typeof row]===expected;
            return query;
          },
          neq(column:string,expected:unknown){
            matches&&=row[column as keyof typeof row]!==expected;
            return query;
          },
          select:()=>query,
          maybeSingle:async()=>({data:matches?Object.assign(row,value):null,error:null}),
          then:(resolve:(result:{error:null})=>unknown)=>query.maybeSingle().then(resolve),
        };
        return query;
      },
    }),
    rpc:async(name:string,args:Record<string,unknown>)=>{
      if(name==="toast_claim_auth_lease")return {data:"00000000-0000-4000-8000-000000000004",error:null};
      if(name==="toast_commit_auth_token"){
        row.bearer_token_enc=args.p_ciphertext as string;
        row.bearer_expires_at=args.p_expires_at as string;
        return {data:true,error:null};
      }
      return {data:null,error:null};
    },
  } as unknown as SupabaseClient;
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>{
    if(url.includes("/authentication/")){logins++;return new Response(JSON.stringify({token:{accessToken:"access",expiresIn:3600}}),{status:200});}
    responses++;return new Response(JSON.stringify([{guid:"x"}]),{status:200});
  }));
  return {db,credentials:row,counts:()=>({logins,responses})};
}
describe("Toast token cache and read-only client",()=>{
  const restaurant="00000000-0000-4000-8000-000000000012";
  const path="/labor/v1/employees";
  const schema=z.array(z.unknown());
  function replacementCredentials(){
    return {
      api_origin:sandbox,client_id:"replacement-client",configuration_version:2,
      bearer_token_enc:encryptToken("synthetic-sandbox-bearer"),
      bearer_expires_at:new Date(Date.now()+3600_000).toISOString(),
    };
  }
  it("stops a live read when the Toast connection rotates before bearer acquisition",async()=>{
    const {db}=fakeDB(read=>read===2?replacementCredentials():undefined);
    const client=createToastClient(db,"00000000-0000-4000-8000-000000000011");
    await expect(client.request(path,restaurant,schema,{pinCredential:true}))
      .rejects.toMatchObject({category:"authorization_changed"});
    expect(fetch).not.toHaveBeenCalled();
    await expect(client.request(path,restaurant,schema,{pinCredential:true})).resolves.toEqual([{guid:"x"}]);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(sandbox+path,expect.objectContaining({
      headers:expect.objectContaining({Authorization:"Bearer synthetic-sandbox-bearer"}),
    }));
  });
  it("stops a live read when the connection rotates during a vendor rejection",async()=>{
    const {db,credentials}=fakeDB(read=>read===1?{
      bearer_token_enc:encryptToken("synthetic-original-bearer"),
      bearer_expires_at:new Date(Date.now()+3600_000).toISOString(),
    }:undefined);
    vi.mocked(fetch).mockImplementationOnce(async()=>{
      Object.assign(credentials,replacementCredentials());
      return new Response(null,{status:401});
    });
    const client=createToastClient(db,"00000000-0000-4000-8000-000000000021");
    await expect(client.request(path,restaurant,schema,{pinCredential:true}))
      .rejects.toMatchObject({category:"authorization_changed"});
    expect(fetch).toHaveBeenCalledExactlyOnceWith("https://ws-api.toasttab.com"+path,expect.objectContaining({
      headers:expect.objectContaining({Authorization:"Bearer synthetic-original-bearer"}),
    }));
  });
  it.each(["login","read"] as const)("keeps a stale %s rate limit off a replacement connection",async(operation)=>{
    const {db,credentials}=fakeDB(read=>read===1&&operation==="read"?{
      bearer_token_enc:encryptToken("synthetic-original-bearer"),
      bearer_expires_at:new Date(Date.now()+3600_000).toISOString(),
    }:undefined);
    vi.mocked(fetch).mockImplementationOnce(async()=>{
      Object.assign(credentials,replacementCredentials());
      return new Response(null,{status:429,headers:{"Retry-After":"120"}});
    });
    const client=createToastClient(db,"00000000-0000-4000-8000-000000000031");
    const error=await client.request(path,restaurant,schema,{pinCredential:true}).catch(cause=>cause);
    expect(credentials.retry_after).toBeNull();
    expect(error).toMatchObject({category:"authorization_changed"});
    await expect(client.request(path,restaurant,schema,{pinCredential:true})).resolves.toEqual([{guid:"x"}]);
    expect(fetch).toHaveBeenLastCalledWith(sandbox+path,expect.objectContaining({
      headers:expect.objectContaining({Authorization:"Bearer synthetic-sandbox-bearer"}),
    }));
  });
  it("keeps the vendor cooldown on the live connection that was rate limited",async()=>{
    const {db,credentials}=fakeDB();
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null,{status:429,headers:{"Retry-After":"120"}}));
    const client=createToastClient(db,"00000000-0000-4000-8000-000000000041");
    await expect(client.request(path,restaurant,schema,{pinCredential:true})).rejects.toMatchObject({
      category:"rate_limited",retryAt:expect.any(String),
    });
    expect(Date.parse(credentials.retry_after!)).toBeGreaterThan(Date.now());
    await expect(client.request(path,restaurant,schema,{pinCredential:true})).rejects.toMatchObject({
      category:"rate_limited",retryAt:credentials.retry_after,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it("retains the final vendor cooldown when every allowed read attempt is rate limited",async()=>{
    vi.useFakeTimers();
    try {
      const {db,credentials}=fakeDB(read=>read===1?{
        bearer_token_enc:encryptToken("synthetic-original-bearer"),
        bearer_expires_at:new Date(Date.now()+3600_000).toISOString(),
      }:undefined);
      let reads=0;
      let finalRetryAt:string|undefined;
      vi.mocked(fetch).mockImplementation(async()=>{
        const last=++reads===5;
        if(last)finalRetryAt=new Date(Date.now()+9_000).toISOString();
        return new Response(null,{status:429,headers:{"Retry-After":last?"9":"1"}});
      });
      const client=createToastClient(db,"00000000-0000-4000-8000-000000000042");
      const onResponse=vi.fn();
      const result=client.request(path,restaurant,schema,{pinCredential:true,onResponse}).catch(error=>error);
      await vi.runAllTimersAsync();
      expect(reads).toBe(5);
      expect(await result).toMatchObject({category:"rate_limited",status:429,retryAt:finalRetryAt});
      expect(credentials.retry_after).toBe(finalRetryAt);
      expect(Date.parse(finalRetryAt!)).toBeGreaterThan(Date.now());
      await expect(client.request(path,restaurant,schema,{pinCredential:true})).rejects.toMatchObject({
        category:"rate_limited",status:429,retryAt:finalRetryAt,
      });
      expect(reads).toBe(5);
      expect(onResponse).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });
  it("surfaces Toast's 409 page-token invalidation without silently mixing pages",async()=>{
    const {db}=fakeDB();
    let pageCalls=0;
    vi.mocked(fetch).mockImplementation(async(input:string|URL|Request)=>{
      const url=typeof input==="string"?input:input instanceof Request?input.url:input.href;
      if(url.includes("/authentication/"))
        return Response.json({token:{accessToken:"access",expiresIn:3600}});
      pageCalls++;
      return Response.json({message:"Configuration changed"},{status:409});
    });
    const client=createToastClient(db,"00000000-0000-4000-8000-000000000051");
    await expect(client.request("/config/v2/menuItems",restaurant,z.unknown(),{
      pinCredential:true,paginationMode:"page-token",
    })).rejects.toMatchObject({category:"pagination_invalidated",status:409});
    expect(pageCalls).toBe(1);
  });
  it("detects rotated credentials and a revoked resource scope without provider traffic",async()=>{
    const {db,credentials,counts}=fakeDB();
    const client=createToastClient(db,"00000000-0000-4000-8000-000000000001");
    const guid="00000000-0000-4000-8000-000000000002";
    const first=await client.assertSourceAccess(guid,"labor");
    credentials.configuration_version++;
    expect(await client.assertSourceAccess(guid,"labor")).not.toBe(first);
    credentials.scopes_available.labor=false;
    await expect(client.assertSourceAccess(guid,"labor"))
      .rejects.toMatchObject({category:"missing_permissions",status:403});
    expect(counts()).toEqual({logins:0,responses:0});
  });
  it("authenticates once and reuses encrypted persisted token for subsequent reads",async()=>{
    const {db,counts}=fakeDB();
    const client=createToastClient(db,"00000000-0000-4000-8000-000000000001");
    const guid="00000000-0000-4000-8000-000000000002";
    await client.request("/labor/v1/employees",guid,z.array(z.unknown()),{allowUnverified:true});
    await client.request("/labor/v1/employees",guid,z.array(z.unknown()),{allowUnverified:true});
    expect(counts()).toEqual({logins:1,responses:2});
  });

  it("distinguishes a rejected query from a Toast outage",async()=>{
    const {db}=fakeDB();
    vi.stubGlobal("fetch",vi.fn(async(url:string)=>
      url.includes("/authentication/")
        ?new Response(JSON.stringify({token:{accessToken:"access",expiresIn:3600}}),{status:200})
        :new Response(null,{status:400})));
    const client=createToastClient(db,"00000000-0000-4000-8000-000000000001");
    await expect(client.request("/labor/v1/shifts",
      "00000000-0000-4000-8000-000000000002",z.array(z.unknown()),{allowUnverified:true}))
      .rejects.toMatchObject({category:"invalid_request",status:400});
  });
  it("does not turn an empty 204 stock response into a zero-inventory fact",async()=>{
    const {db}=fakeDB();
    vi.stubGlobal("fetch",vi.fn(async(url:string)=>
      url.includes("/authentication/")
        ?new Response(JSON.stringify({token:{accessToken:"access",expiresIn:3600}}),{status:200})
        :new Response(null,{status:204})));
    const client=createToastClient(db,"00000000-0000-4000-8000-000000000001");
    await expect(client.request("/stock/v1/inventory",
      "00000000-0000-4000-8000-000000000002",z.array(z.unknown()),{allowUnverified:true}))
      .rejects.toMatchObject({category:"unavailable",status:204});
  });
});
