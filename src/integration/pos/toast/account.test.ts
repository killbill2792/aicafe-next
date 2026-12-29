import {afterEach,beforeEach,expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
import type {SupabaseClient} from "@supabase/supabase-js";
import {decryptToken,encryptToken} from "../security/tokenCrypto";
import {toastAccount,toastSignInOrigin} from "./account.server";
import {createToastClient} from "./client";

const cafe="00000000-0000-4000-8000-000000000001", place="00000000-0000-4000-8000-0000000000a1", guid="00000000-0000-4000-8000-000000000002";
const origin="https://ws-api.toasttab.com";
type Row=Record<string,unknown>;
beforeEach(()=>{ vi.stubEnv("TOKEN_ENCRYPTION_KEY",Buffer.alloc(32,7).toString("base64")); vi.stubEnv("TOAST_ALLOWED_API_HOSTS","ws-api.toasttab.com"); });
afterEach(()=>{ vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

/** The café's three tables with the database's own save function, and Toast as its documentation describes it: a login that
 * knows one client, and a location only that client opens. */
function fixture({connected=true,places=[{id:place,name:"Main Street"}]}={}) {
  const tables:Record<string,Row[]>={
    toast_api_credentials:connected?[{business_id:cafe,api_origin:origin,client_id:"old-id",client_secret_enc:encryptToken("old-secret"),state:"verified",
      configuration_version:1,scopes_available:{labor:false},bearer_token_enc:null,bearer_expires_at:null,retry_after:null}]:[],
    toast_location_mappings:connected?[{business_id:cafe,location_id:place,restaurant_guid:guid,verified_at:"2026-12-01T00:00:00Z",toast_time_zone:"America/Los_Angeles",closeout_hour:4}]:[],
    locations:places.map(row=>({business_id:cafe,...row})),
  };
  const state={down:false,toast:"up" as "up"|"down",accepts:{"old-id":"old-secret","new-id":"new-secret"} as Record<string,string>,history:false};
  const from=(table:string)=>{
    const tests:((row:Row)=>boolean)[]=[]; let change:Row|undefined, added:Row|undefined, columns:string[]|undefined;
    const chosen=(row:Row)=>columns?Object.fromEntries(columns.map(column=>[column,row[column]])):{...row};
    const run=()=>{
      if(state.down)return {data:null,error:{message:"connection refused"}};
      if(added){ const row={id:"00000000-0000-4000-8000-0000000000b1",...added}; tables[table].push(row); return {data:[chosen(row)],error:null}; }
      const rows=tables[table].filter(row=>tests.every(test=>test(row)));
      if(change)for(const row of rows)Object.assign(row,change);
      return {data:rows.map(chosen),error:null};
    };
    const one=async()=>{ const {data,error}=run(); return {data:data?.[0]??null,error}; };
    const query={select:(list:string)=>{columns=list.split(",");return query;},order:()=>query,update:(value:Row)=>{change=value;return query;},insert:(value:Row)=>{added=value;return query;},
      eq:(column:string,value:unknown)=>{tests.push(row=>row[column]===value);return query;},neq:(column:string,value:unknown)=>{tests.push(row=>row[column]!==value);return query;},
      maybeSingle:one,single:one,then:(ok:(value:unknown)=>unknown)=>Promise.resolve(run()).then(ok)};
    return query;
  };
  const rpc=vi.fn(async(name:string,args:Row)=>{
    const [credential]=tables.toast_api_credentials;
    if(name==="toast_claim_auth_lease")return {data:"lease",error:null};
    if(name==="toast_commit_auth_token"){ Object.assign(credential,{bearer_token_enc:args.p_ciphertext,bearer_expires_at:args.p_expires_at}); return {data:true,error:null}; }
    if(name==="toast_save_configuration"){
      if(state.history)return {data:null,error:{message:"location has dependent Toast facts: archive with explicit review"}};
      const next={api_origin:args.p_origin,client_id:args.p_client_id,client_secret_enc:args.p_secret_enc,state:"configured",bearer_token_enc:null,bearer_expires_at:null,retry_after:null};
      if(credential)Object.assign(credential,next,{configuration_version:Number(credential.configuration_version)+1});
      else tables.toast_api_credentials.push({business_id:cafe,configuration_version:1,scopes_available:{},...next});
      tables.toast_location_mappings=(args.p_mappings as Row[]).map(mapping=>({business_id:cafe,verified_at:null,toast_time_zone:null,closeout_hour:null,...mapping}));
    }
    return {data:null,error:null};
  });
  const calls=vi.fn(async(url:string,init?:RequestInit)=>{
    if(state.toast==="down")throw new TypeError("fetch failed");
    if(url.endsWith("/authentication/login")){
      const {clientId,clientSecret}=JSON.parse(String(init?.body));
      return state.accepts[clientId]===clientSecret?Response.json({token:{accessToken:"for-"+clientId,expiresIn:3600}}):new Response(null,{status:401});
    }
    const known=String(new Headers(init?.headers).get("authorization")).startsWith("Bearer for-")&&url.endsWith("/"+guid);
    return known?Response.json({guid,general:{name:"Harbor Quay",timeZone:"America/Los_Angeles",closeoutHour:4}}):new Response(null,{status:403});
  });
  vi.stubGlobal("fetch",calls);
  const db={from,rpc} as unknown as SupabaseClient, kept=new Map<string,unknown>();
  const cache={get:async(key:string)=>kept.get(key)??null,set:async(key:string,value:unknown)=>{kept.set(key,value);},expireTag:async()=>{kept.clear();}};
  return {tables,state,rpc,calls,forget:()=>kept.clear(),account:toastAccount(db,cafe,origin,cache),reads:()=>createToastClient(db,cafe,cache).assertSourceAccess(guid,"labor")};
}
const keys=(more={})=>({action:"connect" as const,clientId:"new-id",clientSecret:"new-secret",locations:[{id:place,restaurantId:guid.toUpperCase()}],...more});
const places=[{id:place,name:"Main Street"}];
/** The owner still has access when the change is written. */
const allowed=<T>(write:()=>Promise<T>)=>write();

it("says what Toast answers now: connected, refused, or not reached, which is never called disconnected",async()=>{
  const {account,state,tables,forget}=fixture();
  expect(await account.status()).toEqual({state:"connected",locations:places});
  // The client tries again for some seconds first. The clock starts a minute back, since the client spaces its requests by it.
  state.toast="down"; vi.useFakeTimers(); vi.setSystemTime(Date.now()-60_000);
  try {
    const asked=account.status();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await asked).toEqual({state:"unreachable",locations:places});
  } finally { vi.useRealTimers(); }
  state.toast="up"; state.down=true;
  expect(await account.status()).toEqual({state:"unreachable"});
  state.down=false; state.accepts={}; tables.toast_api_credentials[0].bearer_token_enc=null; forget();
  expect(await account.status()).toEqual({state:"needs-reconnect",locations:places});
});

it("shows a café that never connected Toast, such as one on Square, as not connected",async()=>{
  const {account,calls}=fixture({connected:false});
  expect(await account.status()).toEqual({state:"disconnected",locations:places,saved:false});
  expect(calls).not.toHaveBeenCalled();
});

it("ends every read on a disconnect, and connects again with the kept keys after asking Toast",async()=>{
  const {account,tables,reads,state}=fixture();
  await account.status();
  await reads().catch(()=>{});
  expect(await account.disconnect(allowed)).toEqual({state:"disconnected",locations:places,saved:true});
  expect(tables.toast_api_credentials[0]).toMatchObject({state:"disconnected",bearer_token_enc:null});
  await expect(reads()).rejects.toMatchObject({category:"not_configured"});
  // Twice is the same as once.
  expect(await account.disconnect(allowed)).toMatchObject({state:"disconnected",saved:true});
  // Toast has since dropped the keys: nothing is switched back on.
  state.accepts={};
  await expect(account.connect({action:"reconnect"},allowed)).rejects.toThrow("Toast no longer accepts the saved keys");
  expect(tables.toast_api_credentials[0].state).toBe("disconnected");
  state.accepts={"old-id":"old-secret"};
  expect(await account.connect({action:"reconnect"},allowed)).toEqual({state:"connected",locations:places});
  expect(await account.status()).toMatchObject({state:"connected"});
});

it("takes new keys only after Toast accepts them for the café's own location, and keeps the secret encrypted",async()=>{
  const {account,tables,rpc,reads}=fixture();
  await expect(account.connect(keys(),allowed)).rejects.toThrow("already connected");
  await account.disconnect(allowed);
  const before=JSON.stringify(tables);
  for(const [input,message] of [[keys({clientSecret:"typo"}),"didn't accept this client ID"],[keys({locations:[{id:place,restaurantId:cafe}]}),"don't open this location"],
    [keys({locations:[{id:cafe,restaurantId:guid}]}),"Choose which"]] as const){
    await expect(account.connect(input,allowed)).rejects.toThrow(message);
    // The old keys are still there to connect again with.
    expect(JSON.stringify(tables)).toBe(before);
  }
  expect(rpc.mock.calls.filter(([name])=>name==="toast_save_configuration")).toEqual([]);
  expect(await account.connect(keys(),allowed)).toEqual({state:"connected",locations:places});
  const [credential]=tables.toast_api_credentials;
  // What the old keys were not allowed to read says nothing about the new ones.
  expect(credential).toMatchObject({client_id:"new-id",state:"verified",scopes_available:{}});
  expect(credential.client_secret_enc).not.toContain("new-secret");
  expect(decryptToken(String(credential.client_secret_enc))).toBe("new-secret");
  expect(tables.toast_location_mappings).toEqual([expect.objectContaining({restaurant_guid:guid,location_id:place,verified_at:expect.any(String),toast_time_zone:"America/Los_Angeles",closeout_hour:4})]);
  await expect(reads()).resolves.toEqual(expect.any(String));
});

it("names the location itself for a café that has none yet, and only once Toast has confirmed it",async()=>{
  const {account,tables}=fixture({connected:false,places:[]});
  await expect(account.connect(keys({clientSecret:"typo",locations:[{id:"",restaurantId:guid}]}),allowed)).rejects.toThrow();
  expect(tables.locations).toEqual([]);
  expect(await account.connect(keys({locations:[{id:"",restaurantId:guid}]}),allowed)).toMatchObject({state:"connected",locations:[{name:"Harbor Quay"}]});
  expect(tables.toast_location_mappings).toEqual([expect.objectContaining({location_id:tables.locations[0].id,restaurant_guid:guid})]);
});

it("changes nothing when Toast can't be reached or the café's history belongs to another Toast location",async()=>{
  const {account,state,tables}=fixture();
  await account.disconnect(allowed);
  state.toast="down";
  await expect(account.connect(keys(),allowed)).rejects.toThrow("could not be reached just now. Nothing changed");
  state.toast="up"; state.history=true;
  await expect(account.connect(keys(),allowed)).rejects.toThrow("history from another Toast location");
  expect(tables.toast_api_credentials[0]).toMatchObject({client_id:"old-id",state:"disconnected"});
  expect(toastSignInOrigin("ws-api.toasttab.com, ws-sandbox-api.toasttab.com")).toBe(origin);
});

it("writes nothing for a person whose access ended while Toast was being asked, not even a location",async()=>{
  const ended=async()=>{throw new Error("This account cannot access the owner workforce.");};
  const {account,tables}=fixture({connected:false,places:[]}), before=JSON.stringify(tables);
  await expect(account.connect(keys({locations:[{id:"",restaurantId:guid}]}),ended)).rejects.toThrow("cannot access");
  expect(JSON.stringify(tables)).toBe(before);
  const other=fixture(), kept=JSON.stringify(other.tables);
  await expect(other.account.disconnect(ended)).rejects.toThrow("cannot access");
  expect(JSON.stringify(other.tables)).toBe(kept);
});
