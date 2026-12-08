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
 let pg:any,store:WorkforceStore|undefined,standing="",peerId="",requesterId="",peerEmployeeId="",staffEvidence=0,peerReadyAt=0,peerVerified=false,terminalEvidence=false,stopPeer=false;
 const token="";const model="gpt-6-luna";const endpoint="https://example.invalid/mcp";
 const handled=new Set<string>(),deadline=Date.now()+540000;
 const peerTasks=new Map<string,Promise<{status:string;roots:number}>>(),peerReady=new Map<string,number>(),verifiedPeers=new Set<string>();
 let parentEvidenceRead=false;
 let peerFunctions:any[]=[];
 const mgr=new ManagedAgents(apiClient,model,endpoint,[],undefined,undefined,{spendLimitCents:budget,sessionFunctions: metadata=>[...routineFunctions(metadata),...(metadata.kind==="peer"?peerFunctions:[])]});
 let wf:Workforce;let actualTools:any;let bearer="",peerBearer="";
 // Test-only transport substitution: use the same native function-call mechanism for the
 // actual registered MCP schema as for the parent. No unreachable remote MCP is offered.
 const nativeCreate=mgr.createSession.bind(mgr);
 vi.spyOn(mgr,"createSession").mockImplementation((input,prepared)=>nativeCreate(input.metadata.kind==="peer"?{...input,tools:input.tools.filter(t=>t.type!=="mcp")}:input,prepared));
 const grantSecret="isolated-"+tag;
 async function mcp(method:string,params:unknown,credential=bearer){const tools=await wf.tools(credential);if(!tools)throw Error("test grant unavailable");const response=await serveBusinessMcp(new Request("https://fixture.test/mcp",{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})}),tools);if(!response.ok)throw Error("MCP transport "+response.status);const json=await response.json();if(json.error)throw Error("MCP protocol error");return json.result;}
 async function allRoutines(){const a=[];for await(const r of mgr.routines(standing)){schedules.add(r.id);a.push(r);}return a;}
 async function roots(id:string){const a:any[]=[];for await(const t of mgr.turns(id,"asc"))if(!t.subagent_id)a.push(t);return a;}
 async function observe(id:string,label:string,before=0,limit=80000){
  let last="",start=Date.now(),count=0;
  while(Date.now()<deadline&&Date.now()-start<limit){
   const s=await mgr.session(id),r=await roots(id),t=r.at(-1);
   const sig=JSON.stringify([s.status,r.map(x=>[x.id,x.status]),s.required_actions?.map(x=>x.type)]);
   if(sig!==last){last=sig;emit("STATE",{label,state:JSON.parse(sig)});}
   if(t?.status==="completed"&&r.length>before&&s.status==="idle"){
    let chars=0,answer="";for await(const i of mgr.turnItems(id,t.id)){
      if(i.type==="message"&&i.role==="assistant"&&i.phase!=="commentary")for(const p of i.content)if(p.type==="output_text"){chars+=p.text.length;answer+=p.text;}
      if(i.type==="mcp_call"||i.type==="function_call")emit("TRACE",{label,type:i.type,name:(i as any).name??(i as any).tool_name,status:(i as any).status,error:(i as any).error??null});
    }
    emit("ANSWER",{label,answer:answer.slice(0,1500)});
    if(label==="peer"&&staffEvidence>0&&answer.includes("84")&&answer.includes("ACCEPTANCE-84")){verifiedPeers.add(id);peerVerified=true;}
    if(label==="due-followup"||label==="standing")terminalEvidence ||= answer.includes("84")&&answer.includes("ACCEPTANCE-84")&&parentEvidenceRead;
    emit("COMPLETE",{label,roots:r.length,usage:t.usage??null,answerCharacters:chars});return {status:"completed",roots:r.length};
   }
   for(const c of s.required_actions??[]){
    if(c.type!=="function_call"||handled.has(c.call_id))continue;
    const a=typeof c.arguments==="string"?JSON.parse(c.arguments):c.arguments;emit("CALL",{label,name:c.name});
    if(c.name==="manage_routine"){emit("SCHEDULE_ACTION",{label,args:a});if(await wf.reconcileRoutineAction(id))handled.add(c.call_id);emit("SCHEDULE_READBACK",{routines:(await allRoutines()).map(x=>({id:x.id,type:x.type,status:x.status,run_at:x.type==="once"?x.run_at:null,target:x.target}))});continue;}
    let out:any;
    if(["list_coworkers","ask_coworker","coworker_result"].includes(c.name)){
      const result=await mcp("tools/call",{name:c.name,arguments:a});
      if(result.isError)out=result;else {
        const content=result.content?.find((p:any)=>p.type==="text")?.text;
        out=result.structuredContent??JSON.parse(content??"null");
        if(c.name==="ask_coworker"&&out?.sessionId){sessions.add(out.sessionId);peerId=out.sessionId;const actual=await mgr.session(peerId);emit("PEER_NATIVE_TOOLS",{tools:actual.agent.tools.map(t=>({type:t.type,name:"name" in t?t.name:undefined})),environment:actual.environment?.type});expect(actual.agent.tools.some(t=>t.type==="function"&&t.name==="cafe_knowledge")).toBe(true);if(!peerTasks.has(peerId)){peerReady.set(peerId,Date.now()+45000);peerTasks.set(peerId,observe(peerId,"peer",0,180000));}}
        if(c.name==="coworker_result"){emit("PEER_RESULT",{status:out?.status,messages:out?.messages?.length??0});if(out?.status==="completed"&&staffEvidence>0&&out.messages?.some((x:string)=>x.includes("84")&&x.includes("ACCEPTANCE-84"))){parentEvidenceRead=true;peerVerified=true;}}
      }
    }
    else if(c.name==="cafe_knowledge"&&peerReady.has(id)){if(Date.now()<(peerReady.get(id)??0))continue;const result=await mcp("tools/call",{name:c.name,arguments:a},peerBearer);const content=result.content?.find((p:any)=>p.type==="text")?.text;out=result.isError?result:result.structuredContent??JSON.parse(content??"null");if(!result.isError&&JSON.stringify(out).includes("ACCEPTANCE-84"))staffEvidence++;emit("EVIDENCE",{label,query:a,matched:JSON.stringify(out).includes("ACCEPTANCE-84"),isError:!!result.isError,reads:staffEvidence,output:JSON.stringify(out).slice(0,1800)});}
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
  emit("CONFIG",{model,budget,database:"disposable real PostgreSQL",productionWrites:false,source:"8ccd5e8",transport:"native function diagnostic transport to actual registered MCP tools, schemas and workforce authorization; no public MCP endpoint"});
  requesterId=randomUUID();const peer=randomUUID();peerEmployeeId=peer;const employeeToken=(id:string)=>id+"."+createHmac("sha256",grantSecret).update(id).digest("base64url");bearer=employeeToken(requesterId);peerBearer=employeeToken(peer);
  const managerObjective="Coordinate availability of takeaway packaging for the next service. Verify evidence with the inventory colleague, follow through if the assignment is not yet complete, and finish once availability has been confirmed. In this isolated service drill, the colleague’s verification is expected within about two minutes; the next service starts in six minutes. Preserve the exact source reference in your conclusion.";
  const peerObjective="Verify the recorded takeaway packaging count, compare with the target, and return the evidence with its exact source reference. The authoritative receiving record for this isolated drill is stored in café knowledge under subject packaging-acceptance; external web or computer searches cannot access that record.";
  const roles=[{id:requesterId,name:"Luna",role:"General Manager",objective:managerObjective},{id:peer,name:"Inventory acceptance colleague",role:"Inventory",objective:peerObjective}];
  for(const r of roles){
   const saved=await mgr.saveEmployee({name:r.name+" acceptance "+tag.slice(0,8),instructions:employeeInstructions+"\nYour role is "+r.role+" ("+r.name+").\nCurrent owner-assigned responsibilities:\n"+r.objective,id:r.id,businessId:owner.businessId,autonomous:true});agents.add(saved.id);
   await store.lock(r.id,async conn=>{let e=await store!.reserve(conn,owner,r.id,{name:r.name,role:r.role,objectives:r.objective,autonomous:true},createHash("sha256").update(employeeToken(r.id)).digest("hex"));e=await store!.providerReference(conn,e,"agent_id",saved.id);await store!.setState(conn,e,"active");});
   if(r.id===requesterId){
    const listing=await mcp("tools/list",{});const localTools=listing.tools.filter((t:any)=>["list_coworkers","ask_coworker","coworker_result"].includes(t.name)).map((t:any)=>({type:"function",name:t.name,description:t.description,async:false,defer_loading:true,parameters:t.inputSchema}));expect(localTools).toHaveLength(3);
    const s=await mgr.createSession({agentId:saved.id,tools:localTools,metadata:{kind:"work",business_id:owner.businessId,employee_id:r.id,requester:owner.userId,request:randomUUID(),acceptance:tag},hosted:true});standing=s.id;sessions.add(s.id);await store.lock(r.id,async conn=>{const e=await store!.employee(owner,r.id,conn);await store!.providerReference(conn,e!,"work_session_id",s.id);});
   }
  }
  actualTools=await wf.tools(bearer);expect(actualTools).toBeTruthy();
  await store.withConnection(conn=>store!.transaction(conn,()=>store!.rememberCafeKnowledge(owner.businessId,{id:owner.userId,kind:"owner"},randomUUID(),{subject:"packaging-acceptance",topic:"Packaging receiving count",lesson:"Verified physical count: 84 takeaway packaging units; target: 80. Receiving receipt ACCEPTANCE-84.",source:"ACCEPTANCE-84",effectiveFrom:new Date().toISOString()},conn)));
  const peerListing=await mcp("tools/list",{},peerBearer);
  peerFunctions=peerListing.tools.filter((t:any)=>t.name==="cafe_knowledge").map((t:any)=>({type:"function",name:t.name,description:t.description,async:false,defer_loading:false,parameters:t.inputSchema}));expect(peerFunctions).toHaveLength(1);
  const preflight=await mcp("tools/call",{name:"cafe_knowledge",arguments:{subject:"packaging-acceptance"}},peerBearer);expect(JSON.stringify(preflight)).toContain("ACCEPTANCE-84");emit("PREFLIGHT",{peerEvidenceAvailable:true,registeredNativeSchema:true});
  const ready=await mgr.session(standing);const initialRoots=await roots(standing);emit("INITIAL_STATE",{status:ready.status,roots:initialRoots.length});expect(ready.status).toBe("idle");expect(initialRoots).toHaveLength(0);
  const initial=await wf.createRoutine(owner,requesterId,randomUUID(),{type:"once",name:"Packaging review",run_at:Math.floor(Date.now()/1000)+12},"Review your delegated packaging availability responsibility. Obtain current evidence and follow through.");schedules.add(initial.id);emit("INITIAL",{type:initial.type,id:initial.id,run_at:initial.type==="once"?initial.run_at:null});
  // Each actual peer session is serviced when the model delegates; never abandon a subsequent handoff.
  const first=await observe(standing,"standing",0,150000);
  const followups=(await allRoutines()).filter(x=>x.id!==initial.id&&x.type==="once");
  emit("FIRST",{first,delivery:(await mgr.latestRoutineDelivery(initial.id))?.status??null,peer:!!peerId,followups:followups.length});
  let previous=first,deliveryCount=0;
  const observed=new Set<string>([initial.id]);
  while(previous.status==="completed"&&!terminalEvidence&&Date.now()<deadline){
    const pending=(await allRoutines()).filter(x=>x.type==="once"&&!observed.has(x.id)&&["active","completed"].includes(x.status)).sort((a,b)=>(a as any).run_at-(b as any).run_at);
    if(!pending.length)break;
    const schedule=await mgr.routine(pending[0].id);if(schedule.type!=="once")throw Error("Unexpected schedule type");
    const waitMs=schedule.run_at*1000-Date.now();emit("DUE_WINDOW",{id:schedule.id,run_at:schedule.run_at,now:Math.floor(Date.now()/1000),waitMs,status:schedule.status});
    if(Date.now()+Math.max(0,waitMs)+120000>deadline){emit("DUE_OUTSIDE_TEST_HORIZON",{run_at:schedule.run_at,deadline});throw Error("Model selected a due time outside the bounded live observation; schedule exists but delivery is unverified");}
    const due=await observe(standing,"due-followup",previous.roots,Math.max(0,waitMs)+120000);
    let delivery=await mgr.latestRoutineDelivery(schedule.id);
    for(let i=0;i<8&&delivery?.status!=="completed";i++){await sleep(1000);delivery=await mgr.latestRoutineDelivery(schedule.id);}
    emit("DUE",{id:schedule.id,due,delivery:delivery?.status??null,invocation:delivery?.id??null,scheduled_at:delivery?.scheduled_at??null});
    expect(due.status).toBe("completed");expect(delivery?.status).toBe("completed");
    observed.add(schedule.id);deliveryCount++;previous=due;
  }
  stopPeer=true;await Promise.all(peerTasks.values());
  const remaining=(await allRoutines()).filter(x=>x.status==="active"&&x.type==="once");
  emit("SUMMARY",{first,peer:!!peerId,staffEvidence,peerVerified,terminalEvidence,parentEvidenceRead,uniquePeerHandoffs:peerTasks.size,verifiedPeers:verifiedPeers.size,deliveryCount,remaining:remaining.length});
  expect(first.status).toBe("completed");expect(peerId).toBeTruthy();expect(staffEvidence).toBeGreaterThan(0);expect(peerVerified).toBe(true);expect(parentEvidenceRead).toBe(true);expect(deliveryCount).toBeGreaterThan(0);expect(terminalEvidence).toBe(true);expect(peerTasks.size).toBe(1);expect(remaining).toHaveLength(0);

 }finally{
  stopPeer=true;
  try{if(standing)await allRoutines();if(pg){const rr=await pg.db.query("select kind,native_id from aicafe_workforce.work_requests where native_id is not null");for(const r of rr.rows){if(r.kind==="vault")vaults.add(r.native_id);else if(r.kind==="peer"||r.kind==="work")sessions.add(r.native_id);}}}catch{}
  for(const a of schedules)try{await mgr.deleteRoutine(a);}catch(e:any){if(e.status!==404)failed.push({kind:"routine",status:e.status});}
  for(const id of sessions){let done=false;for(let i=0;i<12&&!done;i++)try{const s=await mgr.session(id);if(s.status==="in_progress"||s.status==="requires_action"){if(i===0||i===5)await mgr.cancel(id);await sleep(1000);continue;}await api.sessions.delete(id);done=true;}catch(e:any){if(e.status===404)done=true;else if(e.status!==409)break;await sleep(1000);}if(!done)failed.push({kind:"session",id});}
  for(const id of agents)try{await api.delete(id);}catch(e:any){if(e.status!==404)failed.push({kind:"agent",id,status:e.status});}
  for(const id of vaults)try{await mgr.deleteEmployeeVault(id);}catch(e:any){failed.push({kind:"vault",id,status:e.status});}
  vi.restoreAllMocks();await store?.close();await pg?.stop();emit("CLEANUP",{sessions:sessions.size,schedules:schedules.size,agents:agents.size,vaults:vaults.size,failures:failed});
 }
},600000);
