import "server-only";
import type {SupabaseClient} from "@supabase/supabase-js";
import {ToolFailure} from "../../business-mcp";
import {decryptToken,encryptToken} from "../security/tokenCrypto";
import {checkToastKeys,createToastClient,ToastApiError,trustedToastOrigin,type ToastConnectionCache} from "./client";

/** Toast's answers that are about the keys or the location, not about whether Toast can be reached. */
const refused:ReadonlySet<string>=new Set(["authentication","missing_permissions","missing_scope_or_location","unauthorized_location","not_configured"]);
/** What the application passes on to the owner's page, and what it asks for (`ToastConnectionSummary` and `ToastConnectionInput` there). */
type Connection={state:"disconnected"|"connected"|"needs-reconnect"|"unreachable";locations?:{id:string;name:string}[];saved?:boolean};
type Change={action:"reconnect"}|{action:"connect";clientId:string;clientSecret:string;locations:{id:string;restaurantId:string}[]};
/** Runs the writes of a change while the person who asked for it is still allowed to make it. */
type Commit=<T>(write:()=>Promise<T>)=>Promise<T>;
type Saved={state:string;client_id:string;client_secret_enc:string;api_origin:string};

/** The café's Toast connection as its owner sees and changes it. The rows are the ones every read already uses
 * (`createToastClient`), so a change reaches the employees' next read. Keys are kept encrypted and never returned. */
export function toastAccount(db:SupabaseClient,businessId:string,origin:string,cache?:ToastConnectionCache) {
  const client=createToastClient(db,businessId,cache);
  const unreadable=()=>new ToolFailure("AI Cafe could not reach its own saved connection just now. Nothing changed. Try again in a moment.");
  async function saved() {
    const [credential,locations,mappings]=await Promise.all([
      db.from("toast_api_credentials").select("state,client_id,client_secret_enc,api_origin").eq("business_id",businessId).maybeSingle(),
      db.from("locations").select("id,name").eq("business_id",businessId).order("name"),
      db.from("toast_location_mappings").select("location_id,restaurant_guid,verified_at").eq("business_id",businessId),
    ]);
    if(credential.error||locations.error||mappings.error)throw unreadable();
    return {credential:credential.data as Saved|null,locations:(locations.data??[]) as {id:string;name:string}[],
      mappings:(mappings.data??[]) as {location_id:string;restaurant_guid:string;verified_at:string|null}[]};
  }
  type Found=Awaited<ReturnType<typeof saved>>;
  const off=({credential,locations,mappings}:Found):Connection=>
    ({state:"disconnected",locations,saved:!!credential&&mappings.length>0});
  async function stateOf(found:Found):Promise<Connection> {
    const {credential,locations,mappings}=found;
    if(!credential||credential.state==="disconnected")return off(found);
    const verified=mappings.filter(mapping=>mapping.verified_at);
    if(!verified.length)return {state:"needs-reconnect",locations};
    try {
      for(const {restaurant_guid} of verified)await client.fetchRestaurantInfo(restaurant_guid,false,Date.now()+8_000);
      return {state:"connected",locations};
    } catch(error) {
      if(!(error instanceof ToastApiError))throw error;
      return {state:refused.has(error.category)?"needs-reconnect":"unreachable",locations};
    }
  }
  /** Asked of Toast now, not remembered. A database that doesn't answer says nothing about the connection either. */
  async function status():Promise<Connection> {
    let found:Found;
    try { found=await saved(); } catch { return {state:"unreachable"}; }
    return stateOf(found);
  }
  async function connect(input:Change,commit:Commit):Promise<Connection> {
    const found=await saved(), {credential,mappings}=found;
    let locations=found.locations;
    const {state}=await stateOf(found);
    if(state==="connected")throw new ToolFailure("Toast is already connected. Disconnect it before you use other keys.");
    if(state==="unreachable")throw new ToolFailure("Toast could not be reached just now. Nothing changed. Try again in a moment.");
    const keys=input.action==="connect"?{id:input.clientId,secret:input.clientSecret}:undefined;
    if(!keys&&(!credential||credential.state!=="disconnected"||!mappings.length))throw new ToolFailure("There are no saved Toast keys to connect again. Enter them below.");
    const chosen=input.action==="connect"?input.locations.map(({id,restaurantId})=>({location_id:id,restaurant_guid:restaurantId.toLowerCase()}))
      :mappings.map(({location_id,restaurant_guid})=>({location_id,restaurant_guid}));
    // One the app has no address for yet is named by Toast. Any other has to be this café's own.
    const unnamed=!locations.length&&chosen.length===1&&!chosen[0].location_id;
    if(!unnamed&&(!chosen.length||chosen.some(({location_id})=>!locations.some(({id})=>id===location_id))))
      throw new ToolFailure("Choose which of the café's locations this is.");
    const address=credential?.api_origin??origin;
    let answers:Awaited<ReturnType<typeof checkToastKeys>>;
    try {
      answers=await checkToastKeys(address,keys?.id??credential!.client_id,keys?.secret??decryptToken(credential!.client_secret_enc),chosen.map(({restaurant_guid})=>restaurant_guid));
    } catch(error) {
      if(!(error instanceof ToastApiError))throw error;
      throw new ToolFailure(!refused.has(error.category)?"Toast could not be reached just now. Nothing changed. Try again in a moment."
        :error.category==="unauthorized_location"?"Toast accepted the keys, but they don't open this location. Check the location GUID, and that the keys in Toast include this location and the restaurants permission."
        :keys?"Toast didn't accept this client ID and client secret. Check both and try again."
        :"Toast no longer accepts the saved keys. Enter new ones from Toast.");
    }
    await commit(async()=>{
      if(unnamed){
        const {data,error}=await db.from("locations").insert({business_id:businessId,name:answers[0].name||"Café",timezone:answers[0].timeZone}).select("id,name").single();
        if(error||!data)throw unreadable();
        locations=[data as {id:string;name:string}];
        chosen[0].location_id=locations[0].id;
      }
      if(keys){
        const {error}=await db.rpc("toast_save_configuration",{p_business_id:businessId,p_origin:address,p_client_id:keys.id,
          p_secret_enc:encryptToken(keys.secret),p_mappings:chosen});
        if(error)throw /dependent Toast facts/.test(error.message)
          ?new ToolFailure("This café already has history from another Toast location. Use that location's GUID."):unreadable();
      }
      const at=new Date().toISOString();
      for(const {guid,timeZone,closeoutHour} of answers){
        const {error}=await db.from("toast_location_mappings").update({verified_at:at,toast_time_zone:timeZone,closeout_hour:closeoutHour,info_refreshed_at:at})
          .eq("business_id",businessId).eq("restaurant_guid",guid);
        if(error)throw unreadable();
      }
      // Last, so that nobody reads through a connection whose location isn't confirmed. New keys have permissions of their own.
      const {error}=await db.from("toast_api_credentials").update({state:"verified",last_verified_at:at,last_error_category:null,retry_after:null,
        updated_at:at,...(keys?{scopes_available:{}}:{})}).eq("business_id",businessId);
      await client.forget();
      if(error)throw unreadable();
    });
    return {state:"connected",locations};
  }
  /** Ends every read at once and drops the running sign-in. The keys stay, encrypted, so that the owner can connect again. */
  async function disconnect(commit:Commit):Promise<Connection> {
    return commit(async()=>{
      const found=await saved();
      if(found.credential&&found.credential.state!=="disconnected"){
        const {error}=await db.from("toast_api_credentials").update({state:"disconnected",bearer_token_enc:null,bearer_expires_at:null,
          auth_lease_until:null,auth_lease_nonce:null,updated_at:new Date().toISOString()}).eq("business_id",businessId);
        await client.forget();
        if(error)throw unreadable();
      }
      return off(found);
    });
  }
  return {status,connect,disconnect};
}
export type ToastAccount=ReturnType<typeof toastAccount>;

/** The first host the deployment allows is where a café that never connected signs in. */
export function toastSignInOrigin(allowed=process.env.TOAST_ALLOWED_API_HOSTS??"") {
  return trustedToastOrigin(allowed.split(",")[0].trim(),allowed);
}
