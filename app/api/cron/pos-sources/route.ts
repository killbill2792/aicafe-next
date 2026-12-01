import {createHash,timingSafeEqual} from "node:crypto";
import {runPosSourceTick} from "../../../../src/integration/pos/source-sync";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=90;
const digest=(v:string)=>createHash("sha256").update(v).digest();
const headers={"Cache-Control":"private, no-store"};

export async function GET(request:Request){
 const secret=process.env.CRON_SECRET;
 const supplied=request.headers.get("authorization")??"";
 if(!secret||!timingSafeEqual(digest(supplied),digest("Bearer "+secret)))
  return new Response(null,{status:401,headers});
 // Deployment operator transfers ownership once, after stopping the legacy
 // cron/webhooks. Default-off prevents overlapping production writers.
 const mode=process.env.AICAFE_POS_SOURCE_SYNC_ENABLED;
 if(mode!=="true"&&mode!=="prepare")
  return new Response(null,{status:204,headers});
 try{
  const result=await runPosSourceTick(mode==="prepare"?"prepare":"sync");
  if(!result)return Response.json({error:"POS source connection is not configured"},{status:503,headers});
  return Response.json(result,{status:result.failed?503:200,headers});
 }catch{
  // Provider payloads and credential-bearing errors are never logged.
  console.error("POS source synchronization failed");
  return Response.json({error:"POS source synchronization failed"},{status:503,headers});
 }
}
