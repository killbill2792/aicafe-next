import "server-only";
import {createClient} from "@supabase/supabase-js";
import {z} from "zod";
import {ToolFailure,type ToastLiveInput,type ToastLiveTools} from "../../business-mcp";
import {retainProviderPayload} from "../externalData/retainPayload";
import {toastAccount,toastSignInOrigin,type ToastAccount} from "./account.server";
import {createToastClient,GUID,reconcileSavedToastConnections,ToastApiError} from "./client";
import {TOAST_GENERATED_TOOLS,TOAST_KITCHEN_SPEC_GAPS,TOAST_LIVE_READ_OPERATIONS} from "./readOperations";
import {sourceBusinessDay} from "../../../application/cafe-clock";
import {buildHttpRequest} from "mcp-from-openapi";

// Reuse the supported location-scoped inventory exposed as fixed MCP tools.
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
// Legacy query boundary only for the three documented Kitchen specification gaps.
const kitchenQueryNames = new Set(["businessDate","startDate","endDate","modifiedStartDate","modifiedEndDate","page","pageSize","pageToken","lastModified","includeArchived","includeDeleted","includeMissedBreaks","timeEntryIds"]);


// OpenAI shows a model only the start and end of a direct tool result over about 65,000 characters,
// while code in a program receives it whole. Toast orders are ~10,000 characters each, so most order
// pages exceed it; the result says so where the model reads it (docs/toast-live-pagination-investigation.md).
const DIRECT_READ_LIMIT=60_000;

// Provider request semantics transcribed from Toast's published operation
// reference. Describes transport, not business calculations or agent workflow.
/** Transport-only validation: no arbitrary URL, host, method, location or
 * credential override. Native Toast interprets the actual provider parameters. */
export function toastReadPath(operationName:string,input:ToastLiveInput) {
  const operation=TOAST_LIVE_READ_OPERATIONS.find(op=>op.endpoint===operationName);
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
  const generated=TOAST_GENERATED_TOOLS[operation.endpoint];
  if(generated){
    const args:Record<string,unknown>={};
    const queryParameters=new Map(generated.mapper.filter(m=>m.type==="query").map(m=>[m.key,m]));
    for(const [key,value] of Object.entries(input.query??{})){
      const parameter=queryParameters.get(key);
      if(!parameter)throw new ToolFailure("Unsupported Toast query parameter: "+key);
      if((key==="page"||key==="pageSize")&&(!/^\d+$/.test(String(value))||Number(value)<1||(key==="pageSize"&&Number(value)>100)))
        throw new ToolFailure("Invalid Toast pagination parameter.");
      if(key==="pageToken"&&!value)throw new ToolFailure("Invalid Toast page token.");
      if(operation.endpoint==="labor/v1/shifts"&&(key==="startDate"||key==="endDate")){
        // Shifts rejects otherwise equivalent ISO instants without UTC milliseconds.
        const iso=String(value).replace(/([+-]\d\d)(\d\d)$/,"$1:$2").replace(/(\.\d{3})0+(?=Z|[+-])/,"$1");
        if(!z.iso.datetime({offset:true}).safeParse(iso).success||/\.\d{4}/.test(iso)||!Number.isFinite(Date.parse(iso)))
          throw new ToolFailure("Invalid Toast shift timestamp. A time zone and at most millisecond precision are required.");
        args[parameter.inputKey]=new Date(iso).toISOString();
      }else args[parameter.inputKey]=value;
    }
    for(const parameter of generated.mapper){
      if(parameter.type==="header")args[parameter.inputKey]=input.restaurantId;
      if(parameter.type==="path")args[parameter.inputKey]=operation.scope==="restaurant"?input.restaurantId:input.entityId;
    }
    // Pure upstream serialization; the existing secured client alone transmits.
    const prefix=operation.path.split("/").slice(0,-(generated.metadata.path.split("/").length-1)).join("/");
    const built=buildHttpRequest(generated,args,{baseUrl:"https://toast.invalid"+prefix});
    const url=new URL(built.url);
    if(built.method!=="GET"||url.origin!=="https://toast.invalid"||url.pathname!==path||url.hash)
      throw new ToolFailure("The generated Toast request does not match the authorized operation.");
    return {operation,path:url.pathname+url.search};
  }
  if(!TOAST_KITCHEN_SPEC_GAPS.has(operation.endpoint))throw new ToolFailure("The official Toast operation is unavailable.");
  const fixedPage=operation.endpoint==="orders/v2/ordersBulk";
  const tokenPage=Boolean(operation.page)&&!fixedPage;
  const query=new URLSearchParams();
  for(const [key,value] of Object.entries(input.query??{})){
    if(!kitchenQueryNames.has(key)||typeof value!=="string")throw new ToolFailure("Unsupported Toast query parameter: "+key);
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

function serviceDatabase() {
  const url=process.env.NEXT_PUBLIC_SUPABASE_URL,key=process.env.SUPABASE_SERVICE_ROLE;
  if(!url||!key||!process.env.TOKEN_ENCRYPTION_KEY)throw new ToolFailure("The Toast connection is not configured.");
  return createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
}

/** Expire saved Toast connections that no longer match Supabase (every-minute lifecycle cron). */
export async function reconcileToastConnections() {
  // A deployment without the Toast connection has nothing saved to expire.
  if(!process.env.NEXT_PUBLIC_SUPABASE_URL||!process.env.SUPABASE_SERVICE_ROLE||!process.env.TOKEN_ENCRYPTION_KEY)return [];
  return reconcileSavedToastConnections(serviceDatabase());
}

/** What a failed read says. A fault in AI Cafe's own saved connection is not an answer from Toast. */
export function toastFailureText(error:ToastApiError) {
  if(error.category==="pagination_invalidated")
    return "Toast API pagination_invalidated (HTTP 409): configuration changed during page-token pagination; restart this operation from the first page without pageToken.";
  if(error.category==="saved_connection_unavailable")
    return "AI Cafe could not read its own saved Toast connection just now. This is not an answer from Toast, and it does not mean Toast is disconnected.";
  return "Toast API "+error.category+(error.status?" (HTTP "+error.status+")":"")+(error.retryAt?"; retry after "+error.retryAt:"");
}

/** The owner's side of the same connection. */
export function configuredToastAccount(businessId:string):ToastAccount {
  return toastAccount(serviceDatabase(),businessId,toastSignInOrigin());
}

export function configuredToastLiveRead(businessId:string):ToastLiveTools {
  const client=createToastClient(serviceDatabase(),businessId);
  return {
    locations:async()=>{
      let saved:Awaited<ReturnType<typeof client.verifiedLocations>>;
      try { saved=await client.verifiedLocations(); }
      catch(error) {
        throw new ToolFailure(error instanceof ToastApiError&&error.category==="saved_connection_unavailable"?toastFailureText(error)
          :"The verified Toast locations could not be retrieved.");
      }
      const now=new Date();
      const locations=saved.configuration?saved.locations.map(({restaurant_guid,toast_time_zone:zone,closeout_hour:hour})=>{
        // Missing or obsolete configuration cannot establish a reporting day.
        let businessDate: string | null = null;
        if(zone && Number.isInteger(hour)){
          try { businessDate=sourceBusinessDay(now,zone,hour!).replaceAll("-",""); }
          catch(error){ if(!(error instanceof RangeError)) throw error; }
        }
        return {restaurant_guid,toast_time_zone:zone,closeout_hour:hour,businessDate};
      }):[];
      return {locations,asOf:now.toISOString(),source:"Live Toast API"};
    },
    sourceAccess:(operation,restaurantId)=>client.assertSourceAccess(restaurantId,...connectionPermissions(operation)),
    read:async(operationName,input,onAccess)=>{
      const {operation,path}=toastReadPath(operationName,input);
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
        onAccess?.(before);
        const retained=retainProviderPayload(payload);
        const size=JSON.stringify(retained).length;
        return {...(size>DIRECT_READ_LIMIT?{directRead:"This result is "+size+" characters. A direct call shows only its first and last "+
            "~32,000, so most records are missing from it. Count, total or list these records by reading the pages from a program."}:{}),
          source:"Live Toast API",operation:operation.endpoint,restaurantId:input.restaurantId,
          retrievedAt:new Date().toISOString(),status:meta?.status,
          nextPageToken:meta?.nextPageToken??null,nextPageQuery:meta?.nextPageQuery??null,
          hasMore:Boolean(meta?.nextPageToken||meta?.nextPageQuery),
          paginationMode:operation.page?(operation.endpoint==="orders/v2/ordersBulk"?"fixed-page-link":"page-token"):null,
          payload:retained};
      }catch(error){
        if(error instanceof ToastApiError)throw new ToolFailure(toastFailureText(error));
        throw error;
      }
    }
  };
}
