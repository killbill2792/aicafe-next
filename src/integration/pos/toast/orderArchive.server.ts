import "server-only";
import type {SupabaseClient} from "@supabase/supabase-js";
import {z} from "zod";
import {synchronizeSource, type SourceRecord} from "../externalData/archive.server";
import {createToastClient,GUID,ToastApiError,toToastTimestamp} from "./client";
import {sourceBusinessDay} from "./sourceDates";

type Scope = {businessDate:string} | {modifiedFrom:string;modifiedThrough:string};
type OrderSource={businessId:string;account:string;timezone?:string;closeoutHour?:number};
const order = z.looseObject({guid:GUID,businessDate:z.number().int().nullish(),openedDate:z.string().nullish(),
  modifiedDate:z.string(),restaurantGuid:GUID.nullish()});
const pageSchema=z.array(order).max(100);
const daySchema=z.iso.date();
const dateOf=(value:number)=>daySchema.parse(String(value).replace(/^(\d{4})(\d{2})(\d{2})$/,"$1-$2-$3"));
const timeOf=(value:string)=> {
  const n=Date.parse(value.replace(/([+-]\d{2})(\d{2})$/,"$1:$2"));
  if(!Number.isFinite(n))throw new ToastApiError("invalid_response");
  return n;
};
type Identity={source_key:string;capture_key:string;source_updated_at:string|null;
  source_context:Record<string,unknown>|null;payload:unknown};

/** Uses the already deployed universal archive and checkpoint contract.
 * No normalized order, sale total, fee estimate, rollup, or derived job.
 * Activate only after the legacy writer is stopped and identity parity is proven. */
export async function observeToastOrders(db:SupabaseClient,source:OrderSource,
  window:Scope,deadlineAt:number,client=createToastClient(db,source.businessId)) {
  GUID.parse(source.businessId);GUID.parse(source.account);
  const daily="businessDate" in window;
  const scope:Record<string,string>=daily
    ? {businessDate:daySchema.parse(window.businessDate)}
    : {modifiedFrom:new Date(timeOf(window.modifiedFrom)).toISOString(),
       modifiedThrough:new Date(timeOf(window.modifiedThrough)).toISOString()};
  if(!daily && timeOf(scope.modifiedFrom)>=timeOf(scope.modifiedThrough))
    throw new ToastApiError("invalid_response");
  const stream=daily?"business-date:"+scope.businessDate:"modified-orders";
  return synchronizeSource(db,{businessId:source.businessId,account:source.account,provider:"toast"},{
    capability:{resource:"order",permission:"orders"},stream,
    scope,mode:daily?"window":"incremental",
    authorize:()=>client.assertSourceAccess(source.account,"orders"),
    observe:async(cursor,observed)=>{
      const page=cursor===null?1:Number(cursor);
      if(!Number.isSafeInteger(page)||page<1||Date.now()>=deadlineAt)
        throw new ToastApiError("timeout");
      const query=new URLSearchParams({pageSize:"100",page:String(page)});
      if(daily)query.set("businessDate",daySchema.parse(observed.businessDate).replaceAll("-",""));
      else {
        const from=timeOf(observed.modifiedFrom),through=timeOf(observed.modifiedThrough);
        if(from>=through)throw new ToastApiError("invalid_response");
        // toToastTimestamp is already URI-encoded; URLSearchParams performs the encoding here.
        query.set("startDate",decodeURIComponent(toToastTimestamp(new Date(from))));
        query.set("endDate",decodeURIComponent(toToastTimestamp(new Date(through))));
      }
      const rows=await client.request("/orders/v2/ordersBulk?"+query,source.account,pageSchema,{deadlineAt});
      const keys=[...new Set(rows.map(row=>row.guid.toLowerCase()))];
      const existing=new Map<string,Identity>();
      if(keys.length) {
        const {data,error}=await db.from("external_records")
          .select("source_key,capture_key,source_updated_at,source_context,payload")
          .eq("business_id",source.businessId).eq("provider","toast")
          .eq("source_account",source.account).eq("entity","order")
          .is("superseded_by",null).in("source_key",keys);
        if(error)throw error;
        for(const row of (data??[]) as Identity[]) {
          if(!row.capture_key||existing.has(row.source_key))
            throw new ToastApiError("invalid_response");
          existing.set(row.source_key,row);
        }
      }
      const records:SourceRecord[]=rows.map(row=>{
        const key=row.guid.toLowerCase(),modified=timeOf(row.modifiedDate);
        // The previous source parser used the verified café cutoff for orders
        // where Toast omits businessDate. Keep the original JSON unchanged.
        const day=row.businessDate!=null?dateOf(row.businessDate):
          row.openedDate&&source.timezone&&source.closeoutHour!=null?
            sourceBusinessDay(new Date(timeOf(row.openedDate)),source.timezone,source.closeoutHour):null;
        if(!day)throw new ToastApiError("invalid_response");
        if(row.restaurantGuid&&row.restaurantGuid.toLowerCase()!==source.account.toLowerCase())
          throw new ToastApiError("unauthorized_location");
        if(daily ? day!==observed.businessDate :
          modified<timeOf(observed.modifiedFrom)||modified>timeOf(observed.modifiedThrough))
          throw new ToastApiError("invalid_response");
        const prior=existing.get(key);
        // Historical originals may have no indexed source_updated_at. Never
        // overwrite newer provider evidence just because the index is absent.
        if(prior&&!prior.source_updated_at) {
          const legacy=z.object({modifiedDate:z.string()}).safeParse(prior.payload);
          if(!legacy.success||timeOf(legacy.data.modifiedDate)>modified)
            throw new ToastApiError("invalid_response");
        }
        return {key,payload:row,updatedAt:new Date(modified).toISOString(),
          archiveIdentity:{archive_key:prior?.capture_key,restaurant_guid:source.account,
            entity_guid:key,business_date:day,context:prior?.source_context??undefined}};
      });
      return {records,next:rows.length===100?String(page+1):null};
    },
    failure:error=>({status:error instanceof ToastApiError
      ? error.status===401||error.status===403||error.category==="unauthorized_location"
        ? "permission_required" : error.category==="invalid_response" ? "incomplete" : "unavailable"
      : "unavailable",
      retryAt:error instanceof ToastApiError?error.retryAt:undefined,
      resetCursor:error instanceof ToastApiError&&error.status===400}),
  });
}
