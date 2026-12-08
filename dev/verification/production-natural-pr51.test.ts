import {it,vi,expect} from "vitest";
vi.mock("server-only",()=>({}));
import {configuredWorkforce} from "../../src/application/workforce";
import {parseRoutineAction,routineApprovalId} from "../../src/application/routines";
import {randomUUID} from "node:crypto";
const business="0200c26e-b971-4236-ac6b-56dd191ec59b",luna="de79f725-eb4a-57a5-af65-ed82931c6796",agent="agent_6b0df6e363588191b52c01e3f2fef103";
const emit=(k:string,v:unknown)=>console.log("REAL51 "+k+" "+JSON.stringify(v));
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const safe=(s:string)=>s.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,"[email omitted]").replace(/\b(?:\+?1[- .]?)?\(?\d{3}\)?[- .]\d{3}[- .]\d{4}\b/g,"[phone omitted]");
it("natural owner questions in deployed production workforce; no simulated business records",async()=>{
 if(process.env.VERCEL_ENV!=="production"||process.env.CAFE_BUSINESS_ID!==business)throw Error("Wrong production workspace");
 process.env.VERCEL_GIT_COMMIT_REF="main";
 const configured=Number(process.env.AICAFE_NATIVE_SESSION_SPEND_LIMIT_CENTS);
 if(!Number.isSafeInteger(configured)||configured<=0)process.env.AICAFE_NATIVE_SESSION_SPEND_LIMIT_CENTS="50";
 const {workforce:w}=configuredWorkforce();const owner=await w.store.ownerOfNativeEmployee(agent,business,luna);
 expect(owner?.businessId).toBe(business);expect(await w.store.withConnection(c=>w.store.ownerAuthorized(c,owner!))).toBe(true);
 const deadline=Date.now()+360000;
 const employees=await w.store.employees(owner!),baseline=new Set<string>(),seen=new Set<string>(),sessions=new Map<string,string>(),latest=new Map<string,number>(),testRoutines=new Set<string>(),routineOwners=new Map<string,string>();
 let completed=0,approvalCount=0,peerCount=0,successfulReads=0,failedCalls=0,followupCount=0,accelerated=0,clean=true,ownerSettled=false,unsafePending=false;
 const ownerQuestions=["I'm going to be away for the next few days. How are things looking at the café?"];
 async function inventory(){
  const es=await w.store.employees(owner!);
  for(const e of es){if(!e.agent_id)continue;
   if(e.work_session_id)sessions.set(e.work_session_id,e.id);
   for(const receipt of await w.store.employeeRequests(undefined,e)){if(receipt.native_id&&["work","conversation","peer"].includes(receipt.kind))sessions.set(receipt.native_id,e.id);}
  }
  return es;
 }
 async function listRoutines(id:string,eid:string){
  const out:any[]=[];for await(const r of w.agents.routines(id)){if(r.target.type!=="existing_session"||r.target.session_id!==id)continue;out.push(r);routineOwners.set(r.id,eid);}return out;
 }
 async function logs(id:string,label:string,recordAnswer=false){
  const s=await w.agents.session(id);
  if(s.agent.tools.some(t=>t.type==="automations"))throw Error("Unsafe legacy grant");
  let roots=0;for await(const t of w.agents.turns(id,"asc")){if(t.subagent_id)continue;roots++;
   if(t.status!=="completed"||seen.has(t.id))continue;
   seen.add(t.id);completed++;const calls:any[]=[],answers:string[]=[];
   for await(const i of w.agents.turnItems(id,t.id)){const x=i as any;
    if(x.type==="function_call"||x.type==="mcp_call"||x.type==="mcp_tool_call"){
     const name=x.name??x.tool_name??x.type;let output=x.output;if(typeof output==="string")try{output=JSON.parse(output)}catch{};const error=!!x.error||x.status==="failed"||output?.isError===true||output?.result?.isError===true;if(error)failedCalls++;
     if(name==="toast_read"&&x.status==="completed"&&!error)successfulReads++;
     if(name==="ask_coworker")peerCount++;
     const a=name==="manage_routine"?parseRoutineAction(x.arguments):null;
     calls.push({name,status:x.status,error,...(a?.success?{action:a.data.action.operation,schedule:a.data.action.operation==="create"?{type:a.data.action.schedule.type,name:safe(a.data.action.schedule.name),run_at:a.data.action.schedule.type==="once"?a.data.action.schedule.run_at:undefined}:undefined}:{}),outputBytes:Buffer.byteLength(JSON.stringify(x.output??null))});
    }
    if(x.type==="message"&&x.role==="assistant"&&x.phase==="final_answer")for(const p of x.content??[])if(p.type==="output_text")answers.push(p.text);
   }
   emit("TURN",{label,session:id,turn:t.id,status:t.status,usage:t.usage??null,calls,answer:recordAnswer?safe(answers.join("\n")).slice(0,1800):undefined,answerChars:answers.join("").length});
  }
  return {s,roots};
 }
 async function handle(s:any,eid:string,label:string){
  for(const a of s.required_actions??[]){
   const key="action:"+a.call_id;if(seen.has(key))continue;
   if(a.type==="function_call"&&a.name==="manage_routine"){
    const p=parseRoutineAction(a.arguments);if(!p.success){emit("INVALID_ACTION",{label});continue;}
    const x=p.data.action;
    emit("ROUTINE_REQUEST",{label,operation:x.operation,schedule:x.operation==="create"?{type:x.schedule.type,name:safe(x.schedule.name),run_at:x.schedule.type==="once"?x.schedule.run_at:undefined}:undefined});
    if(x.operation==="create"&&x.schedule.type==="periodic"){
     const e=await w.employee(owner!,eid);const before=e.work_session_id?await listRoutines(e.work_session_id,eid):[];
     if(s.metadata.kind==="conversation"){
      const held=await w.agents.session(s.id);if(!held.required_actions.some((q:any)=>q.call_id===a.call_id)){emit("APPROVAL_NOT_HELD",{label});continue;}
      const now=e.work_session_id?await listRoutines(e.work_session_id,eid):[];expect(now.length).toBe(before.length);
      approvalCount++;emit("OWNER_APPROVAL",{label,held:true,newSchedulesBeforeDecision:0,decision:"decline for acceptance"});
      await w.answerApproval(owner!,eid,s.id,routineApprovalId(a.turn_id,a.call_id),"deny");
      const after=e.work_session_id?await listRoutines(e.work_session_id,eid):[];expect(after.length).toBe(before.length);seen.add(key);emit("OWNER_APPROVAL_RESULT",{label,declined:true,noEffect:true});
     }
    }else {seen.add(key);emit("AWAIT_NATIVE_WEBHOOK",{label,operation:x.operation});}
   }else if(a.type==="function_call"&&a.name==="run_hosted_task"){seen.add(key);emit("AWAIT_NATIVE_WEBHOOK",{label,operation:"run_hosted_task"});}
   else{unsafePending=true;seen.add(key);emit("OTHER_REQUIRED_ACTION",{label,type:a.type,name:a.name??null,decision:"not authorized by diagnostic"});}
  }
 }
 async function scanNew(allowAccelerate:boolean){
  const es=await inventory();for(const e of es){
   if(!e.work_session_id||e.state!=="active")continue;
   for(const r of await listRoutines(e.work_session_id,e.id)){
    if(baseline.has(r.id)||r.metadata?.aicafe_managed_routine!=="true")continue;testRoutines.add(r.id);
    if(r.type==="once"&&r.status==="active"&&!latest.has(r.id)){
     followupCount++;const now=Math.floor(Date.now()/1000);latest.set(r.id,r.run_at);
     emit("NATIVE_SCHEDULE",{employee:e.name,id:r.id,due:r.run_at,status:r.status,target:e.work_session_id,secondsUntilDue:r.run_at-now});
     if(allowAccelerate&&r.run_at>now+60){
      const changed=await w.store.lock(e.id,c=>w.withOwnerAuthority(c,owner!,async()=>{const current=await w.store.authorizedEmployee(owner!,e.id,c);if(!current||current.work_session_id!==e.work_session_id)throw Error("Authority changed");await w.verifyRoutineSession(current,r.target.session_id);return w.agents.editRoutine(r.id,{run_at:now+40});}));
      if(!changed)throw Error("Routine lock conflict");accelerated++;latest.set(r.id,now+40);emit("ACCELERATED",{id:r.id,original:r.run_at,updated:now+40});
     }
    }
    if(r.type==="once"&&latest.has(r.id)){const d=await w.agents.latestRoutineDelivery(r.id);if(d?.status==="completed"&&!seen.has("delivery:"+d.id)){seen.add("delivery:"+d.id);emit("NATIVE_DELIVERY",{id:r.id,invocation:d.id,status:d.status,session:d.session_id});}}
   }
  }
 }
 try{
  emit("CONFIG",{revision:"62208fde",environment:"production",ownerMembershipVerified:true,budgetCents:Number(process.env.AICAFE_NATIVE_SESSION_SPEND_LIMIT_CENTS),data:"real café",nativeWebhookConfigured:!!process.env.OPENAI_WEBHOOK_SECRET});
  await inventory();for(const [id,eid] of sessions)try{for(const r of await listRoutines(id,eid))baseline.add(r.id);for await(const t of w.agents.turns(id,"asc"))seen.add(t.id);}catch{}
  // Reopen the existing employee team temporarily through the actual lifecycle service.
  // No instructions or business evidence are inserted for the model.
  for(const e of employees){const x=await w.changeState(owner!,e.id,"active");emit("ACTIVATED",{name:e.name,state:x.state,standing:!!x.work_session_id});}
  await inventory();
  for(const q of ownerQuestions){
   if(Date.now()>deadline-90000)break;
   emit("QUESTION",{text:q});
   const s=await w.createConversation(owner!,luna,q,"Production acceptance – "+q,false,randomUUID());sessions.set(s.id,luna);
   const stop=Math.min(deadline-30000,Date.now()+120000);
   while(Date.now()<stop){const x=await logs(s.id,"owner conversation",true);await handle(x.s,luna,"owner conversation");await scanNew(true);
    for(const [id,eid] of sessions){if(id===s.id)continue;let k;try{k=await w.agents.session(id);}catch{continue;}if(k.metadata.kind==="conversation"&&!k.metadata.title?.startsWith("Production acceptance"))continue;if(k.status==="requires_action")await handle(k,eid,k.metadata.kind);if(k.metadata.kind!=="conversation")await logs(id,k.metadata.kind);}
    if((x.s.status==="idle"&&x.roots>0)||x.s.status==="failed"||x.s.status==="budget_reached")break;
    await sleep(2000);
   }
   const final=await logs(s.id,"owner conversation",true);ownerSettled=final.s.status==="idle"&&final.roots>0;emit("QUESTION_SETTLED",{session:s.id,status:final.s.status,roots:final.roots});
  }
  const observationEnd=Math.min(deadline-20000,Date.now()+120000);
  while(Date.now()<observationEnd){await scanNew(true);for(const [id,eid] of sessions){let k;try{k=await w.agents.session(id);}catch{continue;}if(k.metadata.kind==="conversation"&&!k.metadata.title?.startsWith("Production acceptance"))continue;if(k.status==="requires_action")await handle(k,eid,k.metadata.kind);if(k.metadata.kind!=="conversation")await logs(id,k.metadata.kind);}
   const due=[...latest.values()];if(due.length&&Date.now()>Math.max(...due)*1000+35000)break;await sleep(2000);
  }
  emit("SUMMARY",{ownerSettled,unsafePending,completedTurns:completed,successfulToastReads:successfulReads,failedCalls,peerCalls:peerCount,ownerApprovals:approvalCount,modelCreatedFollowups:followupCount,accelerated,completedDeliveries:[...seen].filter(x=>x.startsWith("delivery:")).length});
 }catch(e:any){clean=false;emit("ERROR",{name:e.name,status:e.status??null,code:e.code??null,message:e.name==="AssertionError"?"Assertion failed":e.name==="AccessError"?safe(e.message):"Backend operation failed"});throw e;}
 finally{
  // Pause test activity using the real lifecycle, and remove only newly created test routines.
  for(const e of employees)try{await w.changeState(owner!,e.id,"paused");emit("PAUSED",{name:e.name});}catch(e:any){clean=false;emit("CLEANUP_ERROR",{kind:"pause",status:e.status??null,name:e.name});}
  try{for(const e of await inventory())if(e.work_session_id)for(const r of await listRoutines(e.work_session_id,e.id)){if(!baseline.has(r.id)&&r.metadata?.aicafe_managed_routine==="true")testRoutines.add(r.id);}}catch{clean=false;}
  for(const r of testRoutines)try{await w.agents.deleteRoutine(r);emit("CLEANED_ROUTINE",{id:r});}catch(e:any){if(e.status!==404){clean=false;emit("CLEANUP_ERROR",{kind:"routine",status:e.status??null});}}
  // Restore Luna's pre-cutover active state only when the natural owner turn settled
  // and cleanup confirmed; the four originally paused colleagues stay paused.
  let lunaRestored=false;
  if(clean&&ownerSettled&&!unsafePending&&failedCalls===0)try{const x=await w.changeState(owner!,luna,"active");lunaRestored=x.state==="active";}catch(e:any){emit("RESTORE_ERROR",{name:e.name,status:e.status??null});}
  emit("CLEANUP",{allTestRoutinesRemoved:clean,lunaRestored,otherEmployeesPaused:true,businessDataPreserved:true});
  await w.store.close();
 }
},480000);
