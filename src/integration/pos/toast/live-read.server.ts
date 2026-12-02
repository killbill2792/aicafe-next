import "server-only";
import {createClient} from "@supabase/supabase-js";
import {z} from "zod";
import {ToolFailure,type ToastLiveInput,type ToastLiveTools} from "../../business-mcp";
import {retainProviderPayload} from "../externalData/retainPayload";
import {createToastClient,GUID,ToastApiError} from "./client";
import {TOAST_READ_ENDPOINTS} from "./readOperations";

// Reuse the existing official operation inventory; account-wide, authentication,
// report-request and integration-owned operations are not location-scoped reads.
const locationFamilies = /^(orders|menus|config|labor|cashmgmt|stock|kitchen|packaging|restaurant-availability|ordermgmt-config)\//;
const operations = TOAST_READ_ENDPOINTS.filter(op =>
  op.scope !== "unsupported" && op.scope !== "era_request" &&
  (locationFamilies.test(op.endpoint) || op.endpoint === "restaurants/v1/restaurants/{restaurantGUID}"));
const queryNames = new Set(["businessDate","startDate","endDate","modifiedStartDate","modifiedEndDate","page","pageSize","pageToken","lastModified","includeArchived","includeDeleted","includeMissedBreaks","timeEntryIds"]);

/** Transport-only validation: no arbitrary URL, host, method, location or
 * credential override. Native Toast interprets the actual provider parameters. */
export function toastReadPath(input:ToastLiveInput) {
  const operation=operations.find(op=>op.endpoint===input.operation);
  if(!operation||!GUID.safeParse(input.restaurantId).success)
    throw new ToolFailure("The requested Toast operation or restaurant is unavailable.");
  let path=operation.path;
  if(operation.scope==="restaurant")path=path.replace("{restaurantGUID}",input.restaurantId);
  else if(operation.scope==="id"){
    if(!input.entityId||!GUID.safeParse(input.entityId).success)
      throw new ToolFailure("This Toast operation requires a provider entity GUID.");
    path=path.replace(/\{[^}]+\}/,input.entityId);
  }else if(input.entityId)throw new ToolFailure("This Toast operation does not use an entity GUID.");
  if(path.includes("{"))throw new ToolFailure("The requested Toast operation is unavailable.");
  const query=new URLSearchParams();
  for(const [key,value] of Object.entries(input.query??{})){
    if(!queryNames.has(key))throw new ToolFailure("Unsupported Toast query parameter: "+key);
    if((key==="page"||key==="pageSize")&&(!/^\d+$/.test(value)||Number(value)<1||(key==="pageSize"&&Number(value)>100)))
      throw new ToolFailure("Invalid Toast pagination parameter.");
    query.set(key,value);
  }
  return {operation,path:path+(query.size?"?"+query.toString():"")};
}

export function configuredToastLiveRead(businessId:string):ToastLiveTools {
  const url=process.env.NEXT_PUBLIC_SUPABASE_URL,key=process.env.SUPABASE_SERVICE_ROLE;
  if(!url||!key||!process.env.TOKEN_ENCRYPTION_KEY)throw new ToolFailure("The Toast connection is not configured.");
  const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  const client=createToastClient(db,businessId);
  return {
    operations:async()=>{
      const {data,error}=await db.from("toast_location_mappings")
        .select("restaurant_guid,toast_time_zone,closeout_hour")
        .eq("business_id",businessId).not("verified_at","is",null);
      if(error)throw new ToolFailure("The verified Toast locations could not be retrieved.");
      return {locations:data??[],operations:operations.map(op=>({operation:op.endpoint,scope:op.scope,pagination:!!op.page,documentation:op.doc})),
        source:"Live Toast API"};
    },
    read:async input=>{
      const {operation,path}=toastReadPath(input);
      // The existing provider credential version/location fence is checked
      // before and after transport; the existing MCP release fence separately
      // rechecks employee authorization before returning the response.
      const permission=operation.endpoint.split("/")[0];
      try{
        const before=await client.assertSourceAccess(input.restaurantId,permission);
        let meta:{status:number;nextPageToken:string|null}|undefined;
        const payload=await client.request(path,input.restaurantId,z.unknown(),{
          deadlineAt:Date.now()+45_000,onResponse:value=>{meta=value;}
        });
        if(before!==await client.assertSourceAccess(input.restaurantId,permission))
          throw new ToolFailure("The Toast connection authorization changed.");
        return {source:"Live Toast API",operation:operation.endpoint,restaurantId:input.restaurantId,
          retrievedAt:new Date().toISOString(),status:meta?.status,nextPageToken:meta?.nextPageToken??null,
          payload:retainProviderPayload(payload)};
      }catch(error){
        if(error instanceof ToastApiError)throw new ToolFailure("Toast API "+error.category+
          (error.status?" (HTTP "+error.status+")":"")+(error.retryAt?"; retry after "+error.retryAt:""));
        throw error;
      }
    }
  };
}
