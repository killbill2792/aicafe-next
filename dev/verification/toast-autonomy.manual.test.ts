// Manually invoked owner-authorized live acceptance. Not in normal CI.
// Uses the existing server-side Toast client; no source archive query, new
// credential, scheduled work, employee activation, or Toast write.
import {test,vi} from "vitest";
vi.mock("server-only",()=>({}));
import OpenAI from "openai";
import {randomUUID,createHash} from "node:crypto";
import {setTimeout as sleep} from "node:timers/promises";
import {configuredToastLiveRead} from "../../src/integration/pos/toast/live-read.server";
const business="0200c26e-b971-4236-ac6b-56dd191ec59b";
const employee="de79f725-eb4a-57a5-af65-ed82931c6796";
const agentId="agent_6b0df6e363588191b52c01e3f2fef103";
const emit=(key:string,v:unknown)=>console.log("TOAST_UNINTERRUPTED "+key+" "+JSON.stringify(v));
const questions=[["business","How has our cafe performed since opening on August 22, 2026? What should I focus on next month?"],["labor","Did any of our employees miss meal breaks in November 2026? How many, and are there any payroll discrepancies I should look into?"],["mixed","What are nearby cafes doing to attract more customers, and what should we try at Seiyun Cafe next month?"]] as const;
type Dict=Record<string,any>;
const asObject=(v:unknown):Dict=>v&&typeof v==="object"&&!Array.isArray(v)?v as Dict:{};
function project(v:unknown,paths:string[][]):unknown{
  if(paths.some(p=>p.length===0))return v;
  if(Array.isArray(v))return v.map(x=>project(x,paths));
  if(!v||typeof v!=="object")return v;
  const by=new Map<string,string[][]>();
  for(const [first,...rest] of paths){if(!first||["__proto__","prototype","constructor"].includes(first))continue;const a=by.get(first)??[];a.push(rest);by.set(first,a);}
  return Object.fromEntries([...by].filter(([k])=>Object.hasOwn(v,k)).map(([k,a])=>[k,project((v as Dict)[k],a)]));
}
// Minimize guest/staff contact data for this aggregate-only experiment.
// Preserve grouping of nonempty tab names, without transmitting actual names.
const identitySalt=randomUUID();
function privacy(v:unknown):unknown{
  if(Array.isArray(v))return v.map(privacy);
  if(v&&typeof v==="object")return Object.fromEntries(Object.entries(v)
    .filter(([k])=>!/^(email|emailAddress|phone|phoneNumber|mobile|address|streetAddress|firstName|lastName|fullName|chosenName|cardholderName|customerName|employeeName)$/i.test(k))
    .map(([k,x])=>[k,k==="tabName"&&typeof x==="string"&&x.trim()? "tab_"+createHash("sha256").update(identitySalt+x.trim().toLowerCase().replace(/\s+/g," ")).digest("hex").slice(0,18):privacy(x)]));
  return v;
}
function shape(v:unknown,depth=0):unknown{
  if(depth>4)return typeof v;
  if(Array.isArray(v))return v.length?[shape(v[0],depth+1)]:[];
  if(v&&typeof v==="object")return Object.fromEntries(Object.entries(v).slice(0,100).map(([k,x])=>[k,shape(x,depth+1)]));
  return v===null?"null":typeof v;
}
// Preserve the original response, not precomputed metrics. Function output
// arrays are the native Agents API format; each string stays below its cap.
function contentBlocks(encoded:string){
  const blocks:{type:"input_text";text:string}[]=[];
  let i=0;
  while(i<encoded.length){
    let end=Math.min(i+480000,encoded.length);
    if(end<encoded.length&&/[\uD800-\uDBFF]/.test(encoded[end-1]))end--;
    blocks.push({type:"input_text",text:encoded.slice(i,end)});i=end;
  }
  return blocks;
}
const tools=[
  {type:"function",name:"toast_operations",description:"Discover the authorized live Toast restaurant and official read-only operations. Source metadata includes scope, official request parameters where available, pagination and documentation.",async:false,parameters:{type:"object",properties:{},additionalProperties:false}},
  {type:"function",name:"toast_read",description:"Fetch one live Toast API response. Use operation and restaurant ID from discovery. Pass provider query parameters as strings. Optional fields are dot-separated JSON field paths selected by you to reduce the response size; array structure is preserved. Tab labels are pseudonymized consistently for this aggregate test. Output is JSON. Large responses use native text content blocks: concatenate their text in order to reconstruct the same JSON. A response beyond the total payload limit returns a field shape, not a partial result.",async:false,parameters:{type:"object",properties:{restaurantId:{type:"string"},operation:{type:"string"},entityId:{type:"string"},query:{type:"object",additionalProperties:{type:"string"}},fields:{type:"array",items:{type:"string"}}},required:["restaurantId","operation"],additionalProperties:false}},
] as const;
test("owner-authorized blind Luna to live Toast",async()=>{
  if(process.env.VERCEL_ENV!=="production"||!process.env.OPENAI_API_KEY||!process.env.SUPABASE_SERVICE_ROLE||!process.env.TOKEN_ENCRYPTION_KEY||!process.env.TOAST_ALLOWED_API_HOSTS){
    emit("PREFLIGHT",{production:process.env.VERCEL_ENV==="production",openai:!!process.env.OPENAI_API_KEY,service:!!process.env.SUPABASE_SERVICE_ROLE,encryption:!!process.env.TOKEN_ENCRYPTION_KEY,host:!!process.env.TOAST_ALLOWED_API_HOSTS});
    throw Error("Production connection preflight failed");
  }
  const api=new OpenAI({maxRetries:0,timeout:20000}).beta.agents;
  const saved=await api.retrieve(agentId);
  if(saved.metadata?.business_id!==business||saved.metadata?.employee_id!==employee||saved.model!=="gpt-6-luna")throw Error("Saved agent scope mismatch");
  const toast=configuredToastLiveRead(business);
  const discovery=asObject(await toast.operations());
  if(!Array.isArray(discovery.locations)||discovery.locations.length!==1)throw Error("Expected one verified location");
  emit("PREFLIGHT",{production:true,verifiedLocations:discovery.locations.length,operations:discovery.operations?.length,model:saved.model,sqlTool:false,source:"live Toast API",savedAgent:true});
  // Observe native traces, with numeric metadata only; no raw inputs/outputs.
  async function auditTrace(label:string,id:string){
    try{
      const page=await api.sessions.traces.list(id,{limit:1});
      for(const t of page.data){
        const spans=((t.otlp as any)?.resourceSpans??[]).flatMap((r:any)=>(r.scopeSpans??[]).flatMap((s:any)=>s.spans??[]));
        const counts:Record<string,number>={};
        for(const span of spans){counts[span.name]=(counts[span.name]??0)+1;}
        emit("TRACE",{label,id,turnId:t.id,counts});
        const gens=spans.filter((span:any)=>/generation|model_generation|llm/i.test(span.name));
        for(const [index,span] of gens.entries()){
          const attrs:Record<string,unknown>={};
          for(const a of span.attributes??[]){
            if(!/token|usage/i.test(a.key))continue;
            const v=a.value??{};
            if(v.intValue!==undefined||v.doubleValue!==undefined)attrs[a.key]=Number(v.intValue??v.doubleValue);
            else if(typeof v.stringValue==="string"){
              try{const u=JSON.parse(v.stringValue);if(typeof u==="number")attrs[a.key]=u;else if(u&&typeof u==="object")attrs[a.key]=Object.fromEntries(Object.entries(u).filter(([k,v])=>/token|input|output|cache/i.test(k)&&typeof v==="number"));}catch{}
            }
          }
          emit("GENERATION",{label,index,span:span.name,attrs,attributeKeys:(span.attributes??[]).map((a:any)=>a.key),durationMs:Number((BigInt(span.endTimeUnixNano??0)-BigInt(span.startTimeUnixNano??0))/1000000n)});
        }
      }
      if(!page.data.length)emit("TRACE_NOT_READY",{label,id});
    }catch(e){const x=e as any;emit("TRACE_ERROR",{label,id,status:x?.status??null,code:x?.code??null});}
  }
  await Promise.all([
    auditTrace("previous_daily","sess_0698e90cfc2f5cc7806b0fe34dbf7c819890f8fac49823d8db"),
    auditTrace("previous_labor","sess_0e962c18d8b7d0d7806b0fe34d8ba4819a85a1c6c384250efe"),
    auditTrace("previous_business","sess_0192fd97b256100b806b0fe34d9e6c8198905eeb120ed0be21")
  ]);
  const active=new Set<string>();
  const started=Date.now();
  async function run([label,question]:typeof questions[number]){
    let sessionId:string|undefined;
    const seen=new Set<string>();
    const calls:Dict[]=[];
    const start=Date.now();
    let settled=false;
    let output:string[]=[];let nativeItems:Record<string,number>={};
    try{
      const session=await api.sessions.create({agent_id:agentId,agent:{
        model:saved.model,multi_agent:saved.multi_agent,
        instructions:(saved.instructions??"").split("\n").filter(line=>!line.includes("The business SQL connection exposes")).map(line=>line.replace(" Your assigned responsibilities and objectives are available through employee_profile.","")).join("\n"),
        tools:[...saved.tools.filter(t=>t.type==="web_search"||t.type==="tool_search"),{type:"computer_use",include_screenshots:true},{type:"programmatic_tool_calling",enabled:true},...tools] as any},environment:{type:"openai_hosted",desktop:{enabled:true},network:{access:"enabled"}},spend_control:{limit:75},
        metadata:{kind:"toast_direct_acceptance",acceptance_id:randomUUID(),case:label},input:question});
      sessionId=session.id;active.add(sessionId);
      emit("START",{label,sessionId,question,tools:session.agent.tools.map((t:any)=>({type:t.type,name:t.name})),spendLimitCents:75,harnessDeadline:null,harnessCallCeiling:null,environment:session.environment?.type??null,preloadedFiles:0,savedInstructions:true,unavailableSqlAndProfileReferencesRemoved:true,multiAgent:saved.multi_agent?.enabled??null});
      let turn:any;
      for(;;){
        const s=await api.sessions.retrieve(sessionId);
        const actions=s.required_actions??[];
        if(actions.some(a=>a.type!=="function_call")){emit("NATIVE_REQUIRED_ACTION",{label,calls:seen.size,actionTypes:actions.map(a=>a.type)});break;}
        for(const a of actions){
          if(a.type!=="function_call"||seen.has(a.call_id))continue;
          seen.add(a.call_id);
          let result:unknown,success=true;
          const at=Date.now(),args=asObject(a.arguments);
          const record:Dict={name:a.name,operation:args.operation??null,query:args.query??null};
          // Log date/page parameters only, never restaurant IDs, customer IDs,
          // entity IDs, provider payloads or arbitrary query text.
          record.query=Object.fromEntries(Object.entries(asObject(args.query)).filter(([k,v])=>["businessDate","startDate","endDate","page","pageSize","modifiedStartDate","modifiedEndDate"].includes(k)&&typeof v==="string"&&/^[0-9T:+.Z-]{1,40}$/.test(v)));
          try{
            
            if(a.name==="toast_operations")result=discovery;
            else if(a.name==="toast_read"){
              const response=asObject(await toast.read({restaurantId:args.restaurantId,operation:args.operation,entityId:args.entityId,query:args.query}));
              const safe=privacy(response.payload);
              const fields=Array.isArray(args.fields)?args.fields.filter((f:unknown)=>typeof f==="string"&&f.length<200).slice(0,60):[];
              const payload=fields.length?project(safe,fields.map((f:string)=>f.split("."))):safe;
              result={...response,payload};
              record.status=response.status;record.rows=Array.isArray(safe)?safe.length:null;record.projected=fields.length>0;
              if(Buffer.byteLength(JSON.stringify(result))>3000000){
                success=false;result={source:"Live Toast API",error:"Response too large. Select fields or a smaller provider page; this is not a complete response.",shape:shape(safe),rows:record.rows};
              }
            }else throw Error("Unsupported acceptance tool");
          }catch(e){success=false;const msg=e instanceof Error?e.message:"unknown";result={error:/^Toast API [a-z_]+(?: \(HTTP \d+\))?(?:; retry after [\d:T.Z+-]+)?$/.test(msg)||/^(?:Unsupported Toast query parameter: [A-Za-z]+|Invalid Toast pagination parameter\.|The requested Toast operation or restaurant is unavailable\.|This Toast operation requires a provider entity GUID\.|Acceptance call ceiling reached)$/.test(msg)?msg:"Live connector request failed"};}
          const encoded=JSON.stringify(result);
          record.ok=success;record.ms=Date.now()-at;record.bytes=Buffer.byteLength(encoded);if(!success)record.error=asObject(result).error;
          calls.push(record);emit("CALL",{label,...record});
          const blocks=contentBlocks(encoded);
          let output: string | typeof blocks=encoded.length>480000?blocks:encoded;
          if(Buffer.byteLength(JSON.stringify(output))>3900000){success=false;result={error:"Result exceeds total payload limit; request smaller provider pages or select fields."};output=JSON.stringify(result);}
          try{
            await api.sessions.events.create(sessionId,{"Idempotency-Key":randomUUID(),events:[{type:"agent.session.input.tool_result",turn_id:a.turn_id,call_id:a.call_id,success,...(success?{output}:{error:String(asObject(result).error??"Request failed")})}]});
            emit("DELIVERED",{label,operation:record.operation,success,format:Array.isArray(output)?"content_blocks":"string",blocks:Array.isArray(output)?output.length:1,characters:encoded.length,bytes:record.bytes});
          }catch(e){
            const failure=e as any;
            emit("DELIVERY_REJECTED",{label,operation:record.operation,status:failure?.status??null,code:failure?.code??null,format:Array.isArray(output)?"content_blocks":"string",characters:encoded.length});
            if(failure?.status!==400&&failure?.status!==413)throw e;
            const state=await api.sessions.retrieve(sessionId);
            if(!state.required_actions?.some(x=>x.type==="function_call"&&x.call_id===a.call_id))throw e;
            await api.sessions.events.create(sessionId,{"Idempotency-Key":randomUUID(),events:[{type:"agent.session.input.tool_result",turn_id:a.turn_id,call_id:a.call_id,success:false,error:"Native tool output size or format rejected. Request fewer records or fields."}]});
          }
        }
        if(!actions.length){
          const ts=await api.sessions.turns.list(sessionId,{limit:10});
          turn=ts.data.find((t:any)=>!t.subagent_id);
          if(turn&&["completed","failed","cancelled","canceled","incomplete"].includes(turn.status)&&s.status==="idle"){
            settled=true;
            for await(const item of api.sessions.items.list(sessionId)){
              nativeItems[item.type]=(nativeItems[item.type]??0)+1;
              if(item.type==="message"&&item.role==="assistant"&&item.turn_id===turn.id)
                for(const part of item.content)if(part.type==="output_text")output.push(part.text);
            }
            const final=await api.sessions.retrieve(sessionId);
            // Output is aggregate requested by user. Never log tool results.
            const answer=output.reverse().join("\n").replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,"[identifier]").replace(/tab_[a-f0-9]{18}/g,"[tab identifier]").replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,"[redacted]").slice(0,9000);
            emit("RESULT",{label,sessionId,turnId:turn.id,status:turn.status,elapsedMs:Date.now()-start,toolCalls:calls.length,liveReads:calls.filter(c=>c.name==="toast_read"&&c.status===200).length,usage:turn.usage??final.usage??null,spend:final.spend_control??null,nativeItems});
            // Do not output private employee-level wage or break details in build logs.
            if(label!=="labor")for(let i=0;i<answer.length;i+=1200)emit("ANSWER",{label,part:i/1200+1,text:answer.slice(i,i+1200)});
            else {const safeLines=answer.split("\n").filter(line=>/\b(total|overall|aggregate|missed meal breaks|payroll register|payroll records|cannot confirm|unable to verify|not available|no access|unknown)\b/i.test(line)&&!line.includes("|")&&!/\b(employee|staff)\s+[A-Z][a-z]+\s+[A-Z][a-z]+\b/.test(line));emit("ANSWER",{label,text:safeLines.join("\n").slice(0,1600),aggregateOnly:true});}
            await auditTrace(label,sessionId);
            break;
          }
        }
        await sleep(1200);
      }
      if(!settled)emit("INCOMPLETE",{label,sessionId,elapsedMs:Date.now()-start,calls:calls.length,liveReads:calls.filter(c=>c.name==="toast_read"&&c.status===200).length});
    }catch(e){const x=e as any;emit("ERROR",{label,sessionId,name:x?.name,status:x?.status??null,code:x?.code??null});}
    finally{
      // Do not cancel the native turn on a runner error or native required action.
      if(sessionId)active.delete(sessionId);
    }
  }
  await Promise.all(questions.map(run));
  emit("DONE",{elapsedMs:Date.now()-started,active:active.size,sql:false,scheduledWork:false,providerWrites:false});
},0);
