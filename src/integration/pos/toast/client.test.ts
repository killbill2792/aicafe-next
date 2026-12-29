import {describe,expect,it,vi,beforeEach,afterEach} from "vitest";
vi.mock("server-only",()=>({}));
/** The shared Runtime Cache, as every instance sees it: values, TTLs and tag expiry. */
const shared=vi.hoisted(()=>{
  const entries=new Map<string,{value:unknown;tags:string[];expires:number}>();
  const cache={
    get:async(key:string)=>{const e=entries.get(key);return e&&e.expires>Date.now()?e.value:null;},
    set:async(key:string,value:unknown,options?:{ttl?:number;tags?:string[]})=>{
      entries.set(key,{value,tags:options?.tags??[],expires:Date.now()+(options?.ttl??86400)*1000});},
    expireTag:async(tag:string|string[])=>{
      const tags=Array.isArray(tag)?tag:[tag];
      for(const [key,e] of entries)if(e.tags.some(t=>tags.includes(t)))entries.delete(key);},
  };
  return {entries,cache};
});
vi.mock("@vercel/functions",()=>({getCache:()=>shared.cache}));
import {trustedToastOrigin,ToastApiError,createToastClient,toastNextPageQuery,reconcileSavedToastConnections} from "./client";
import {encryptToken} from "../security/tokenCrypto";
import type {SupabaseClient} from "@supabase/supabase-js";
import {z} from "zod";
const key=Buffer.alloc(32,7).toString("base64");
const sandbox="https://ws-sandbox-api.toasttab.com";
beforeEach(()=>{
  vi.stubEnv("TOKEN_ENCRYPTION_KEY",key);
  vi.stubEnv("TOAST_ALLOWED_API_HOSTS","ws-api.toasttab.com,"+new URL(sandbox).hostname);
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();shared.entries.clear();});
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
const verifiedLocations=["00000000-0000-4000-8000-000000000002","00000000-0000-4000-8000-000000000012"];
function fakeDB(onCredentialRead?:(read:number)=>Record<string,unknown>|undefined,businessId="00000000-0000-4000-8000-000000000001"){
  const row={api_origin:"https://ws-api.toasttab.com",client_id:"test-id",
    client_secret_enc:encryptToken("test-secret"),
    configuration_version:1,scopes_available:{labor:true},
    state:"connected",retry_after:null as string|null,
    bearer_token_enc:null as string|null,bearer_expires_at:null as string|null};
  const locations=verifiedLocations.map(restaurant_guid=>({restaurant_guid,verified_at:"2026-10-12T00:00:00Z",
    toast_time_zone:"America/Los_Angeles",closeout_hour:4}));
  let logins=0;let responses=0;let credentialReads=0;let tableReads=0;let deleted=false;
  let hold:Promise<void>=Promise.resolve();
  const selected:string[]=[];
  const thenable=(data:unknown)=>({maybeSingle:async()=>({data,error:null}),
    then:(ok:(v:unknown)=>unknown)=>Promise.resolve({data,error:null}).then(ok)});
  const credential=()=>{
    Object.assign(row,onCredentialRead?.(++credentialReads));
    return deleted||row.state==="disconnected"?null:{...row,scopes_available:{...row.scopes_available}};
  };
  const db={
    from:(table:string)=>({
      select:(columns:string)=>{
        tableReads++;
        selected.push(table+":"+columns);
        const all=table==="toast_api_credentials"
          ?(deleted?[]:[{business_id:businessId,...row}]):locations.map(l=>({business_id:businessId,...l}));
        return {...thenable(all),
          eq:()=>table==="toast_api_credentials"?{neq:()=>{
            // The row as it is when the read starts, delivered when the read is let go.
            const data=credential(),gate=hold;
            return {maybeSingle:async()=>{await gate;return {data,error:null};}};
          }}
            :thenable(locations.map(l=>({...l})))};
      },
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
  return {db,credentials:row,locations,selected,remove:()=>{deleted=true;},
    holdReads:()=>{let release!:()=>void;hold=new Promise<void>(resolve=>{release=resolve;});return ()=>{hold=Promise.resolve();release();};},
    counts:()=>({logins,responses}),tableReads:()=>tableReads};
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
  it("tells a fault in AI Cafe's own database from an answer by Toast",async()=>{
    const {db,counts}=fakeDB();
    const failing=vi.spyOn(db,"from").mockImplementation((()=>({select:()=>{
      const read={data:null,error:{message:"exceeded quota"}},query={eq:()=>query,neq:()=>query,maybeSingle:async()=>read,then:(ok:(v:unknown)=>unknown)=>Promise.resolve(read).then(ok)};
      return query;
    }})) as never);
    const client=createToastClient(db,"00000000-0000-4000-8000-000000000011");
    await expect(client.verifiedLocations()).rejects.toMatchObject({category:"saved_connection_unavailable"});
    await expect(client.request(path,restaurant,schema,{pinCredential:true})).rejects.toMatchObject({category:"saved_connection_unavailable"});
    expect(counts()).toEqual({logins:0,responses:0});
    // Toast itself refusing or failing is still named as Toast's.
    failing.mockRestore();
    vi.stubGlobal("fetch",vi.fn(async()=>new Response("{}",{status:403})));
    await expect(client.request(path,restaurant,schema,{pinCredential:true})).rejects.toMatchObject({category:"missing_permissions"});
  });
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
    await reconcileSavedToastConnections(db); // the lifecycle check's first look
    const client=createToastClient(db,"00000000-0000-4000-8000-000000000001");
    const guid="00000000-0000-4000-8000-000000000002";
    const first=await client.assertSourceAccess(guid,"labor");
    credentials.configuration_version++;
    // Every instance keeps the saved connection until the lifecycle check expires it.
    expect(await client.assertSourceAccess(guid,"labor")).toBe(first);
    expect(await reconcileSavedToastConnections(db)).toEqual(["00000000-0000-4000-8000-000000000001"]);
    expect(await client.assertSourceAccess(guid,"labor")).not.toBe(first);
    credentials.scopes_available.labor=false;
    await reconcileSavedToastConnections(db);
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

describe("saved Toast connection in the shared Runtime Cache",()=>{
  const cafe="00000000-0000-4000-8000-000000000001";
  const guid="00000000-0000-4000-8000-000000000002";
  const schema=z.array(z.unknown());
  it("reads Supabase once and serves later reads and checks from the saved connection",async()=>{
    const {db,counts,tableReads}=fakeDB();
    const client=createToastClient(db,cafe);
    await client.request("/labor/v1/employees",guid,schema,{pinCredential:true});
    const afterFirst=tableReads();
    for(let i=0;i<5;i++){
      const before=await client.assertSourceAccess(guid,"labor");
      await client.request("/labor/v1/employees",guid,schema,{pinCredential:true});
      expect(await client.assertSourceAccess(guid,"labor")).toBe(before);
    }
    // A second instance shares the same saved connection.
    await createToastClient(db,cafe).request("/labor/v1/employees",guid,schema,{pinCredential:true});
    expect(tableReads()).toBe(afterFirst);
    expect(counts()).toEqual({logins:1,responses:7});
    // Only ciphertext is saved: no client secret or bearer token in clear.
    const stored=JSON.stringify([...shared.entries.values()].map(e=>e.value));
    expect(stored).not.toContain("test-secret");
    expect(stored).not.toContain("\"access\"");
  });
  it("stops every instance after a disconnect at the next lifecycle check",async()=>{
    const {db,credentials}=fakeDB();
    await reconcileSavedToastConnections(db);
    const one=createToastClient(db,cafe),two=createToastClient(db,cafe);
    await one.request("/labor/v1/employees",guid,schema,{pinCredential:true});
    credentials.state="disconnected";
    expect(await reconcileSavedToastConnections(db)).toEqual([cafe]);
    for(const client of [one,two]){
      await expect(client.assertSourceAccess(guid,"labor")).rejects.toMatchObject({category:"not_configured"});
      await expect(client.request("/labor/v1/employees",guid,schema,{pinCredential:true}))
        .rejects.toMatchObject({category:"not_configured"});
      expect(await client.verifiedLocations()).toMatchObject({configuration:null});
    }
  });
  it("stops reads when a verified location is removed or the credential row is deleted",async()=>{
    const {db,locations,remove}=fakeDB();
    await reconcileSavedToastConnections(db);
    const client=createToastClient(db,cafe);
    await client.assertSourceAccess(guid);
    locations.splice(0,1);
    expect(await reconcileSavedToastConnections(db)).toEqual([cafe]);
    await expect(client.assertSourceAccess(guid)).rejects.toMatchObject({category:"unauthorized_location"});
    await client.assertSourceAccess(verifiedLocations[1]!);
    remove();
    locations.splice(0);
    expect(await reconcileSavedToastConnections(db)).toEqual([cafe]);
    await expect(client.assertSourceAccess(verifiedLocations[1]!)).rejects.toMatchObject({category:"unauthorized_location"});
  });
  it("keeps the saved connection when only the token or a cooldown changes",async()=>{
    vi.useFakeTimers({toFake:["Date"]});
    try {
      // Its own café: the per-location request spacing remembers times from this moved clock.
      const own="00000000-0000-4000-8000-000000000061";
      const {db,credentials,tableReads}=fakeDB(undefined,own);
      await reconcileSavedToastConnections(db);
      vi.setSystemTime(Date.now()+60_000);
      await reconcileSavedToastConnections(db);
      const client=createToastClient(db,own);
      await client.request("/labor/v1/employees",guid,schema,{pinCredential:true});
      credentials.bearer_token_enc=encryptToken("other-bearer");
      credentials.bearer_expires_at=new Date(Date.now()+7200_000).toISOString();
      vi.setSystemTime(Date.now()+60_000);
      expect(await reconcileSavedToastConnections(db)).toEqual([]);
      const reads=tableReads();
      await client.assertSourceAccess(guid,"labor");
      expect(tableReads()).toBe(reads);
    } finally { vi.useRealTimers(); }
  });
  it("forgets the saved connection everywhere when Toast refuses the client",async()=>{
    const {db}=fakeDB();
    const client=createToastClient(db,cafe);
    await client.assertSourceAccess(guid);
    expect(shared.entries.size).toBeGreaterThan(0);
    vi.mocked(fetch).mockResolvedValueOnce(new Response(null,{status:401}));
    await expect(client.request("/labor/v1/employees",guid,schema,{pinCredential:true}))
      .rejects.toMatchObject({category:"authentication"});
    expect([...shared.entries.keys()].some(key=>key.startsWith("toast-connection-v1:"))).toBe(false);
  });
  it("forgets the saved connection everywhere when Toast still refuses a resource after a new token",async()=>{
    for(const status of [401,403]){
      shared.entries.clear();
      const {db}=fakeDB();
      const client=createToastClient(db,cafe);
      await client.request("/labor/v1/employees",guid,schema,{pinCredential:true});
      vi.mocked(fetch).mockResolvedValueOnce(new Response(null,{status})).mockResolvedValueOnce(new Response(null,{status}));
      await expect(client.request("/labor/v1/employees",guid,schema,{pinCredential:true})).rejects.toBeInstanceOf(ToastApiError);
      expect([...shared.entries.keys()].some(key=>key.startsWith("toast-connection-v1:"))).toBe(false);
    }
  });
  it("expires a changed café in every region, though the check's own region holds no saved copy",async()=>{
    const {db,credentials,locations,remove}=fakeDB();
    // The lifecycle check runs in another region: its own entries, the shared global tag expiry.
    const regional=new Map<string,unknown>();
    const check={get:async(key:string)=>regional.get(key)??null,
      set:async(key:string,value:unknown)=>{regional.set(key,value);},expireTag:shared.cache.expireTag};
    // Without a record of a previous run, every café is expired.
    expect(await reconcileSavedToastConnections(db,check)).toEqual([cafe]);
    const client=createToastClient(db,cafe);
    await client.assertSourceAccess(guid,"labor");
    expect(await reconcileSavedToastConnections(db,check)).toEqual([]);
    credentials.state="disconnected";
    expect(await reconcileSavedToastConnections(db,check)).toEqual([cafe]);
    await expect(client.assertSourceAccess(guid,"labor")).rejects.toMatchObject({category:"not_configured"});
    credentials.state="connected";
    expect(await reconcileSavedToastConnections(db,check)).toEqual([cafe]);
    await client.assertSourceAccess(guid,"labor");
    // Deleted rows: the café is known only from the previous run.
    remove();
    locations.splice(0);
    expect(await reconcileSavedToastConnections(db,check)).toEqual([cafe]);
    expect(await reconcileSavedToastConnections(db,check)).toEqual([]);
    await expect(client.assertSourceAccess(guid,"labor")).rejects.toMatchObject({category:"unauthorized_location"});
  });
  it("does not let a read that started before a disconnect restore the connection",async()=>{
    vi.useFakeTimers({toFake:["Date"]});
    try {
      const {db,credentials,holdReads}=fakeDB();
      await reconcileSavedToastConnections(db);
      vi.setSystemTime(Date.now()+60_000);
      await reconcileSavedToastConnections(db);
      const client=createToastClient(db,cafe);
      // The read sees the connected row, and is still on its way when the owner disconnects.
      const release=holdReads();
      const late=client.assertSourceAccess(guid,"labor");
      await new Promise(resolve=>setImmediate(resolve));
      credentials.state="disconnected";
      vi.setSystemTime(Date.now()+60_000);
      expect(await reconcileSavedToastConnections(db)).toEqual([cafe]);
      release();
      await late; // the read itself answered from the row it saw before the disconnect
      // The next check, a minute later, expires what that late read saved.
      vi.setSystemTime(Date.now()+60_000);
      expect(await reconcileSavedToastConnections(db)).toEqual([]);
      await expect(client.assertSourceAccess(guid,"labor")).rejects.toMatchObject({category:"not_configured"});
    } finally { vi.useRealTimers(); }
  });
  it("does not save a connection whose Supabase read was slow",async()=>{
    const {db,tableReads}=fakeDB();
    const client=createToastClient(db,cafe);
    const now=performance.now();
    const clock=vi.spyOn(performance,"now").mockReturnValueOnce(now).mockReturnValue(now+25_000);
    try { await client.assertSourceAccess(guid,"labor"); } finally { clock.mockRestore(); }
    const reads=tableReads();
    await client.assertSourceAccess(guid,"labor");
    expect(tableReads()).toBe(reads+2);
  });
  it("lets the lifecycle check read only the columns that grant access",async()=>{
    const {db,selected}=fakeDB();
    await reconcileSavedToastConnections(db);
    const read=selected.find(entry=>entry.startsWith("toast_api_credentials:"))!;
    expect(read).toContain("client_secret_enc");
    expect(read).toContain("configuration_version");
    for(const column of ["bearer_token_enc","bearer_expires_at","retry_after"])expect(read).not.toContain(column);
  });
  it("shares a Toast rate-limit block with every instance without asking Supabase on each read",async()=>{
    const {db}=fakeDB();
    const rpc=vi.spyOn(db,"rpc");
    const client=createToastClient(db,cafe);
    await client.request("/labor/v1/employees",guid,schema,{pinCredential:true});
    expect(rpc.mock.calls.map(([name])=>name)).not.toContain("toast_claim_client_budget");
    vi.mocked(fetch).mockResolvedValueOnce(new Response(JSON.stringify([]),{status:200,
      headers:{"x-toast-ratelimit-remaining":"1","retry-after":"30"}}));
    await client.request("/labor/v1/employees",guid,schema,{pinCredential:true});
    expect(rpc).toHaveBeenCalledWith("toast_claim_client_budget",expect.objectContaining({p_block_until:expect.any(String)}));
    const calls=vi.mocked(fetch).mock.calls.length;
    await expect(createToastClient(db,cafe).request("/labor/v1/employees",guid,schema,{pinCredential:true}))
      .rejects.toMatchObject({category:"rate_limited",status:429});
    expect(vi.mocked(fetch).mock.calls.length).toBe(calls);
  });
});
