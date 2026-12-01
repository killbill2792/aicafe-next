import "server-only";
import type {SupabaseClient} from "@supabase/supabase-js";
import {createToastAdapter} from "./adapter";
import {createToastClient,ToastApiError} from "./client";
import {observeToastOrders} from "./orderArchive.server";
import {toastPaymentArchive} from "./paymentArchive.server";
import {refreshToastConfiguration} from "./configArchive.server";
import {refreshToastRestaurantInfo} from "./restaurantInfo";
import {syncToastOperationalSources} from "./operationalArchive.server";
import {openSourceStream,SourceRetryDeferred,type Source} from "../externalData/archive.server";
import {readWithSourceAccess} from "../externalData/pages";
import {addCalendarDays,sourceBusinessDay} from "./sourceDates";

const minute=60_000, dayMs=24*60*minute;
type Mapping={business_id:string;restaurant_guid:string;location_id:string;
 toast_time_zone:string;closeout_hour:number};
type Checkpoint={last_complete_at:string|null;last_complete_revision:number|null;
 last_complete_scope:Record<string,string>|null;active_observation_id:string|null};
async function checkpoint(db:SupabaseClient,s:Source,resource:string,stream:string):Promise<Checkpoint|null>{
 const {data,error}=await db.from("external_sync_checkpoints")
  .select("last_complete_at,last_complete_revision,last_complete_scope,active_observation_id")
  .eq("business_id",s.businessId).eq("provider",s.provider).eq("source_account",s.account)
  .eq("resource",resource).eq("stream",stream).maybeSingle();
 if(error)throw error;
 return data as Checkpoint|null;
}
const stale=(c:Checkpoint|null,now:Date,age:number)=>
 !c?.last_complete_at||now.getTime()-Date.parse(c.last_complete_at)>=age;

/** Exact legacy order recovery cadence: two-minute replay and safety lag,
 * at most one hour per completed modification-time window. */
export function nextOrderWindow(cursor:string,now:Date){
 const previous=Date.parse(cursor),end=now.getTime()-2*minute;
 if(!Number.isFinite(previous)||!Number.isFinite(end))throw new ToastApiError("invalid_response");
 return previous>=end?null:{modifiedFrom:new Date(previous-2*minute).toISOString(),
  modifiedThrough:new Date(Math.min(end,previous+60*minute)).toISOString()};
}
async function captureOrders(db:SupabaseClient,s:Source,m:Mapping,businessDay:string,now:Date,deadlineAt:number){
 const c=await checkpoint(db,s,"order","modified-orders");
 const old=await db.from("toast_sync_health").select("canonical_order_poll_at")
  .eq("business_id",s.businessId).eq("restaurant_guid",s.account).maybeSingle();
 if(old.error)throw old.error;
 // Reuse the already proven historical watermark; never reimport every order.
 const orderSource={...s,timezone:m.toast_time_zone,closeoutHour:m.closeout_hour};
 const cursor=c?.last_complete_scope?.modifiedThrough??old.data?.canonical_order_poll_at;
 // A newly connected café has no legacy watermark. Seed the current local
 // business day and use the initial observation time as its recovery start.
 if(!cursor){
  const seed=await checkpoint(db,s,"order","business-date:"+businessDay);
  if(!seed?.last_complete_at)await observeToastOrders(db,orderSource,{businessDate:businessDay},deadlineAt);
 }
 const initial=cursor??new Date(now.getTime()-24*60*minute).toISOString();
 const window=nextOrderWindow(initial,now);
 if(window)await observeToastOrders(db,orderSource,window,deadlineAt);
 const yesterday=addCalendarDays(businessDay,-1);
 const lastClosed=await checkpoint(db,s,"order","business-date:"+yesterday);
 if(!lastClosed?.last_complete_at&&Date.now()<deadlineAt)
  await observeToastOrders(db,orderSource,{businessDate:yesterday},deadlineAt);
}
async function captureMenu(db:SupabaseClient,s:Source,m:Mapping,deadlineAt:number){
 const client=createToastClient(db,s.businessId);
 const adapter=createToastAdapter({db,businessId:s.businessId,restaurantGuid:s.account,
  locationId:m.location_id,deadlineAt,captureSources:true});
 const stream=await openSourceStream(db,s,"menus/v2/menus","publication");
 const grant=()=>client.assertSourceAccess(s.account,"menus");
 const bundle=await readWithSourceAccess(grant,()=>adapter.fetchPublishedCatalogBundle());
 const identifiers=bundle.items.map(item=>({namespace:"pos_item_id",value:item.posItemId,selector:{
  path:item.sourcePath,itemGuid:item.posMetadata?.itemGuid,sizeOptionGuid:item.posMetadata?.sizeOptionGuid,
  sizeOptionPath:item.posMetadata?.sizeOptionPath}}));
 await stream.commit([{key:s.account,payload:bundle.source,updatedAt:bundle.receipt.publicationVersion,identifiers}],null,true);
}
async function capturePayments(db:SupabaseClient,s:Source,date:string,
 field:"paidBusinessDate"|"refundBusinessDate"|"voidBusinessDate",now:Date,deadlineAt:number,timezone:string,closeoutHour:number){
 const archive=toastPaymentArchive(db,{businessId:s.businessId,restaurantGuid:s.account});
 const stream=field+":"+date;
 const list=await checkpoint(db,s,"orders/v2/payments",stream);
 const details=async (ids:string[],observedAt:string)=>{
  const unique=[...new Set(ids.map(x=>x.toLowerCase()))];
  for(let i=0;i<unique.length;i+=100){
   const keys=unique.slice(i,i+100);
   const {data,error}=await db.from("external_sync_checkpoints")
    .select("stream,last_complete_at").eq("business_id",s.businessId).eq("provider","toast")
    .eq("source_account",s.account).eq("resource","orders/v2/payments/{guid}").in("stream",keys);
   if(error)throw error;
   const seen=new Map((data??[]).map(row=>[row.stream,row.last_complete_at]));
   for(const key of keys){
    if(seen.get(key)&&Date.parse(seen.get(key))>=Date.parse(observedAt))continue;
    if(Date.now()>=deadlineAt)return false;
    await archive.detail(key,deadlineAt);
   }
  }
  return true;
 };
 // Do not overwrite a list receipt while its point observations are unfinished.
 if(list?.last_complete_revision&&list.last_complete_at){
  const saved=await archive.list(date,field,20000,deadlineAt,list.last_complete_revision);
  if(!await details(saved.value,list.last_complete_at))return false;
  if(!stale(list,now,date===sourceBusinessDay(now,timezone,closeoutHour)?30*minute:6*60*minute))return true;
 }
 if(Date.now()>=deadlineAt)return false;
 const fresh=await archive.list(date,field,20000,deadlineAt);
 const committed=await checkpoint(db,s,"orders/v2/payments",stream);
 if(!committed?.last_complete_at)throw new ToastApiError("unavailable");
 return details(fresh.value,committed.last_complete_at);
}

/** Single source-only scheduler, using the deployed native poll lease and
 * universal checkpoints. Provider-specific rules are transport/coverage only.
 * No model call and no legacy financial projection. */
export async function runToastSourceTick(db:SupabaseClient,now=new Date(),deadlineAt=Date.now()+60_000){
 const {data,error}=await db.from("toast_location_mappings")
  .select("business_id,restaurant_guid,location_id,toast_time_zone,closeout_hour")
  .not("verified_at","is",null).order("business_id").order("restaurant_guid");
 if(error)throw error;
 let completed=0,failed=0,deferred=0;
 for(const m of (data??[]) as Mapping[]){
  if(Date.now()>=deadlineAt){deferred++;continue;}
  const source={businessId:m.business_id,provider:"toast",account:m.restaurant_guid};
  const credentials=await db.from("toast_api_credentials").select("scopes_available")
   .eq("business_id",m.business_id).neq("state","disconnected").maybeSingle();
  if(credentials.error)throw credentials.error;
  if(!credentials.data)continue;
  if(!m.toast_time_zone||m.closeout_hour==null){failed++;continue;}
  const scopes=(credentials.data.scopes_available??{}) as Record<string,boolean>;
  const args={p_business_id:m.business_id,p_restaurant_guid:m.restaurant_guid,p_kind:"orders"};
  const claim=await db.rpc("toast_claim_poll",args);
  if(claim.error)throw claim.error;
  if(!claim.data){deferred++;continue;}
  const budget=Math.min(deadlineAt,Date.now()+60_000);
  let failure:unknown=null;
  const execute=async(work:()=>Promise<unknown>)=>{
   if(Date.now()>=budget){deferred++;return;}
   try{await work();}catch(e){if(e instanceof SourceRetryDeferred){deferred++;return;}failure??=e;}
  };
  try{
   const businessDay=sourceBusinessDay(now,m.toast_time_zone,m.closeout_hour);
   const yesterday=addCalendarDays(businessDay,-1);
   const adapter=createToastAdapter({db,businessId:m.business_id,restaurantGuid:m.restaurant_guid,
    locationId:m.location_id,deadlineAt:budget,captureSources:true});
   if(scopes.orders!==false)await execute(()=>captureOrders(db,source,m,businessDay,now,budget));
   // All source families use the existing durable checkpoint and last success.
   // Oldest due observation wins; partial payment work resumes on next tick.
   const tasks:{at:number;run:()=>Promise<unknown>}[]=[];
   const add=async(resource:string,stream:string,age:number,run:()=>Promise<unknown>)=>{
    const state=await checkpoint(db,source,resource,stream);
    if(state?.active_observation_id||stale(state,now,age))
      tasks.push({at:state?.last_complete_at?Date.parse(state.last_complete_at):0,run});
   };
   if(scopes.labor!==false){
    const attendance=await checkpoint(db,source,"labor/v1/timeEntries","modified");
    const params=new URLSearchParams(attendance?.last_complete_scope?.query??"");
    const oldEnd=params.get("modifiedEndDate");
    // Preserve the last completed native attendance window rather than resetting history.
    const from=oldEnd?Date.parse(oldEnd.replace(/([+-]\d{2})(\d{2})$/,"$1:$2")):now.getTime()-dayMs;
    if(!Number.isFinite(from))throw new ToastApiError("invalid_response");
    if(from<now.getTime())await add("labor/v1/timeEntries","modified",10*minute,()=>adapter.fetchAttendanceChanges({
      since:new Date(from-2*minute),until:new Date(Math.min(now.getTime(),from+dayMs))}));
    await add("labor/v1/employees","current",dayMs,()=>adapter.fetchLaborEmployeeSources());
    await add("labor/v1/jobs","current",dayMs,()=>adapter.fetchLaborJobSources());
    await add("labor/v1/shifts","range",dayMs,()=>adapter.fetchScheduledShifts({
      since:new Date(now.getTime()-dayMs),until:new Date(now.getTime()+6*dayMs)}));
   }
   if(scopes.menus!==false)await add("menus/v2/menus","publication",dayMs,()=>captureMenu(db,source,m,budget));
   await add("restaurants/v1/restaurants/{restaurantGUID}","current",dayMs,()=>refreshToastRestaurantInfo(db,m.business_id,m.restaurant_guid,{deadlineAt:budget}));
   if(scopes.orders!==false)for(const date of [yesterday,businessDay])for(const field of ["paidBusinessDate","refundBusinessDate","voidBusinessDate"] as const){
    // List age alone is not proof of complete point details. Revisit every tick.
    const state=await checkpoint(db,source,"orders/v2/payments",field+":"+date);
    tasks.push({at:state?.last_complete_at?Date.parse(state.last_complete_at):0,
      run:()=>capturePayments(db,source,date,field,now,budget,m.toast_time_zone,m.closeout_hour)});
   }
   for(const task of tasks.sort((a,b)=>a.at-b.at)){
    if(Date.now()>=budget)break;
    await execute(task.run);
   }
   await execute(()=>syncToastOperationalSources(db,{businessId:m.business_id,restaurantGuid:m.restaurant_guid,
    locationId:m.location_id,timezone:m.toast_time_zone,closeoutHour:m.closeout_hour},now,budget));
   await execute(()=>refreshToastConfiguration(db,source,now,budget,scopes));
  }catch(e){failure??=e;}
  finally{
   const category=failure instanceof ToastApiError?failure.category:failure?"unavailable":null;
   const released=await db.rpc("toast_finish_poll",{...args,p_nonce:claim.data,p_cursor_at:null,
    p_success:!failure,p_retry_after:failure instanceof ToastApiError?failure.retryAt??null:null,p_failure:category});
   if(released.error||released.data!==true)throw new ToastApiError("unavailable");
  }
  if(failure)failed++;else completed++;
 }
 return {completed,failed,deferred};
}
