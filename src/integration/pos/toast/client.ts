import "server-only";
import {createHash} from "node:crypto";
import {z} from "zod";
import type {SupabaseClient} from "@supabase/supabase-js";
import {decryptToken,encryptToken} from "../security/tokenCrypto";

export type ToastFailure = "invalid_request"|"invalid_host"|"authentication"|"authorization_changed"|"missing_permissions"|"missing_scope_or_location"|"unauthorized_location"|"rate_limited"|"timeout"|"unavailable"|"invalid_response"|"pagination_invalidated"|"not_configured"|"too_many_payments";
export class ToastApiError extends Error {
  constructor(public readonly category:ToastFailure, public readonly status?:number, public readonly retryAt?:string, public readonly toastCode?:string, public readonly toastMessage?:string) {
    super("Toast request failed: "+category);
    this.name="ToastApiError";
  }
}
// Toast identifiers are RFC-4122-formatted UUIDs of more than one version.
export const GUID=z.uuid();
const tokenSchema=z.object({token:z.object({accessToken:z.string().min(1),expiresIn:z.number().positive()})});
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

type Credential={api_origin:string;client_id:string;client_secret_enc:string;configuration_version:number|string;
  bearer_token_enc:string|null;bearer_expires_at:string|null;retry_after:string|null};
const MIN_VALIDITY_MS=600000;
const inflight=new Map<string,Promise<string>>();
/** Persisted encrypted tokens + a nonce lease across isolated Vercel invocations. */
export function createToastClient(db:SupabaseClient,businessId:string) {
  async function row(expected?:Credential):Promise<Credential> {
    const {data,error}=await db.from("toast_api_credentials")
      .select("api_origin,client_id,client_secret_enc,configuration_version,bearer_token_enc,bearer_expires_at,retry_after")
      .eq("business_id",businessId).neq("state","disconnected").maybeSingle();
    if(error||!data)throw new ToastApiError("not_configured");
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
  async function saveRetryAfter(retryAt: string, expected?: Credential) {
    const update = db.from("toast_api_credentials")
      .update({ retry_after: retryAt }).eq("business_id", businessId);
    const result = expected
      ? await update.eq("configuration_version", expected.configuration_version)
        .eq("api_origin", expected.api_origin).eq("client_id", expected.client_id)
        .neq("state", "disconnected").select("business_id").maybeSingle()
      : await update;
    if (result.error) throw new ToastApiError("unavailable");
    if (expected && !result.data) throw new ToastApiError("authorization_changed", 409);
  }
  function validCached(current:Credential):string|null {
    return current.bearer_token_enc&&current.bearer_expires_at&&
      Date.parse(current.bearer_expires_at)>Date.now()+MIN_VALIDITY_MS
      ?decryptToken(current.bearer_token_enc):null;
  }
  async function token(expected?:Credential):Promise<string> {
    const initial=await row(expected);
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
        if(reuse)return reuse;
        if(current.retry_after&&Date.parse(current.retry_after)>Date.now())
          throw new ToastApiError("rate_limited",429,current.retry_after);
        const {data:claimed,error:claimError}=await db.rpc("toast_claim_auth_lease",{p_business_id:businessId});
        if(claimError)throw new ToastApiError("unavailable");
        if(!claimed){await wait(400);continue;}
        try{
          // A token may have been refreshed while this worker claimed its lease.
          const latest=await row(expected),already=validCached(latest);
          if(already)return already;
          const origin=trustedToastOrigin(latest.api_origin);
          let res:Response;
          try {
            res=await fetch(origin+"/authentication/v1/authentication/login",{
              method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
              headers:{"Content-Type":"application/json"},
              body:JSON.stringify({clientId:latest.client_id,
                clientSecret:decryptToken(latest.client_secret_enc),
                userAccessType:"TOAST_MACHINE_CLIENT"}),
            });
          }catch {throw new ToastApiError("timeout");}
          if(!res.ok){
            if(res.status===429){
              const retryAt=toastRetryAt(res);
              await saveRetryAfter(retryAt, expected);
              throw new ToastApiError("rate_limited",429,retryAt);
            }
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
          if(saveError)throw new ToastApiError("unavailable");
          if(!committed)continue; // Lease expired or credential rotated. Never use stale token.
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
  async function budget(clientId:string,response?:Response){
    const hash=createHash("sha256").update(clientId).digest("hex");
    const exhausted=response&&(response.status===429||response.headers.has("x-toast-ratelimit-remaining")&&Number(response.headers.get("x-toast-ratelimit-remaining"))<3);
    const {data,error}=await db.rpc("toast_claim_client_budget",{p_hash:hash,
     p_block_until:exhausted?toastRetryAt(response):null});
    if(error)throw new ToastApiError("unavailable");
    if(!response&&data)throw new ToastApiError("rate_limited",429,String(data));
  }
  async function assertLocationAccess(restaurantGuid:string,allowUnverified=false) {
    const {data:mapping,error}=await db.from("toast_location_mappings")
      .select("verified_at").eq("business_id",businessId).eq("restaurant_guid",restaurantGuid).maybeSingle();
    if(error||!mapping||(!allowUnverified&&!mapping.verified_at))throw new ToastApiError("unauthorized_location");
    return typeof mapping.verified_at==="string"?mapping.verified_at:undefined;
  }
  async function sourceConfiguration() {
    const {data,error}=await db.from("toast_api_credentials").select("configuration_version,scopes_available")
      .eq("business_id",businessId).neq("state","disconnected").maybeSingle();
    if(error)throw new ToastApiError("unavailable");
    return data;
  }
  async function assertSourceAccess(restaurantGuid:string,...permissions:string[]) {
    const [verification,configuration]=await Promise.all([
      assertLocationAccess(restaurantGuid),sourceConfiguration(),
    ]);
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
    await assertLocationAccess(guid.data,opts.allowUnverified);
    const credentials=await row(),origin=trustedToastOrigin(credentials.api_origin);
    if(credentials.retry_after&&Date.parse(credentials.retry_after)>Date.now())
      throw new ToastApiError("rate_limited",429,credentials.retry_after);
    const pinned=opts.pinCredential?credentials:undefined;
    let bearer=await token(pinned);
    for(let attempt=0,authRetry=false;attempt<5;attempt++) {
      if(opts.deadlineAt&&Date.now()>=opts.deadlineAt)throw new ToastApiError("timeout");
      const bucket=path.startsWith("/orders/v2/ordersBulk")?"bulk":
        path.startsWith("/menus")?"menus":"other";
      await throttle(businessId+":"+guid.data+":"+bucket,
        bucket==="bulk"?5000:bucket==="menus"?1000:100,opts.deadlineAt);
      await budget(credentials.client_id);
      let res:Response;
      try {
        res=await fetch(origin+path,{method:search?"POST":"GET",...(search?{body:JSON.stringify({guids:search})}:{}),redirect:"error",signal:AbortSignal.timeout(Math.max(1,Math.min(path.startsWith("/orders/v2/ordersBulk")?30000:12000,(opts.deadlineAt??Infinity)-Date.now()))),
          headers:{"Authorization":"Bearer "+bearer,"Toast-Restaurant-External-ID":guid.data,
            "Accept":"application/json",...(search?{"Content-Type":"application/json"}:{})}});
      }catch {if(attempt<4){await wait(500*2**attempt+Math.random()*200);continue;}throw new ToastApiError("unavailable");}
      if(res.status===429||res.headers.has("x-toast-ratelimit-remaining")&&Number(res.headers.get("x-toast-ratelimit-remaining"))<3)await budget(credentials.client_id,res);
      if(res.status===401&&!authRetry){
        authRetry=true;
        const latest=await row(pinned);
        if(latest.bearer_token_enc&&decryptToken(latest.bearer_token_enc)!==bearer) {
          // Another instance replaced the token. Never invalidate that replacement,
          // including when the replacement is itself near expiry.
          bearer=await token(pinned);
        } else {
          // Invalidate ONLY the token actually rejected by Toast.
          const {error}=await db.rpc("toast_invalidate_token_if_match",{
            p_business_id:businessId,p_expected_ciphertext:latest.bearer_token_enc,
          });
          if(error)throw new ToastApiError("unavailable");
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
      z.looseObject({guid:GUID,general:z.looseObject({timeZone:z.string().min(1),
      closeoutHour:z.number().int().min(0).max(12),
      name:z.string().nullish()})}),{allowUnverified,deadlineAt});
  }
  return {request,fetchRestaurantInfo,assertSourceAccess,sourceConfiguration};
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
