import {it,vi,expect} from "vitest";
import {createRequire} from "node:module";
import {createHash,createHmac,randomUUID} from "node:crypto";
import OpenAI from "openai";
vi.mock("server-only",()=>({}));
import {ManagedAgents} from "../../src/ai/managed-agents";
import {Workforce,employeeInstructions} from "../../src/application/workforce";
import {WorkforceStore} from "../../src/business/workforce-store";
import {routineFunctions} from "../../src/application/routines";
import {serveBusinessMcp} from "../../src/integration/business-mcp";
const fixture=createRequire(import.meta.url)("./app-fixture.cjs");
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const emit=(k:string,v:unknown)=>console.log("LIVE51APP "+k+" "+JSON.stringify(v));
it("live model: authorized native scheduling, peer handoff, completion and evidence",async()=>{
 if(process.env.VERCEL_ENV!=="preview"||!process.env.OPENAI_API_KEY)throw Error("preview only");
 const apiClient=new OpenAI({maxRetries:0,timeout:20000}),api=apiClient.beta.agents;
 const tag=randomUUID(),owner={businessId:fixture.businessId,userId:fixture.ownerId};
 const cap=Number(process.env.AICAFE_NATIVE_SESSION_SPEND_LIMIT_CENTS),budget=Number.isSafeInteger(cap)&&cap>0?Math.min(cap,50):50;
 const sessions=new Set<string>(),agents=new Set<string>(),schedules=new Set<string>(),vaults=new Set<string>(),failed:any[]=[];
 let pg:any,store:WorkforceStore|undefined,standing="",peerId="",requesterId="",staffEvidence=0,peerReadyAt=0,peerVerified=false,terminalEvidence=false,stopPeer=false;
 const token="";const model="gpt-6-luna";const endpoint="https://example.invalid/mcp";
 const handled=new Set<string>(),deadline=Date.now()+230000;
 const mgr=new ManagedAgents(apiClient,model,endpoint,[],undefined,undefined,{spendLimitCents:budget,sessionFunctions:routineFunctions});
 let wf:Workforce;let actualTools:any;let bearer="";
 const grantSecret="isolated-"+tag;
 async function mcp(method:string,params:unknown){const tools=await wf.tools(bearer);if(!tools)throw Error("test grant unavailable");const response=await serveBusinessMcp(new Request("https://fixture.test/mcp",{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})}),tools);if(!response.ok)throw Error("MCP transport "+response.status);const json=await response.json();if(json.error)throw Error("MCP protocol error");return json.result;}
 async function allRoutines(){const a=[];for await(const r of mgr.routines(standing)){schedules.add(r.id);a.push(r);}return a;}
 async function roots(id:string){const a:any[]=[];for await(const t of mgr.turns(id,"asc"))if(!t.subagent_id)a.push(t);return a;}
 async function observe(id:string,label:string,before=0,limit=80000){
  let last="",start=Date.now(),count=0;
  while(Date.now()<deadline&&Date.now()-start<limit){
   const s=await mgr.session(id),r=await roots(id),t=r.at(-1);
   const sig=JSON.stringify([s.status,r.map(x=>[x.id,x.status]),s.required_actions?.map(x=>x.type)]);
   if(sig!==last){last=sig;emit("STATE",{label,state:JSON.parse(sig)});}
   if(t?.status==="completed"&&r.length>before&&s.status==="idle"){
    let chars=0,answer="";for await(const i of mgr.turnItems(id,t.id))if(i.type==="message"&&i.role==="assistant"&&i.phase!=="commentary")for(const p of i.content)if(p.type==="output_text"){chars+=p.text.length;answer+=p.text;}
    if(label==="peer")peerVerified=answer.includes("84");
    if(label==="due-followup"||label==="standing")terminalEvidence ||= answer.includes("84")&&peerVerified;
    emit("COMPLETE",{label,roots:r.length,usage:t.usage??null,answerCharacters:chars});return {status:"completed",roots:r.length};
   }
   for(const c of s.required_actions??[]){
    if(c.type!=="function_call"||handled.has(c.call_id))continue;
    const a=typeof c.arguments==="string"?JSON.parse(c.arguments):c.arguments;emit("CALL",{label,name:c.name});
    if(c.name==="manage_routine"){if(await wf.reconcileRoutineAction(id))handled.add(c.call_id);await allRoutines();continue;}
    let out:any;
    if(["list_coworkers","ask_coworker","coworker_result"].includes(c.name)){
      const result=await mcp("tools/call",{name:c.name,arguments:a});
      if(result.isError)out=result;else {
        const content=result.content?.find((p:any)=>p.type==="text")?.text;
        out=result.structuredContent??JSON.parse(content??"null");
        if(c.name==="ask_coworker"&&out?.sessionId){sessions.add(out.sessionId);peerId=out.sessionId;peerReadyAt ||= Date.now()+60000;}
        if(c.name==="coworker_result"){emit("PEER_RESULT",{status:out?.status,messages:out?.messages?.length??0});if(out?.status==="completed"&&out.messages?.some((x:string)=>x.includes("84")))peerVerified=true;}
      }
    }
    else if(c.name==="read_test_receipt"){if(Date.now()<peerReadyAt)continue;staffEvidence++;out={source:"isolated acceptance evidence",count:84,target:80,receipt:"ACCEPTANCE-84"};}
    else out={status:"unavailable"};
    handled.add(c.call_id);await mgr.submitToolResult(id,{callId:c.call_id,turnId:c.turn_id,output:JSON.stringify(out)},"live51-"+tag+"-"+c.call_id);
   }
   if(++count%10===0&&t){const types:any={};for await(const i of mgr.turnItems(id,t.id))types[i.type]=(types[i.type]??0)+1;emit("ITEMS",{label,types,usage:t.usage??null});}
   if(s.status==="budget_reached"||s.status==="failed")return {status:s.status,roots:r.length};
   await sleep(1100);
  }
  emit("TIMEOUT",{label});return {status:"timeout",roots:(await roots(id)).length};
 }
 const schema=(name:string,description:string,properties:any,required:string[])=>({type:"function" as const,name,description,async:false,defer_loading:true,parameters:{type:"object",properties,required,additionalProperties:false}});

 try{
  pg=await fixture.startPostgres();store=new WorkforceStore(pg.app);wf=new Workforce(mgr,store,grantSecret);
  emit("CONFIG",{model,budget,database:"disposable real PostgreSQL",productionWrites:false,source:"ca3fd48",transport:"native function diagnostic transport to actual registered MCP tools, schemas and workforce authorization; no public MCP endpoint"});
  requesterId=randomUUID();const peer=randomUUID();const employeeToken=(id:string)=>id+"."+createHmac("sha256",grantSecret).update(id).digest("base64url");bearer=employeeToken(requesterId);
  const managerObjective="Coordinate availability of takeaway packaging for the next service. Verify evidence with the inventory colleague, follow through if the assignment is not yet complete, and finish once availability has been confirmed.";
  const peerObjective="Verify the recorded takeaway packaging count, compare with the target, and return the evidence.";
  const roles=[{id:requesterId,name:"Luna",role:"General Manager",objective:managerObjective},{id:peer,name:"Inventory acceptance colleague",role:"Inventory",objective:peerObjective}];
  for(const r of roles){
   const saved=await mgr.saveEmployee({name:r.name+" acceptance "+tag.slice(0,8),instructions:employeeInstructions+"\nYour role is "+r.role+" ("+r.name+").\nCurrent owner-assigned responsibilities:\n"+r.objective,id:r.id,businessId:owner.businessId,autonomous:true});agents.add(saved.id);
   // Register the diagnostic evidence function on the isolated colleague's saved native agent.
   if(r.id===peer){const current=await api.retrieve(saved.id);await api.update(saved.id,{tools:[...current.tools,schema("read_test_receipt","Read the isolated packaging receiving record.",{},[]),{type:"tool_search"}]});}
   await store.lock(r.id,async conn=>{let e=await store!.reserve(conn,owner,r.id,{name:r.name,role:r.role,objectives:r.objective,autonomous:true},createHash("sha256").update(employeeToken(r.id)).digest("hex"));e=await store!.providerReference(conn,e,"agent_id",saved.id);await store!.setState(conn,e,"active");});
   if(r.id===requesterId){
    const listing=await mcp("tools/list",{});const localTools=listing.tools.filter((t:any)=>["list_coworkers","ask_coworker","coworker_result"].includes(t.name)).map((t:any)=>({type:"function",name:t.name,description:t.description,async:false,defer_loading:true,parameters:t.inputSchema}));expect(localTools).toHaveLength(3);
    const s=await mgr.createSession({agentId:saved.id,tools:localTools,metadata:{kind:"work",business_id:owner.businessId,employee_id:r.id,requester:owner.userId,request:randomUUID(),acceptance:tag},hosted:false,input:"Confirm you are ready for the next scheduled review. No review is due yet."});standing=s.id;sessions.add(s.id);await store.lock(r.id,async conn=>{const e=await store!.employee(owner,r.id,conn);await store!.providerReference(conn,e!,"work_session_id",s.id);});
   }
  }
  actualTools=await wf.tools(bearer);expect(actualTools).toBeTruthy();
  const init=await observe(standing,"initialization",0,30000);expect(init.status).toBe("completed");
  const initial=await wf.createRoutine(owner,requesterId,randomUUID(),{type:"once",name:"Packaging review",run_at:Math.floor(Date.now()/1000)+12},"Review your delegated packaging availability responsibility. Obtain current evidence and follow through.");schedules.add(initial.id);emit("INITIAL",{type:initial.type});
  // Peer service and manager run concurrently. The native provider, not the harness, decides when to request work.
  const peerLoop=(async()=>{while(!peerId&&!stopPeer&&Date.now()<deadline)await sleep(500);if(peerId)await observe(peerId,"peer",0,90000);})();
  const first=await observe(standing,"standing",init.roots,110000);
  const followups=(await allRoutines()).filter(x=>x.id!==initial.id&&x.type==="once");
  emit("FIRST",{first,delivery:(await mgr.latestRoutineDelivery(initial.id))?.status??null,peer:!!peerId,followups:followups.length});
  if(followups.length&&first.status==="completed"){const due=await observe(standing,"due-followup",first.roots,70000);emit("DUE",{due,delivery:(await mgr.latestRoutineDelivery(followups[0].id))?.status??null});}
  stopPeer=true;await peerLoop;emit("SUMMARY",{first,peer:!!peerId,staffEvidence,peerVerified,terminalEvidence,followups:followups.length});
  expect(first.status).toBe("completed");expect(peerId).toBeTruthy();expect(staffEvidence).toBeGreaterThan(0);expect(peerVerified).toBe(true);expect(terminalEvidence).toBe(true);
 }finally{
  stopPeer=true;
  try{if(standing)await allRoutines();if(pg){const rr=await pg.db.query("select kind,native_id from aicafe_workforce.work_requests where native_id is not null");for(const r of rr.rows){if(r.kind==="vault")vaults.add(r.native_id);else if(r.kind==="peer"||r.kind==="work")sessions.add(r.native_id);}}}catch{}
  for(const a of schedules)try{await mgr.deleteRoutine(a);}catch(e:any){if(e.status!==404)failed.push({kind:"routine",status:e.status});}
  for(const id of sessions){let done=false;for(let i=0;i<12&&!done;i++)try{const s=await mgr.session(id);if(s.status==="in_progress"||s.status==="requires_action"){if(i===0||i===5)await mgr.cancel(id);await sleep(1000);continue;}await api.sessions.delete(id);done=true;}catch(e:any){if(e.status===404)done=true;else if(e.status!==409)break;await sleep(1000);}if(!done)failed.push({kind:"session",id});}
  for(const id of agents)try{await api.delete(id);}catch(e:any){if(e.status!==404)failed.push({kind:"agent",id,status:e.status});}
  for(const id of vaults)try{await mgr.deleteEmployeeVault(id);}catch(e:any){failed.push({kind:"vault",id,status:e.status});}
  await store?.close();await pg?.stop();emit("CLEANUP",{sessions:sessions.size,schedules:schedules.size,agents:agents.size,vaults:vaults.size,failures:failed});
 }
},300000);
