import "server-only";
import {createHash} from "node:crypto";
import type {SupabaseClient} from "@supabase/supabase-js";
import {z} from "zod";
import {readProviderPages} from "../externalData/pages";
import {discoverSourceResources,noteAvailability} from "../externalData/archive.server";
import {GUID,createToastClient,ToastApiError} from "./client";
import {redactToastRaw} from "./redact";
import {addCalendarDays,localClock} from "./sourceDates";

// Extracted from the existing #593/#618 operational writer. The existing
// toast_stage_operational_batch RPC commits through external_commit_page.
// No legacy screen health, canonical refresh, catalog promotion or rollup.
type ToastCopyScope={businessId:string;restaurantGuid:string;locationId:string;timezone:string;deadlineAt?:number};
const operationalCash=z.object({guid:GUID,amount:z.number().finite(),date:z.string().min(1)}).passthrough();
const operationalStock=z.object({guid:GUID,status:z.enum(["QUANTITY","OUT_OF_STOCK","IN_STOCK"]),
 quantity:z.number().finite().nullish()}).passthrough().refine(
 row=>row.status!=="QUANTITY"||
  (typeof row.quantity==="number"&&row.quantity>0),
 {message:"Toast QUANTITY stock requires positive, known source quantity"});
const operationalKitchen=z.object({restaurantGuid:GUID,orderGuid:GUID,selectionGuid:GUID,
 itemFulfillmentLevel:z.number().int().min(0).max(2),prepStationGuid:GUID.nullish()}).passthrough();
const operationalStation=z.object({guid:GUID}).passthrough();
const operationalAvailability=z.object({restaurantGuid:GUID,status:z.enum(["ONLINE","OFFLINE"])}).passthrough();
const operationalSchedule=z.object({acceptScheduledOrders:z.boolean().optional(),
 servicePeriods:z.array(z.unknown()).optional(),overrides:z.array(z.unknown()).optional()})
 .passthrough().refine(v=>Object.keys(v).length>0);
type OperationalStatus={next_at?:string;last_success_at?:string;last_checked_at?:string;
 status?:string;error?:string|null;count?:number;failures?:number;retry_at?:string|null};
type OperationalPlan={key:string;endpoint:string;family:string;minutes:number;
 businessDate?:string;queryDate?:boolean;schema:z.ZodType;single?:boolean;paginated?:boolean};
const DAY_MS=86400000;
function internalOperationalId(business:string,restaurant:string,endpoint:string,providerKey:string){
 const h=createHash("md5").update([business,restaurant,endpoint,providerKey].join("|")).digest("hex");
 return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join("-");
}
function nativeOperationalKey(endpoint:string,row:Record<string,unknown>,businessDate?:string):string{
 if(endpoint==="kitchen/v1/export/itemFulfillments"){
  const r=operationalKitchen.parse(row);
  return [businessDate,r.orderGuid,
   GUID.safeParse(row.ticketGuid).success?String(row.ticketGuid):"none",
   r.selectionGuid,r.itemFulfillmentLevel,r.prepStationGuid??"none"].join("|");
 }
 if(endpoint==="restaurant-availability/v1/availability"||
    endpoint==="ordermgmt-config/v1/published/orderingSchedule")return "restaurant-singleton";
 const guid=GUID.safeParse(row.guid);
 if(!guid.success)throw new ToastApiError("invalid_response");
 return guid.data.toLowerCase();
}
function operationalPlan(now:Date,timeZone:string,closeoutHour:number):OperationalPlan[]{
 const local=localClock(now,timeZone);
 const today=local.minutes<closeoutHour*60?addCalendarDays(local.today,-1):local.today;
 const yesterday=addCalendarDays(today,-1);
 return [
  {key:"cash_entries_today",endpoint:"cashmgmt/v1/entries",family:"cash",minutes:60,
   businessDate:today,queryDate:true,schema:operationalCash},
  {key:"cash_deposits_today",endpoint:"cashmgmt/v1/deposits",family:"cash",minutes:60,
   businessDate:today,queryDate:true,schema:operationalCash},
  {key:"cash_entries_previous",endpoint:"cashmgmt/v1/entries",family:"cash",minutes:360,
   businessDate:yesterday,queryDate:true,schema:operationalCash},
  {key:"cash_deposits_previous",endpoint:"cashmgmt/v1/deposits",family:"cash",minutes:360,
   businessDate:yesterday,queryDate:true,schema:operationalCash},
  {key:"stock_inventory",endpoint:"stock/v1/inventory",family:"stock",minutes:20,
   businessDate:today,schema:operationalStock},
  {key:"kitchen_fulfillments",endpoint:"kitchen/v1/export/itemFulfillments",family:"kitchen",minutes:15,
   businessDate:today,queryDate:true,schema:operationalKitchen},
  {key:"kitchen_stations",endpoint:"kitchen/v1/published/prepStations",family:"kitchen",minutes:1440,
   businessDate:today,schema:operationalStation,paginated:true},
  {key:"online_availability",endpoint:"restaurant-availability/v1/availability",family:"availability",
   minutes:10,businessDate:today,schema:operationalAvailability,single:true},
  {key:"ordering_schedule",endpoint:"ordermgmt-config/v1/published/orderingSchedule",
   family:"ordering",minutes:360,businessDate:today,schema:operationalSchedule,single:true},
 ];
}
export async function syncToastOperationalSources(db:SupabaseClient,
 p:ToastCopyScope & {closeoutHour:number;respectHours?:boolean},now:Date,deadlineAt:number,
 event?:{family:"availability"|"ordering";at:string}){
 const {data:credentials,error:ce}=await db.from("toast_api_credentials").select("scopes_available")
  .eq("business_id",p.businessId).maybeSingle();
 if(ce)throw new ToastApiError("unavailable");
 const scopes=(credentials?.scopes_available??{}) as Record<string,boolean>;
 const source={businessId:p.businessId,provider:"toast",account:p.restaurantGuid};
 const plan=operationalPlan(now,p.timezone,p.closeoutHour);
 await discoverSourceResources(db,source,plan.map(op=>({
  resource:op.endpoint,permission:op.family,granted:scopes[op.family]??null,
 })),now.toISOString());
 const {data:saved,error:se}=await db.from("toast_optional_sync_state")
  .select("operational_sources").eq("business_id",p.businessId)
  .eq("restaurant_guid",p.restaurantGuid).maybeSingle();
 if(se)throw new ToastApiError("unavailable");
 const current=saved?.operational_sources;
 const states:Record<string,OperationalStatus>=current&&typeof current==="object"&&
  !Array.isArray(current)?{...current as Record<string,OperationalStatus>}:{};
 const persist=async()=>{
  const {error}=await db.from("toast_optional_sync_state").upsert({
   business_id:p.businessId,restaurant_guid:p.restaurantGuid,
   operational_sources:states},{onConflict:"business_id,restaurant_guid"});
  if(error)throw new ToastApiError("unavailable");
 };
 const client=createToastClient(db,p.businessId);
 const attempts:string[]=[];
 for(const op of plan){
  if(Date.now()>=deadlineAt)break;
  if(event&&op.family!==event.family)continue;
  const previous=states[op.key]??{};
  if(event&&previous.last_success_at&&Date.parse(previous.last_success_at)>=Date.parse(event.at))continue;
  if(previous.next_at&&Date.parse(previous.next_at)>now.getTime()&&(!event||previous.error))continue;
  const checked=now.toISOString();
  attempts.push(op.key);
  const allowed=scopes[op.family]!==false;
  try{
   if(!allowed)throw new ToastApiError("missing_permissions",403);
   const grant=await client.assertSourceAccess(p.restaurantGuid,op.family);
   const data=await readProviderPages<Record<string,unknown>>(async cursor=>{
    if(Date.now()>=deadlineAt)throw new ToastApiError("timeout");
    const params=new URLSearchParams();
    if(op.queryDate&&op.businessDate)params.set("businessDate",op.businessDate.replaceAll("-",""));
    if(cursor)params.set("pageToken",cursor);
    const path=op.endpoint.startsWith("/")?op.endpoint:"/"+op.endpoint;
    let next:string|null=null;
    const response=await client.request(path+(params.size?"?"+params:""),p.restaurantGuid,
      op.single?op.schema:z.array(op.schema),{
        deadlineAt,onResponse:meta=>{next=meta.nextPageToken;}
      });
    const rows=(op.single?[response]:response) as Record<string,unknown>[];
    for(const row of rows){
     if(!op.schema.safeParse(row).success)throw new ToastApiError("invalid_response");
     if(typeof row.restaurantGuid==="string"&&row.restaurantGuid.toLowerCase()!==p.restaurantGuid.toLowerCase())
       throw new ToastApiError("unauthorized_location");
     nativeOperationalKey(op.endpoint,row,op.businessDate);
    }
    return {items:rows,next};
   });
   // Toast's list omits fully in-stock items. Verify any formerly constrained
   // item missing from the list by GUID rather than retaining a false stockout.
   if(op.family==="stock"){
    const {data:prior,error:priorError}=await db.rpc("toast_constrained_stock_guids",{
     p_business_id:p.businessId,p_restaurant_guid:p.restaurantGuid});
    if(priorError||!Array.isArray(prior)||prior.some(id=>!GUID.safeParse(id).success))
     throw new ToastApiError("unavailable");
    const present=new Set(data.map(row=>String(row.guid).toLowerCase()));
    const missing=prior.filter((id:string)=>!present.has(id.toLowerCase()));
    for(let start=0;start<missing.length;start+=100){
     const ids=missing.slice(start,start+100);
     const found=await client.request("/stock/v1/inventory/search",p.restaurantGuid,
      z.array(operationalStock),{deadlineAt,stockSearchGuids:ids});
     const actual=new Set(found.map(row=>row.guid.toLowerCase()));
     if(found.length!==ids.length||ids.some((id:string)=>!actual.has(id.toLowerCase()))||
        found.some(row=>row.itemGuidValidity==="INVALID"))throw new ToastApiError("invalid_response");
     data.push(...found);
    }
   }
   const rows=data.map(row=>{
     const key=nativeOperationalKey(op.endpoint,row,op.businessDate);
     const clean=redactToastRaw(row) as Record<string,unknown>;
     return {payload:clean,business_id:p.businessId,restaurant_guid:p.restaurantGuid,
      endpoint:op.endpoint,provider_key:key,
      source_key_kind:GUID.safeParse(row.guid).success?"provider_guid":
       op.single?"restaurant_singleton":"provider_composite",
      operational_object_uuid:GUID.safeParse(row.guid).success?undefined:
       internalOperationalId(p.businessId,p.restaurantGuid,op.endpoint,key),
      ...(op.businessDate?{business_date:op.businessDate,
       source_business_date_kind:op.queryDate?"provider_business_date":"observed_cafe_day"}:{}),
      fetched_at:checked,lastSuccessAt:checked};
    });
    if(await client.assertSourceAccess(p.restaurantGuid,op.family)!==grant)throw new ToastApiError("missing_permissions",403);
   const {data:written,error:writeError}=await db.rpc("toast_stage_operational_batch",{
     p_business_id:p.businessId,p_restaurant_guid:p.restaurantGuid,
     p_endpoint:op.endpoint,p_business_date:op.businessDate??null,p_objects:rows
    });
    if(writeError||written!==rows.length)throw new ToastApiError("unavailable");
   states[op.key]={last_checked_at:checked,last_success_at:checked,
    status:data.length?"current":"empty",count:data.length,failures:0,error:null,
    next_at:new Date(now.getTime()+op.minutes*60000).toISOString()};
   await persist();
  }catch(e){
   const reason=e instanceof ToastApiError?e.category:"unavailable";
   const failures=Math.min(6,(previous.failures??0)+1);
   const retry=reason==="missing_permissions"||reason==="missing_scope_or_location"||
    e instanceof ToastApiError&&e.status===204?DAY_MS:
    Math.min(op.minutes*60000,Math.max(60000,2**failures*60000));
   const header=e instanceof ToastApiError&&e.retryAt?Date.parse(e.retryAt):NaN;
   const nextAt=Math.max(now.getTime()+retry,
    Number.isFinite(header)?header:0);
   await noteAvailability(db,source,
     op.endpoint,reason==="missing_permissions"||reason==="missing_scope_or_location"?"permission_required":
       reason==="invalid_response"?"incomplete":e instanceof ToastApiError&&e.status===204?"unsupported":"unavailable",
     checked,new Date(nextAt).toISOString());
   states[op.key]={...previous,last_checked_at:checked,
    status:e instanceof ToastApiError&&e.status===204?"subscription_unavailable":reason,
    error:reason,failures,next_at:new Date(nextAt).toISOString(),
    retry_at:Number.isFinite(header)?new Date(header).toISOString():null};
   await persist();
  }
 }
 return {attempted:attempts,states};
}

