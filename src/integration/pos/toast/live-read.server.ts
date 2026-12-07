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
// The saved connection uses the source family's keys from operationalArchive.server.ts.
const permissionKeys:Readonly<Record<string,string>>={
  "restaurant-availability":"availability",
  "ordermgmt-config":"ordering",
};
function connectionPermissions(endpoint:string) {
  const family=endpoint.split("/")[0];
  const permission=permissionKeys[family];
  return permission?[family,permission]:[family];
}
const queryNames = new Set(["businessDate","startDate","endDate","modifiedStartDate","modifiedEndDate","page","pageSize","pageToken","lastModified","includeArchived","includeDeleted","includeMissedBreaks","timeEntryIds"]);


// Provider request semantics transcribed from Toast's published operation
// reference. Describes transport, not business calculations or agent workflow.
const dateFormat="ISO-8601 with milliseconds and numeric offset, e.g. 2018-11-14T01:00:00.000-0000; URL encoding handled by transport.";
const dayFormat="Business date in yyyymmdd, using restaurant closeout hour.";
const orderParameters={
  businessDate:dayFormat,startDate:"Inclusive modified timestamp. "+dateFormat,
  endDate:"Exclusive modified timestamp. "+dateFormat,
  page:"One-based page number (first page 1).",pageSize:"Integer 1–100."
};
const requestContracts:Record<string,unknown>={
 "orders/v2/ordersBulk":{query:orderParameters,selection:"Either one businessDate (opened/promised business day), or both startDate and endDate (order modification time; not order creation time). Historical modified-date intervals at most one month, requests spaced 5–10 seconds.",pagination:"Follow the provider Link response header rel=next using the returned nextPageQuery. This endpoint has no last link or total-result-count header; absence of rel=next is terminal even when the current page is full.",response:"Array of Order objects with checks, selections, payments and other original source fields."},
 "config/v2/menuItems":{query:{lastModified:dateFormat},pagination:"Use pageToken from the prior Toast-Next-Page-Token response header. Absence of the header is terminal.",response:"Array of MenuItem objects with their original source fields."},
 "kitchen/v1/published/prepStations":{query:{lastModified:dateFormat},pagination:"Use pageToken from the prior Toast-Next-Page-Token response header. Absence of the header is terminal.",response:"Array of PrepStation objects with their original source fields."},
 "orders/v2/orders":{query:orderParameters,deprecated:true,response:"Array of order identifiers, not detailed orders."},
 "labor/v1/timeEntries":{query:{businessDate:dayFormat,startDate:"Inclusive clock-in timestamp. "+dateFormat,endDate:"Exclusive clock-in timestamp. "+dateFormat,modifiedStartDate:dateFormat,modifiedEndDate:dateFormat,includeArchived:"Boolean string true/false; applicable to clock-in date ranges.",includeMissedBreaks:"Boolean string true/false; includes reported missed breaks in breaks array.",timeEntryIds:"One entry identifier (GUID)."},selection:"One businessDate, both startDate and endDate, both modifiedStartDate and modifiedEndDate, or timeEntryIds. Date range at most one month.",response:"Array of TimeEntry objects; inDate/outDate, businessDate, regularHours, overtimeHours, hourlyWage, employeeReference, breaks (paid, missed, waived, inDate, outDate), deleted, tips. Not a payroll register."},
 "labor/v1/shifts":{query:{startDate:dateFormat,endDate:dateFormat},selection:"Both dates; period at most one month.",response:"Scheduled shifts, not actual clock-in and break records."},
 "labor/v1/employees":{query:{},response:"Employee records for verified restaurant."},
 "cashmgmt/v1/deposits":{query:{businessDate:dayFormat},response:"Deposits recorded during one business day."},
 "cashmgmt/v1/entries":{query:{businessDate:dayFormat},response:"Cash entries recorded during one business day."}
};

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
  const fixedPage=operation.endpoint==="orders/v2/ordersBulk";
  const tokenPage=Boolean(operation.page)&&!fixedPage;
  const query=new URLSearchParams();
  for(const [key,value] of Object.entries(input.query??{})){
    if(!queryNames.has(key))throw new ToolFailure("Unsupported Toast query parameter: "+key);
    if((key==="page"||key==="pageSize")&&!fixedPage)
      throw new ToolFailure("This Toast operation uses pageToken pagination, not page/pageSize.");
    if(key==="pageToken"&&!tokenPage)
      throw new ToolFailure("This Toast operation does not use pageToken pagination.");
    if((key==="page"||key==="pageSize")&&(!/^\d+$/.test(value)||Number(value)<1||(key==="pageSize"&&Number(value)>100)))
      throw new ToolFailure("Invalid Toast pagination parameter.");
    if(key==="pageToken"&&!value)throw new ToolFailure("Invalid Toast page token.");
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
      const [{data,error},configuration]=await Promise.all([
        db.from("toast_location_mappings").select("restaurant_guid,toast_time_zone,closeout_hour")
          .eq("business_id",businessId).not("verified_at","is",null),
        client.sourceConfiguration(),
      ]);
      if(error)throw new ToolFailure("The verified Toast locations could not be retrieved.");
      const locations=configuration?data??[]:[];
      // Toast decides effective entitlement for scopes without a recorded denial.
      const available=locations.length?operations.filter(op=>
        connectionPermissions(op.endpoint).every(permission=>configuration?.scopes_available?.[permission]!==false)
      ):[];
      return {locations,operations:available.map(op=>({
        operation:op.endpoint,scope:op.scope,pagination:!!op.page,
        paginationMode:op.page?(op.endpoint==="orders/v2/ordersBulk"?"fixed-page-link":"page-token"):null,
        continuationHeader:op.page?(op.endpoint==="orders/v2/ordersBulk"?"Link; rel=next":"Toast-Next-Page-Token"):null,
        continuationQuery:op.page?(op.endpoint==="orders/v2/ordersBulk"?"page and pageSize":"pageToken"):null,
        documentation:op.doc,requestContract:requestContracts[op.endpoint]??null
      })),
        source:"Live Toast API"};
    },
    read:async input=>{
      const {operation,path}=toastReadPath(input);
      // The existing provider credential version/location fence is checked
      // before and after transport; the existing MCP release fence separately
      // rechecks employee authorization before returning the response.
      const permissions=connectionPermissions(operation.endpoint);
      try{
        const before=await client.assertSourceAccess(input.restaurantId,...permissions);
        let meta:{status:number;nextPageToken:string|null;nextPageQuery:Record<string,string>|null}|undefined;
        const payload=await client.request(path,input.restaurantId,z.unknown(),{
          deadlineAt:Date.now()+45_000,pinCredential:true,
          paginationMode:operation.page&&operation.endpoint!=="orders/v2/ordersBulk"?"page-token":undefined,
          onResponse:value=>{meta=value;}
        });
        if(before!==await client.assertSourceAccess(input.restaurantId,...permissions))
          throw new ToolFailure("The Toast connection authorization changed.");
        return {source:"Live Toast API",operation:operation.endpoint,restaurantId:input.restaurantId,
          retrievedAt:new Date().toISOString(),status:meta?.status,
          nextPageToken:meta?.nextPageToken??null,nextPageQuery:meta?.nextPageQuery??null,
          hasMore:Boolean(meta?.nextPageToken||meta?.nextPageQuery),
          paginationMode:operation.page?(operation.endpoint==="orders/v2/ordersBulk"?"fixed-page-link":"page-token"):null,
          payload:retainProviderPayload(payload)};
      }catch(error){
        if(error instanceof ToastApiError){
          if(error.category==="pagination_invalidated")
            throw new ToolFailure("Toast API pagination_invalidated (HTTP 409): configuration changed during page-token pagination; restart this operation from the first page without pageToken.");
          throw new ToolFailure("Toast API "+error.category+
            (error.status?" (HTTP "+error.status+")":"")+(error.retryAt?"; retry after "+error.retryAt:""));
        }
        throw error;
      }
    }
  };
}
