// Manual production-credential retry only. Raw live Toast source files, no database analytics or model answer supplied.
import {test,vi} from "vitest";
vi.mock("server-only",()=>({}));
import OpenAI from "openai";
import {randomUUID,createHash} from "node:crypto";
import {gzipSync} from "node:zlib";
import {setTimeout as sleep} from "node:timers/promises";
import {configuredToastLiveRead} from "../../src/integration/pos/toast/live-read.server";
const business="0200c26e-b971-4236-ac6b-56dd191ec59b",employee="de79f725-eb4a-57a5-af65-ed82931c6796",agentId="agent_6b0df6e363588191b52c01e3f2fef103";
const emit=(key:string,v:unknown)=>console.log("TOAST_FILE_ACCEPTANCE "+key+" "+JSON.stringify(v));
type Dict=Record<string,any>;
const obj=(v:unknown):Dict=>v&&typeof v==="object"&&!Array.isArray(v)?v as Dict:{};
const salt=randomUUID();
function privacy(v:unknown):unknown{
 if(Array.isArray(v))return v.map(privacy);
 if(v&&typeof v==="object")return Object.fromEntries(Object.entries(v).filter(([k])=>!/^(email|emailAddress|phone|phoneNumber|mobile|address|streetAddress|firstName|lastName|fullName|chosenName|cardholderName|customerName|employeeName)$/i.test(k)).map(([k,x])=>[k,k==="tabName"&&typeof x==="string"&&x.trim()?"tab_"+createHash("sha256").update(salt+x.trim().toLowerCase().replace(/\s+/g," ")).digest("hex").slice(0,18):privacy(x)]));
 return v;
}
test("blind Luna native workspace with complete direct Toast source records",async()=>{
 if(process.env.VERCEL_ENV!=="production"||!process.env.OPENAI_API_KEY||!process.env.SUPABASE_SERVICE_ROLE||!process.env.TOKEN_ENCRYPTION_KEY||!process.env.TOAST_ALLOWED_API_HOSTS)throw Error("Production connection preflight failed");
 const api=new OpenAI({maxRetries:0,timeout:20000}).beta.agents;
 const saved=await api.retrieve(agentId);
 if(saved.metadata?.business_id!==business||saved.metadata?.employee_id!==employee||saved.model!=="gpt-6-luna")throw Error("Saved agent scope mismatch");
 const toast=configuredToastLiveRead(business),discovery=obj(await toast.operations());
 if(!Array.isArray(discovery.locations)||discovery.locations.length!==1)throw Error("Expected one verified restaurant");
 const restaurantId=String(discovery.locations[0].restaurant_guid);
 const started=Date.now(),files:{type:"inline",path:string,data:string}[]=[],coverage:Dict[]=[];
 let sessionId:string|undefined,settled=false;
 try{
  for(let day=24;day<=30;day++){
   const businessDate="202611"+day,records:unknown[]=[],ids=new Set<string>();
   for(let page=1;page<=15;page++){
    const at=Date.now();
    const r=obj(await toast.read({restaurantId,operation:"orders/v2/ordersBulk",query:{businessDate,page:String(page),pageSize:"100"}}));
    if(r.status!==200||!Array.isArray(r.payload))throw Error("Incomplete live order page");
    for(const order of r.payload){const id=String(obj(order).guid??"");if(!id||ids.has(id))throw Error("Missing or duplicate order identifier across pages");ids.add(id);records.push(privacy(order));}
    emit("PAGE",{businessDate,page,rows:r.payload.length,elapsedMs:Date.now()-at,status:r.status});
    if(r.payload.length<100)break;
    if(page===15)throw Error("Pagination ceiling reached, no answer supplied");
   }
   const path="/workspace/toast-orders-"+businessDate+".json.gz";
   const data=gzipSync(Buffer.from(JSON.stringify({source:"Live Toast API orders/v2/ordersBulk",businessDate,orders:records}))).toString("base64");
   files.push({type:"inline",path,data});coverage.push({businessDate,orders:records.length,compressedBytes:Math.round(data.length*3/4)});
  }
  emit("COVERAGE",{dates:coverage,apiElapsedMs:Date.now()-started,sql:false,derivedMetrics:false});
  const question="How did our cafe perform on November 30, 2026? How many orders, net sales, tips, discounts, voids and refunds did we have, and what products were most popular? Also, how many customers visited more than four times between November 24 and November 30, 2026? Give aggregate counts and explain identity limitations.";
  const s=await api.sessions.create({agent_id:agentId,agent:{model:"gpt-6-luna",multi_agent:{enabled:false},instructions:"You are Luna at Seiyun Cafe. Answer the owner's question independently from the authorized live Toast source files in your workspace. No answers or derived metrics have been supplied. Tab names are consistently pseudonymized for this aggregate test. Do not report customer or staff identifiers.",tools:[]},environment:{type:"openai_hosted",network:{access:"disabled"},files},spend_control:{limit:75},metadata:{kind:"toast_direct_file_acceptance",acceptance_id:randomUUID()},input:question});
  sessionId=s.id;
  emit("START",{sessionId,question,environment:s.environment?.type??null,tools:s.agent.tools.map((t:any)=>({type:t.type,name:t.name})),sourceFiles:files.length});
  for(let loop=0;loop<150;loop++){
   const state=await api.sessions.retrieve(sessionId);
   if((state.required_actions??[]).length)throw Error("Unexpected external action in source-file test");
   const turns=await api.sessions.turns.list(sessionId,{limit:10}),turn=turns.data.find((t:any)=>!t.subagent_id);
   if(turn&&["completed","failed","cancelled","canceled","incomplete"].includes(turn.status)&&state.status==="idle"){
    settled=true;
    const output:string[]=[];let commands=0;
    for await(const item of api.sessions.items.list(sessionId)){
     if(item.turn_id!==turn.id)continue;
     if(item.type==="message"&&item.role==="assistant")for(const part of item.content)if(part.type==="output_text")output.push(part.text);
     if((item.type as string).includes("command_execution"))commands++;
    }
    const final=await api.sessions.retrieve(sessionId);
    // No raw provider data or identifiers in logs. Output is requested aggregate only.
    const answer=output.reverse().join("\n").replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,"[redacted]").replace(/tab_[a-f0-9]{18}/g,"[tab identifier]");
    const record={sessionId,turnId:turn.id,status:turn.status,elapsedMs:Date.now()-started,commands,usage:turn.usage??final.usage??null,spend:final.spend_control??null};
    emit("RESULT",record);
    for(let i=0;i<Math.min(answer.length,9000);i+=1400)emit("ANSWER",{part:Math.floor(i/1400)+1,text:answer.slice(i,i+1400)});
    break;
   }
   if(Date.now()-started>245000)break;
   await sleep(1500);
  }
  if(!settled)emit("INCOMPLETE",{sessionId,elapsedMs:Date.now()-started});
 }catch(e){const x=e as any;emit("ERROR",{sessionId,name:x?.name,status:x?.status??null,code:x?.code??null,message:typeof x?.message==="string"&&/^(Incomplete live order page|Missing or duplicate order identifier across pages|Pagination ceiling reached, no answer supplied|Unexpected external action in source-file test|Toast API [a-z_]+(?: \(HTTP \d+\))?)$/.test(x.message)?x.message:undefined});}
 finally{if(sessionId&&!settled){try{await api.sessions.events.create(sessionId,{"Idempotency-Key":randomUUID(),events:[{type:"agent.session.input.cancel"}]});emit("CANCEL",{sessionId,requested:true});}catch{emit("CANCEL",{sessionId,requested:false});}}}
 emit("DONE",{sql:false,scheduledWork:false,providerWrites:false});
},300000);
