import "server-only";
import {createClient} from "@supabase/supabase-js";
import {runToastSourceTick} from "./toast/sourceSync.server";

/** Existing integration boundary: the application schedules a source tick,
 * while this block owns provider selection, credentials and source access.
 * Only Toast currently has a verified live source connection. */
export async function runPosSourceTick(){
 const url=process.env.NEXT_PUBLIC_SUPABASE_URL;
 const key=process.env.SUPABASE_SERVICE_ROLE_KEY;
 if(!url||!key||!process.env.TOKEN_ENCRYPTION_KEY)return null;
 return runToastSourceTick(createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}}));
}
