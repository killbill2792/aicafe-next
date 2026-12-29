import "server-only";
import {createHash} from "node:crypto";
import {z} from "zod";
import type {SupabaseClient} from "@supabase/supabase-js";
import {getCache} from "@vercel/functions";
import type {RuntimeCache} from "@vercel/functions";
import {decryptToken,encryptToken} from "../security/tokenCrypto";

/** `saved_connection_unavailable`: AI Cafe's own database did not answer. Every other one is about Toast or what was asked of it. */
export type ToastFailure = "invalid_request"|"invalid_host"|"authentication"|"authorization_changed"|"missing_permissions"|"missing_scope_or_location"|"unauthorized_location"|"rate_limited"|"timeout"|"unavailable"|"saved_connection_unavailable"|"invalid_response"|"pagination_invalidated"|"not_configured"|"too_many_payments";
export class ToastApiError extends Error {
  constructor(public readonly category:ToastFailure, public readonly status?:number, public readonly retryAt?:string, public readonly toastCode?:string, public readonly toastMessage?:string) {
    super("Toast request failed: "+category);
    this.name="ToastApiError";
  }
}
// Toast identifiers are RFC-4122-formatted UUIDs of more than one version.
export const GUID=z.uuid();
const tokenSchema=z.object({token:z.object({accessToken:z.string().min(1),expiresIn:z.number().positive()})});
const restaurantSchema=z.looseObject({guid:GUID,general:z.looseObject({timeZone:z.string().min(1),
  closeoutHour:z.number().int().min(0).max(12),
  name:z.string().nullish()})});
async function login(origin:string,clientId:string,clientSecret:string):Promise<Response> {
  try {
    return await fetch(origin+"/authentication/v1/authentication/login",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
      headers:{"Content-Type":"application/json"},
      body:JSON.stringify({clientId,clientSecret,userAccessType:"TOAST_MACHINE_CLIENT"}),
    });
  }catch {throw new ToastApiError("timeout");}
}
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
/** Toast requires a numeric timezone offset without the ISO colon; query-string
 * plus signs must be percent-encoded. The existing UTC-offset convention is safe. */
export function toToastTimestamp(date:Date,offsetMinutes=0):string {
 if(!Number.isFinite(date.getTime())||!Number.isInteger(offsetMinutes)||Math.abs(offsetMinutes)>14*60)
   throw new ToastApiError("invalid_response");
 const shifted=new Date(date.getTime()+offsetMinutes*60000);
 const hh=String(Math.floor(Math.abs(offsetMinutes)/60)).padStart(2,"0");
 const mm=String(Math.abs(offsetMinutes)%60).padStart(2,"0");
 return encodeURIComponent(shifted.toISOString().slice(0,-1)+(offsetMinutes<0?"-":"+")+hh+mm);
}
const lastRequestAt=new Map<string,number>();
async function throttle(bucket:string,gapMs:number,deadlineAt?:number) {
 const now=Date.now(),until=Math.max(now,lastRequestAt.get(bucket)??0)+gapMs;
 if(deadlineAt&&until>=deadlineAt)throw new ToastApiError("rate_limited",429,new Date(until).toISOString());
 lastRequestAt.set(bucket,until);
 if(until>now)await wait(until-now);
}

/** HTTPS, explicit operator-controlled hostnames, no redirects or arbitrary server-side URLs. */
export function trustedToastOrigin(input:string,allowed=process.env.TOAST_ALLOWED_API_HOSTS??""):string {
  let u:URL;
  try {u=new URL(input.includes("://")?input:"https://"+input);}catch {throw new ToastApiError("invalid_host");}
  const allow=allowed.split(",").map(v=>v.trim().toLowerCase()).filter(Boolean);
  if(u.protocol!=="https:"||u.username||u.password||u.port||u.pathname!=="/"||u.search||u.hash||
    !u.hostname.endsWith(".toasttab.com")||!allow.includes(u.hostname.toLowerCase()))
    throw new ToastApiError("invalid_host");
  return u.origin;
}
function failure(status:number,context:"authentication"|"restaurant"|"resource"="resource"):ToastApiError {
  if(status===400&&context==="resource")return new ToastApiError("invalid_request",status);
  if(status===401)return new ToastApiError("authentication",status);
  if(status===403)return new ToastApiError(context==="restaurant"?"unauthorized_location":"missing_permissions",status);
  if(status===429)return new ToastApiError("rate_limited",status);
  return new ToastApiError("unavailable",status);
}
export function toastRetryAt(response:Response,now=Date.now()):string {
  const raw=response.headers.get("retry-after");
  let ms=Number.NaN;
  if(raw&&/^\d+(?:\.\d+)?$/.test(raw))ms=now+Number(raw)*1000;
  else if(raw)ms=Date.parse(raw);
  const reset=response.headers.get("x-toast-ratelimit-reset");
  if(reset&&/^\d+(?:\.\d+)?$/.test(reset))ms=Math.max(ms||0,Number(reset)*1000);
  if(!Number.isFinite(ms)||ms<now)ms=now+1500;
  // Invalid enormous reset dates must not crash Date.toISOString or cause an early retry.
  if(ms>8640000000000000)throw new ToastApiError("invalid_response",429);
  return new Date(ms).toISOString();
}
export type ToastResponseMetadata = {
  status: number;
  nextPageToken: string | null;
  nextPageQuery: Record<string, string> | null;
};

/** Parse only Toast ordersBulk's provider-issued rel=next continuation.
 * Never return or follow a provider URL: retain query fields only after checking
 * the same trusted origin, exact endpoint path, unchanged filters and next page. */
export function toastNextPageQuery(
  linkHeader: string | null,
  origin: string,
  path: string,
): Record<string, string> | null {
  if (!linkHeader) return null;
  const current = new URL(path, origin);
  const entries = [...linkHeader.matchAll(/<([^<>]+)>\s*;\s*([^,]*)/g)];
  const nextLinks = entries.filter(([, , parameters]) => {
    const rel = parameters.match(/(?:^|;)\s*rel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;\s,]+))/i);
    return (rel?.[1] ?? rel?.[2] ?? rel?.[3] ?? "").toLowerCase().split(/\s+/).includes("next");
  });
  if (!entries.length && linkHeader.trim()) throw new ToastApiError("invalid_response");
  if (nextLinks.length > 1) throw new ToastApiError("invalid_response");
  if (!nextLinks.length) return null;

  let next: URL;
  try {
    next = new URL(nextLinks[0][1], origin);
  } catch {
    throw new ToastApiError("invalid_response");
  }
  if (next.origin !== origin || next.username || next.password || next.hash ||
      next.pathname !== current.pathname) throw new ToastApiError("invalid_response");

  const nextEntries = [...next.searchParams.entries()];
  const seen = new Set<string>();
  const allowed = new Set([...current.searchParams.keys(), "page", "pageSize"]);
  for (const [key] of nextEntries) {
    if (seen.has(key) || !allowed.has(key)) throw new ToastApiError("invalid_response");
    seen.add(key);
  }
  for (const [key, value] of current.searchParams.entries()) {
    if (key === "page" || key === "pageSize") continue;
    if (next.searchParams.getAll(key).length !== 1 || next.searchParams.get(key) !== value)
      throw new ToastApiError("invalid_response");
  }

  const currentPage = current.searchParams.get("page") ?? "1";
  const nextPage = next.searchParams.get("page");
  if (!/^\d+$/.test(currentPage) || !nextPage || !/^\d+$/.test(nextPage) ||
      !Number.isSafeInteger(Number(currentPage)) || !Number.isSafeInteger(Number(nextPage)) ||
      Number(nextPage) !== Number(currentPage) + 1) throw new ToastApiError("invalid_response");
  const currentPageSize = current.searchParams.get("pageSize");
  const nextPageSize = next.searchParams.get("pageSize");
  if ((currentPageSize !== null && nextPageSize !== currentPageSize) ||
      (nextPageSize !== null && (!/^\d+$/.test(nextPageSize) || Number(nextPageSize) < 1 || Number(nextPageSize) > 100)))
    throw new ToastApiError("invalid_response");

  return Object.fromEntries(nextEntries);
}

/** What Toast itself says about keys an owner gives, asked before anything of the café's connection changes:
 * whether it accepts them, and each location's own name, time zone and closing hour. */
export async function checkToastKeys(origin:string,clientId:string,clientSecret:string,restaurantGuids:readonly string[]) {
  const trusted=trustedToastOrigin(origin),answer=await login(trusted,clientId,clientSecret);
  // A login Toast can't read (400) is a mistyped ID or secret, like one it doesn't know.
  if(!answer.ok)throw answer.status===400?new ToastApiError("authentication",400):failure(answer.status,"authentication");
  const parsed=tokenSchema.safeParse(await answer.json().catch(()=>null));
  if(!parsed.success)throw new ToastApiError("invalid_response");
  const found:{guid:string;name?:string|null;timeZone:string;closeoutHour:number}[]=[];
  for(const guid of restaurantGuids){
    if(!GUID.safeParse(guid).success)throw new ToastApiError("unauthorized_location");
    let res:Response;
    try {
      res=await fetch(trusted+"/restaurants/v1/restaurants/"+guid,{redirect:"error",signal:AbortSignal.timeout(12000),
        headers:{"Authorization":"Bearer "+parsed.data.token.accessToken,"Toast-Restaurant-External-ID":guid,"Accept":"application/json"}});
    }catch {throw new ToastApiError("timeout");}
    if(!res.ok)throw [400,401,403,404].includes(res.status)?new ToastApiError("unauthorized_location",res.status):failure(res.status);
    const restaurant=restaurantSchema.safeParse(await res.json().catch(()=>null));
    if(!restaurant.success)throw new ToastApiError("invalid_response");
    const {name,timeZone,closeoutHour}=restaurant.data.general;
    found.push({guid,name,timeZone,closeoutHour});
  }
  return found;
}

type Credential={api_origin:string;client_id:string;client_secret_enc:string;configuration_version:number|string;
  bearer_token_enc:string|null;bearer_expires_at:string|null;retry_after:string|null;
  scopes_available?:Record<string,unknown>|null};
const MIN_VALIDITY_MS=600000;
const inflight=new Map<string,Promise<string>>();

/** The café's connection as Supabase holds it: the credential row (ciphertext only) and its location rows. */
const credentialColumns="api_origin,client_id,client_secret_enc,configuration_version,bearer_token_enc,bearer_expires_at,retry_after,scopes_available";
const locationColumns="restaurant_guid,verified_at,toast_time_zone,closeout_hour";
/** The credential columns that grant access, the only ones the lifecycle check reads. */
const fingerprintColumns="api_origin,client_id,client_secret_enc,configuration_version,scopes_available";
const missing=<T extends z.ZodType>(schema:T)=>schema.nullish().transform(value=>value??null);
const savedLocation=z.object({restaurant_guid:z.string(),verified_at:missing(z.string()),
  toast_time_zone:missing(z.string()),closeout_hour:missing(z.number())});
const savedConnection=z.object({businessId:z.string(),credential:z.looseObject({
  api_origin:z.string(),client_id:z.string(),client_secret_enc:z.string(),configuration_version:z.union([z.number(),z.string()]),
  bearer_token_enc:missing(z.string()),bearer_expires_at:missing(z.string()),retry_after:missing(z.string()),
  scopes_available:missing(z.record(z.string(),z.unknown())),
}).nullable(),locations:z.array(savedLocation)});
export type SavedToastConnection=z.infer<typeof savedConnection>;
/** Vercel Runtime Cache, the shared store every function instance already reads (conversations.ts). */
export type ToastConnectionCache=Pick<RuntimeCache,"get"|"set"|"expireTag">;
/** A disconnect, rotation or location change reaches every instance through this tag. */
export const toastConnectionTag=(businessId:string)=>"aicafe-toast-connection:"+businessId;
const savedKey=(businessId:string)=>"toast-connection-v1:"+businessId;
/** What the lifecycle check last saw in Supabase, per café. Only the check writes it. */
const observedKey="toast-connection-observed-v1";
const OBSERVED_SECONDS=86400;
/** Longest Supabase read whose result is saved; the check repeats its expiry after it. */
const FILL_WINDOW_MS=20_000;
const observedRecord=z.object({fingerprints:z.record(z.string(),z.string()),
  pending:z.record(z.string(),z.number())});
const SAVED_SECONDS=1800;
/** Only what grants access: token refreshes and cooldowns are not a change of connection. */
export function toastConnectionFingerprint(connection:Pick<SavedToastConnection,"credential"|"locations">) {
  const c=connection.credential;
  return createHash("sha256").update(JSON.stringify([
    c&&[c.api_origin,c.client_id,c.client_secret_enc,String(c.configuration_version),
      Object.entries(c.scopes_available??{}).sort(([a],[b])=>a<b?-1:a>b?1:0)],
    [...connection.locations].sort((a,b)=>a.restaurant_guid<b.restaurant_guid?-1:1)
      .map(l=>[l.restaurant_guid,l.verified_at,l.toast_time_zone,l.closeout_hour]),
  ])).digest("hex");
}
async function savedIn(cache:ToastConnectionCache,businessId:string):Promise<SavedToastConnection|null> {
  try {
    const value=await cache.get(savedKey(businessId));
    if(typeof value!=="string")return null;
    const parsed=savedConnection.safeParse(JSON.parse(decryptToken(value)));
    return parsed.success&&parsed.data.businessId===businessId?parsed.data:null;
  } catch { return null; } // Missing, corrupt or unreachable: read Supabase instead.
}
function sharedCache():ToastConnectionCache {
  return getCache({namespace:"aicafe-toast"});
}

/** Persisted encrypted tokens + a nonce lease across isolated Vercel invocations.
 * The café's credential and verified locations are kept for 30 minutes in the shared
 * Runtime Cache; a change in Supabase or a Toast rejection expires them everywhere. */
export function createToastClient(db:SupabaseClient,businessId:string,cache:ToastConnectionCache=sharedCache()) {
  async function readDatabase():Promise<SavedToastConnection> {
    const [credential,locations]=await Promise.all([
      db.from("toast_api_credentials").select(credentialColumns)
        .eq("business_id",businessId).neq("state","disconnected").maybeSingle(),
      db.from("toast_location_mappings").select(locationColumns).eq("business_id",businessId),
    ]);
    if(credential.error||locations.error)throw new ToastApiError("saved_connection_unavailable");
    const parsed=savedConnection.safeParse({businessId,credential:credential.data??null,locations:locations.data??[]});
    if(!parsed.success)throw new ToastApiError("invalid_response");
    return parsed.data;
  }
  async function save(connection:SavedToastConnection) {
    try {
      await cache.set(savedKey(businessId),encryptToken(JSON.stringify(connection)),
        {ttl:SAVED_SECONDS,tags:[toastConnectionTag(businessId)],name:"toast-connection"});
    } catch { /* An unsaved connection only costs another Supabase read. */ }
  }
  /** Drop this café's saved connection on every instance. */
  async function forget() {
    try { await cache.expireTag(toastConnectionTag(businessId)); } catch { /* Expires with its TTL. */ }
  }
  async function connection(fresh=false):Promise<SavedToastConnection> {
    if(!fresh){
      const saved=await savedIn(cache,businessId);
      if(saved)return saved;
    }
    const started=performance.now();
    const current=await readDatabase();
    // A read that began before a disconnect must not restore it after the lifecycle check expired
    // it. Only a read that finished within FILL_WINDOW_MS is saved, and the check expires a changed
    // café again once that window has passed since it saw the change.
    if(performance.now()-started<FILL_WINDOW_MS)await save(current);
    return current;
  }
  function credentialOf(saved:SavedToastConnection,expected?:Credential):Credential {
    const data=saved.credential;
    if(!data)throw new ToastApiError("not_configured");
    trustedToastOrigin(data.api_origin);
    if (expected && (
      data.configuration_version !== expected.configuration_version ||
      data.api_origin !== expected.api_origin ||
      data.client_id !== expected.client_id
    )) {
      throw new ToastApiError("authorization_changed", 409);
    }
    return data as Credential;
  }
  /** Token refresh and Toast rejections always see Supabase as it is now. */
  async function row(expected?:Credential):Promise<Credential> {
    const current=await readDatabase();
    try { return credentialOf(current,expected); }
    catch(error){ if(error instanceof ToastApiError&&error.category==="authorization_changed")await forget(); throw error; }
  }
  async function saveRetryAfter(retryAt: string, expected?: Credential) {
    const update = db.from("toast_api_credentials")
      .update({ retry_after: retryAt }).eq("business_id", businessId);
    const result = expected
      ? await update.eq("configuration_version", expected.configuration_version)
        .eq("api_origin", expected.api_origin).eq("client_id", expected.client_id)
        .neq("state", "disconnected").select("business_id").maybeSingle()
      : await update;
    if (result.error) throw new ToastApiError("saved_connection_unavailable");
    if (expected && !result.data) { await forget(); throw new ToastApiError("authorization_changed", 409); }
    await forget();
  }
  function validCached(current:Credential):string|null {
    return current.bearer_token_enc&&current.bearer_expires_at&&
      Date.parse(current.bearer_expires_at)>Date.now()+MIN_VALIDITY_MS
      ?decryptToken(current.bearer_token_enc):null;
  }
  async function token(expected?:Credential,initial?:Credential):Promise<string> {
    initial??=await row(expected);
    const cached=validCached(initial);
    if(cached)return cached;
    if(initial.retry_after&&Date.parse(initial.retry_after)>Date.now())
      throw new ToastApiError("rate_limited",429,initial.retry_after);
    // An unpinned source-sync refresh can continue on a replacement connection.
    // Live reads may share a refresh only within their original configuration.
    const key = expected
      ? JSON.stringify([businessId, expected.configuration_version, expected.api_origin, expected.client_id])
      : businessId;
    const existing=inflight.get(key);
    if(existing)return existing;
    const refresh=(async()=>{
      for(let attempt=0;attempt<22;attempt++){
        const current=await row(expected);
        const reuse=validCached(current);
        if(reuse){await connection(true);return reuse;}
        if(current.retry_after&&Date.parse(current.retry_after)>Date.now())
          throw new ToastApiError("rate_limited",429,current.retry_after);
        const {data:claimed,error:claimError}=await db.rpc("toast_claim_auth_lease",{p_business_id:businessId});
        if(claimError)throw new ToastApiError("saved_connection_unavailable");
        if(!claimed){await wait(400);continue;}
        try{
          // A token may have been refreshed while this worker claimed its lease.
          const latest=await row(expected),already=validCached(latest);
          if(already){await connection(true);return already;}
          const origin=trustedToastOrigin(latest.api_origin);
          const res=await login(origin,latest.client_id,decryptToken(latest.client_secret_enc));
          if(!res.ok){
            if(res.status===429){
              const retryAt=toastRetryAt(res);
              await saveRetryAfter(retryAt, expected);
              throw new ToastApiError("rate_limited",429,retryAt);
            }
            // Toast refused the saved client: no instance may keep using it.
            if(res.status===401||res.status===403)await forget();
            throw failure(res.status,"authentication");
          }
          const parsed=tokenSchema.safeParse(await res.json().catch(()=>null));
          if(!parsed.success)throw new ToastApiError("invalid_response");
          const {accessToken,expiresIn}=parsed.data.token;
          const {data:committed,error:saveError}=await db.rpc("toast_commit_auth_token",{
            p_business_id:businessId,p_lease_nonce:claimed,
            p_ciphertext:encryptToken(accessToken),
            p_expires_at:new Date(Date.now()+expiresIn*1000).toISOString(),
          });
          if(saveError)throw new ToastApiError("saved_connection_unavailable");
          if(!committed)continue; // Lease expired or credential rotated. Never use stale token.
          await connection(true);
          return accessToken;
        } finally {
          await db.rpc("toast_release_auth_lease",{p_business_id:businessId,p_lease_nonce:claimed});
        }
      }
      throw new ToastApiError("unavailable");
    })();
    inflight.set(key,refresh);
    try{return await refresh;}finally{inflight.delete(key);}
  }
  /** Toast's own 429 and remaining-count headers are the limit. AI Cafe records a block
   * only when Toast reports one, and every instance reads it from the shared cache. */
  const blockKey=(clientId:string)=>"toast-client-block-v1:"+createHash("sha256").update(clientId).digest("hex");
  async function clientBlocked(clientId:string) {
    try {
      const until=await cache.get(blockKey(clientId));
      if(typeof until==="string"&&Date.parse(until)>Date.now())throw new ToastApiError("rate_limited",429,until);
    } catch(error){ if(error instanceof ToastApiError)throw error; }
  }
  async function blockClient(clientId:string,response:Response){
    const retryAt=toastRetryAt(response);
    const hash=createHash("sha256").update(clientId).digest("hex");
    const {error}=await db.rpc("toast_claim_client_budget",{p_hash:hash,p_block_until:retryAt});
    if(error)throw new ToastApiError("saved_connection_unavailable");
    const ttl=Math.ceil((Date.parse(retryAt)-Date.now())/1000);
    if(ttl>0)try { await cache.set(blockKey(clientId),retryAt,{ttl,name:"toast-client-block"}); } catch { /* Toast still answers 429. */ }
  }
  function locationOf(saved:SavedToastConnection,restaurantGuid:string,allowUnverified=false) {
    const mapping=saved.locations.find(location=>location.restaurant_guid===restaurantGuid);
    if(!mapping||(!allowUnverified&&!mapping.verified_at))throw new ToastApiError("unauthorized_location");
    return mapping.verified_at??undefined;
  }
  /** The café's verified Toast locations, read once with its configuration. */
  async function verifiedLocations() {
    const saved=await connection();
    return {configuration:saved.credential?{configuration_version:saved.credential.configuration_version}:null,
      locations:saved.locations.filter(location=>location.verified_at)};
  }
  async function assertSourceAccess(restaurantGuid:string,...permissions:string[]) {
    const saved=await connection();
    const verification=locationOf(saved,restaurantGuid);
    const configuration=saved.credential;
    if(!configuration)throw new ToastApiError("not_configured",401);
    if(permissions.some(permission=>configuration.scopes_available?.[permission]===false))
      throw new ToastApiError("missing_permissions",403);
    return JSON.stringify([verification,configuration.configuration_version]);
  }
  async function request<T>(path:string,restaurantGuid:string,schema:z.ZodType<T>,
    opts: {
      allowUnverified?: boolean;
      deadlineAt?: number;
      pinCredential?: boolean;
      paginationMode?: "page-token" | "fixed-page-link";
      stockSearchGuids?: string[];
      onResponse?: (meta: ToastResponseMetadata) => void;
    } = {}
  ): Promise<T> {
    const guid=GUID.safeParse(restaurantGuid);
    const search=opts.stockSearchGuids;
    if(search&&(path!=="/stock/v1/inventory/search"||search.length===0||search.length>100||search.some(id=>!GUID.safeParse(id).success)))
      throw new ToastApiError("invalid_response");
    if(!guid.success||!path.startsWith("/")||path.startsWith("//")||path.includes("..")||path.includes("://")||
      path.includes("#")||path.includes("\\"))
      throw new ToastApiError("unauthorized_location");
    const saved=await connection();
    locationOf(saved,guid.data,opts.allowUnverified);
    const credentials=credentialOf(saved),origin=trustedToastOrigin(credentials.api_origin);
    if(credentials.retry_after&&Date.parse(credentials.retry_after)>Date.now())
      throw new ToastApiError("rate_limited",429,credentials.retry_after);
    const pinned=opts.pinCredential?credentials:undefined;
    let bearer=await token(pinned,credentials);
    for(let attempt=0,authRetry=false;attempt<5;attempt++) {
      if(opts.deadlineAt&&Date.now()>=opts.deadlineAt)throw new ToastApiError("timeout");
      const bucket=path.startsWith("/orders/v2/ordersBulk")?"bulk":
        path.startsWith("/menus")?"menus":"other";
      await throttle(businessId+":"+guid.data+":"+bucket,
        bucket==="bulk"?5000:bucket==="menus"?1000:100,opts.deadlineAt);
      await clientBlocked(credentials.client_id);
      let res:Response;
      try {
        res=await fetch(origin+path,{method:search?"POST":"GET",...(search?{body:JSON.stringify({guids:search})}:{}),redirect:"error",signal:AbortSignal.timeout(Math.max(1,Math.min(path.startsWith("/orders/v2/ordersBulk")?30000:12000,(opts.deadlineAt??Infinity)-Date.now()))),
          headers:{"Authorization":"Bearer "+bearer,"Toast-Restaurant-External-ID":guid.data,
            "Accept":"application/json",...(search?{"Content-Type":"application/json"}:{})}});
      }catch {if(attempt<4){await wait(500*2**attempt+Math.random()*200);continue;}throw new ToastApiError("unavailable");}
      if(res.status===429||res.headers.has("x-toast-ratelimit-remaining")&&Number(res.headers.get("x-toast-ratelimit-remaining"))<3)await blockClient(credentials.client_id,res);
      if(res.status===401&&!authRetry){
        authRetry=true;
        const latest=await row(pinned);
        if(latest.bearer_token_enc&&decryptToken(latest.bearer_token_enc)!==bearer) {
          // Another instance replaced the token. Never invalidate that replacement,
          // including when the replacement is itself near expiry. Save it for every instance.
          await connection(true);
          bearer=await token(pinned);
        } else {
          // Invalidate ONLY the token actually rejected by Toast.
          const {error}=await db.rpc("toast_invalidate_token_if_match",{
            p_business_id:businessId,p_expected_ciphertext:latest.bearer_token_enc,
          });
          if(error)throw new ToastApiError("saved_connection_unavailable");
          // The rejected token may still be saved on other instances.
          await forget();
          bearer=await token(pinned);
        }
        continue;
      }
      if(res.status===409&&(opts.paginationMode==="page-token"||new URL(path,origin).searchParams.has("pageToken")))
        throw new ToastApiError("pagination_invalidated",409);
      if(res.status===429) {
        const retryAt=toastRetryAt(res);
        await saveRetryAfter(retryAt, pinned);
        const ms=Date.parse(retryAt)-Date.now();
        if(attempt<4&&ms<=60000&&(!opts.deadlineAt||Date.now()+ms<opts.deadlineAt)){
          await wait(Math.max(0,ms));continue;
        }
        throw new ToastApiError("rate_limited",429,retryAt);
      }
      if(res.status>=500&&attempt<4){await wait(500*2**attempt+Math.random()*200);continue;}
      if(res.status===204)throw new ToastApiError("unavailable",204);
      if(!res.ok){
        // Toast refused this connection for the resource, after any token retry: no instance keeps it.
        if(res.status===401||res.status===403)await forget();
        const generic=res.status===403?new ToastApiError("missing_scope_or_location",403):
          failure(res.status,path.startsWith("/restaurants/v1/")?"restaurant":"resource");
        const body=await res.json().catch(()=>null);
        const obj=body&&typeof body==="object"&&!Array.isArray(body)?body as Record<string,unknown>:null;
        const rawCode=obj?.code??obj?.errorCode;
        const rawMessage=obj?.message??obj?.error;
        const toastCode=typeof rawCode==="string"&&/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(rawCode)?rawCode:undefined;
        // Only generic provider messages are safe to persist. Arbitrary English
        // error strings can contain a person's name without looking like PII.
        const toastMessage=typeof rawMessage==="string"&&
          /^(?:Forbidden|Unauthorized|Not Found|Not Found\\.|Bad Request|No Content|Access Denied|Invalid Request|Internal Server Error|Service Unavailable)$/i.test(rawMessage)?
          rawMessage:undefined;
        throw new ToastApiError(generic.category,generic.status,generic.retryAt,toastCode,toastMessage);
      }
      const fixedPage=path.split("?",1)[0]==="/orders/v2/ordersBulk";
      const nextPageToken=fixedPage?null:res.headers.get("Toast-Next-Page-Token");
      if(nextPageToken==="")throw new ToastApiError("invalid_response");
      const nextPageQuery=fixedPage?toastNextPageQuery(res.headers.get("Link"),origin,path):null;
      opts.onResponse?.({status:res.status,nextPageToken,nextPageQuery});
      const raw=await res.json().catch(()=>{throw new ToastApiError("invalid_response");});
      const parsed=schema.safeParse(raw);
      if(!parsed.success)throw new ToastApiError("invalid_response");
      return parsed.data;
    }
    throw new ToastApiError("unavailable");
  }
  async function fetchRestaurantInfo(restaurantGuid:string,allowUnverified=false,deadlineAt?:number) {
    return request("/restaurants/v1/restaurants/"+restaurantGuid,restaurantGuid,
      restaurantSchema,{allowUnverified,deadlineAt});
  }
  return {request,fetchRestaurantInfo,assertSourceAccess,verifiedLocations,forget};
}

/** Runs from the existing every-minute lifecycle cron. It compares what Supabase holds for
 * each café with what it saw on its previous run, and expires that café's saved connection on
 * every instance and region (expireTag is global) when anything that grants access changed:
 * a disconnect, rotation, revoked scope, location change or deleted row. Every saved connection
 * was read from Supabase, so any later change is caught by the next run. It needs no saved copy
 * in its own region. Without its previous record (first run or eviction) it expires every café. */
export async function reconcileSavedToastConnections(db:SupabaseClient,cache:ToastConnectionCache=sharedCache()) {
  const [credentials,locations]=await Promise.all([
    // Only what the fingerprint compares: the token and cooldown columns are most of the row's bytes.
    db.from("toast_api_credentials").select("business_id,state,"+fingerprintColumns),
    db.from("toast_location_mappings").select("business_id,"+locationColumns),
  ]);
  if(credentials.error||locations.error)throw new ToastApiError("saved_connection_unavailable");
  const credentialRows=(credentials.data??[]) as unknown as {business_id:string;state:string}[];
  const locationRows=(locations.data??[]) as unknown as {business_id:string}[];
  const current:Record<string,string>={};
  for(const businessId of new Set([...credentialRows,...locationRows].map(row=>row.business_id))){
    const credential=credentialRows.find(row=>row.business_id===businessId&&row.state!=="disconnected")??null;
    // Same normalization as a read; an unreadable record is new on every run, so it is always expired.
    const parsed=savedConnection.safeParse({businessId,credential,
      locations:locationRows.filter(row=>row.business_id===businessId)});
    current[businessId]=parsed.success?toastConnectionFingerprint(parsed.data):"unreadable";
  }
  let observed:z.infer<typeof observedRecord>|null=null;
  try { const parsed=observedRecord.safeParse(await cache.get(observedKey)); if(parsed.success)observed=parsed.data; }
  catch { /* Treated as a first run. */ }
  const now=Date.now();
  const changed=[...new Set([...Object.keys(current),...Object.keys(observed?.fingerprints??{})])]
    .filter(businessId=>!observed||current[businessId]==="unreadable"||observed.fingerprints[businessId]!==current[businessId]);
  // A café stays pending until an expiry runs at least FILL_WINDOW_MS after the change was seen,
  // which removes any connection saved by a read that started before the change.
  const pending:Record<string,number>={...observed?.pending};
  for(const businessId of changed)pending[businessId]=now;
  const expired=Object.keys(pending);
  // Expire first: if this fails, the record stays old and the next run expires them again.
  for(const businessId of expired)await cache.expireTag(toastConnectionTag(businessId));
  for(const businessId of expired)if(now-pending[businessId]!>=FILL_WINDOW_MS*1.5)delete pending[businessId];
  await cache.set(observedKey,{fingerprints:current,pending},{ttl:OBSERVED_SECONDS,name:"toast-connection-observed"});
  return changed;
}

/** The original query scope and fixed page size are retained on resume.
 * toastNextPageQuery already verifies that only the page number advances. */
export async function toastOrderPage<T>(client:Pick<ReturnType<typeof createToastClient>,"request">,
  restaurantGuid:string,search:string,page:number,schema:z.ZodType<T[]>,deadlineAt?:number) {
  if(!Number.isSafeInteger(page)||page<1)throw new ToastApiError("invalid_response");
  let next:string|null|undefined;
  const rows=await client.request("/orders/v2/ordersBulk?"+search+"&pageSize=100&page="+page,restaurantGuid,schema,{
    deadlineAt,onResponse:meta=>{next=meta.nextPageQuery===null?null:meta.nextPageQuery.page;}
  });
  if(next===undefined)throw new ToastApiError("invalid_response");
  return {rows,next};
}
