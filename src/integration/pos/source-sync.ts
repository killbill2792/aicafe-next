import "server-only";
import {createClient} from "@supabase/supabase-js";
import {runToastSourceTick} from "./toast/sourceSync.server";
import {verifyStagedToastCredential} from "./toast/credentialHandoff.server";

/** Existing integration boundary: the application schedules a source tick,
 * while this block owns provider selection, credentials and source access.
 * Only Toast currently has a verified live source connection. */
export async function runPosSourceTick(mode:"sync"|"prepare"="sync"){
 const url=process.env.NEXT_PUBLIC_SUPABASE_URL;
 const key=process.env.SUPABASE_SERVICE_ROLE;
 if(!url||!key||!process.env.TOKEN_ENCRYPTION_KEY)return null;
 const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 if(mode==="prepare")return {failed:0,handoff:await verifyStagedToastCredential(db)};
 return runToastSourceTick(db);
}
