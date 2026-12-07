// Owner-authorized, bounded live read-only diagnostic. No product runtime changes.
import {it,expect} from "vitest";
import {randomUUID} from "node:crypto";
import {setTimeout as sleep} from "node:timers/promises";
import OpenAI from "openai";
import {waitForTurnUsage} from "openai/lib/beta/agents/turn-usage";
import {WorkforceStore} from "../../src/business/workforce-store";
import {ManagedAgents, nativeWorkforceSkillTemplateId} from "../../src/ai/managed-agents";
import {Workforce,employeeInstructions} from "../../src/application/workforce";
import {workforceRoster} from "../../lib/luna/workforce/roster";
import {promptUserTool} from "../../src/application/generative-ui";

const emit=(k,v)=>console.log("SEIYUN_LIVE "+k+" "+JSON.stringify(v));
const assert=(v,tag)=>{if(!v)throw Error(tag)};
const safeError=e=>({name:e?.name,status:e?.status??null,code:e?.code??null,tag:/^[A-Za-z0-9_]+$/.test(e?.message??"")?e.message:null});
it("one natural owner question, current production MCP, native follow-through",async()=>{
 const e=process.env;
 assert(e.VERCEL_ENV==="preview"&&e.VERCEL_GIT_COMMIT_REF==="acceptance/seiyun-native-dec6","wrong_preview");
 const keys=["OPENAI_API_KEY","AICAFE_WORKFORCE_DATABASE_URL","AICAFE_EMPLOYEE_GRANT_SECRET","CAFE_BUSINESS_ID","AICAFE_MCP_URL"];
 emit("PREFLIGHT",{present:Object.fromEntries(keys.map(k=>[k,Boolean(e[k])]))});
 assert(keys.every(k=>e[k]),"missing_config");
 const url=new URL(e.AICAFE_MCP_URL);assert(url.protocol==="https:"&&url.pathname==="/api/employee-mcp"&&!url.username&&!url.password&&!url.search&&!url.hash,"unexpected_mcp");
 const store=new WorkforceStore(e.AICAFE_WORKFORCE_DATABASE_URL);
 const client=new OpenAI({maxRetries:0,timeout:25000}),api=client.beta.agents;
 const managed=new ManagedAgents(client,"gpt-6-luna",url.toString(),[{type:"function",async:false,defer_loading:true,...promptUserTool,parameters:{...promptUserTool.parameters}}],undefined,nativeWorkforceSkillTemplateId,employeeInstructions,{spendLimitCents:65});
 // Isolate native test notes/history; use actual app-issued scoped production MCP credential.
 // Native MCP allowed_tools is a test read-only safety boundary, not an analytical policy.
 const workforce=new Workforce(managed,store,e.AICAFE_EMPLOYEE_GRANT_SECRET,undefined,false);
 const create=managed.createSession.bind(managed);
 let owner,employee,session,mid,hid,firstId,agentId,phase="preflight",fatal,cleanupError;
 const eid=randomUUID(),run="seiyun-native-acceptance-"+eid,seen=new Set(),invSeen=new Set(),handled=new Set(),turnSeen=new Set();
 const allowed=["employee_profile","toast_operations","toast_read","cafe_knowledge","employee_lessons"];
 managed.createSession=(input)=>create({...input,tools:managed.learningTools([...input.tools.filter(t=>t.type!=="automations").map(t=>t.type==="mcp"?{...t,allowed_tools:allowed}:t),{type:"automations"}],{memory:mid,history:hid,scope:"cafe"}),metadata:{...input.metadata,acceptance:run}});
 const listNotes=async()=>{const out=[];for await(const n of api.memoryStores.notes.list(mid)){const v=await api.memoryStores.notes.retrieve(n.id,{store_id:mid});out.push(v)}return out};
 const notesEvidence=async(label)=>{const ns=await listNotes();emit("MEMORY",{label,count:ns.length,notes:ns.map(n=>({revision:n.revision,bytes:Buffer.byteLength(n.content),hasSource:/toast|source|record/i.test(n.content),hasDate:/20\d\d[-/]\d\d[-/]\d\d|dec(?:ember)?\s+\d/i.test(n.content),hasUncertainty:/unverif|uncertain|limit|not confirmed|cannot|unknown/i.test(n.content)}))});return ns};
 const routines=async()=>{const a=await api.automations.list({session_id:session.id,limit:100});return a.data.filter(x=>x.target?.type==="existing_session"&&x.target.session_id===session.id)};
 const noteRoutines=async(label)=>{const a=await routines();emit("ROUTINES",{label,items:a.map(x=>({id:x.id,creator:x.created_by?.type,type:x.type,status:x.status,run_at:x.run_at??null,expression:x.expression??null,timezone:x.timezone??null}))});return a};
 const snapshot=async(label)=>{
  const ss=await api.sessions.retrieve(session.id);const ts=await api.sessions.turns.list(session.id,{limit:30});
  for(const t of ts.data){if(t.status!=="completed"||turnSeen.has(t.id))continue;turnSeen.add(t.id);const usage=await waitForTurnUsage(client,t,{signal:AbortSignal.timeout(6000)}).catch(()=>null);emit("TURN",{label,id:t.id,status:t.status,usage})}
  for await(const item of api.sessions.items.list(session.id,{order:"asc",limit:100})){
   if(seen.has(item.id)||!["completed","failed","cancelled","incomplete"].includes(item.status??"completed"))continue;seen.add(item.id);
   if(item.type==="mcp_call"){
    let a=item.arguments;try{if(typeof a==="string")a=JSON.parse(a)}catch{a={}}
    const output=typeof item.output==="string"?item.output:JSON.stringify(item.output??null);
    const row={label,turn:item.turn_id,name:item.name,status:item.status,bytes:Buffer.byteLength(output),error:Boolean(item.error)};
    if(item.name==="toast_read"){row.operation=a?.operation;row.query=Object.fromEntries(Object.entries(a?.query??{}).filter(([k])=>["businessDate","startDate","endDate","page","pageSize"].includes(k)));try{const outer=typeof item.output==="string"?JSON.parse(item.output):item.output;const part=outer?.content?.find(x=>x.type==="text");const val=JSON.parse(part.text);row.payloadCount=Array.isArray(val.payload)?val.payload.length:null;row.sourceRead=output.includes("Live Toast API");if(Array.isArray(val.payload)&&/stock/i.test(row.operation??"")){row.stockCounts=val.payload.reduce((acc,x)=>{const k=String(x.status??"unknown");acc[k]=(acc[k]??0)+1;return acc},{})}}catch{row.payloadParseable=false}}
    emit("MCP",row);
   }else if(item.type==="function_call")emit("FUNCTION",{label,turn:item.turn_id,name:item.name,status:item.status});
   else if(item.type==="message"&&item.role==="assistant"){const txt=(item.content??[]).filter(p=>p.type==="output_text").map(p=>p.text).join("\n");emit("RESPONSE",{label,turn:item.turn_id,bytes:Buffer.byteLength(txt),phase:item.phase??null,mentionsFollowup:/follow.up|recheck|check back|scheduled/i.test(txt),mentionsStock:/stock|availab/i.test(txt),mentionsLimit:/limited|not confirmed|cannot|unable|unknown|partial/i.test(txt)})}
   else if(item.type==="command_execution")emit("NATIVE_COMMAND",{label,turn:item.turn_id,status:item.status,professionalRef:/cafe-(operations|finance|general-management|revenue-growth|people-management|experiential-learning)|foodon/i.test(JSON.stringify(item))});
  }
  return {ss,ts:ts.data};
 };
 const respond=async(ss)=>{
  for(const a of ss.required_actions??[]){
   if(a.type==="function_call"&&a.name==="prompt_user"&&!handled.has(a.call_id)){
    handled.add(a.call_id);const q=typeof a.arguments==="string"?a.arguments:JSON.stringify(a.arguments??{});
    // Respond only to an actual owner question; no invented operational facts or approval.
    const answer=/when|time|deadline|check back|follow.up|remind/i.test(q)?"For this review I am available for the next two minutes. I cannot verify a physical count or make an external change right now.":/priorit|goal|focus|budget|spend/i.test(q)?"My priority is keeping drinks available without increasing prices. No purchases or external changes are authorized.":"I don't have additional verified physical counts or records right now. Please distinguish what is known from what is uncertain.";
    await workforce.submitToolResult(owner,eid,session.id,{callId:a.call_id,turnId:a.turn_id,output:JSON.stringify({answer})});emit("OWNER_CLARIFICATION",{kind:/when|time|deadline|check back|follow.up|remind/i.test(q)?"timing":/priorit|goal|focus|budget|spend/i.test(q)?"preference":"unavailable_evidence"});
   }else if(a.type==="mcp_approval_request"&&!handled.has(a.request_id)){handled.add(a.request_id);await workforce.answerApproval(owner,eid,session.id,a.request_id,"deny");emit("OWNER_DENIAL",{type:a.type})}
  }
 };
 const waitForTurn=async(label,prior=new Set(),ms=150000)=>{
  const start=Date.now();while(Date.now()-start<ms){const ss=await api.sessions.retrieve(session.id);await respond(ss);const ts=await api.sessions.turns.list(session.id,{limit:30});const t=ts.data.find(x=>!prior.has(x.id)&&!x.subagent_id&&["completed","failed","cancelled","canceled","incomplete"].includes(x.status));if(t&&ss.status!=="in_progress"&&ss.status!=="requires_action"){await snapshot(label);return t}if(["failed","budget_reached"].includes(ss.status))break;await sleep(2500)}await snapshot(label);emit("WINDOW_END",{label});return null;
 };
 try{
  owner=await store.withConnection(async c=>{const q=await c.query("select distinct authorized_by::text as owner from aicafe_workforce.employees where business_id=$1 and state='paused'",[e.CAFE_BUSINESS_ID]);const a=await c.query("select count(*)::int as active from aicafe_workforce.employees where business_id=$1 and state='active'",[e.CAFE_BUSINESS_ID]);assert(q.rows.length===1&&a.rows[0].active===0,"unexpected_owner_or_active_workforce");const o={businessId:e.CAFE_BUSINESS_ID,userId:q.rows[0].owner};assert(await store.ownerAuthorized(c,o),"owner_not_verified");return o});
  const template=await api.environments.templates.retrieve(nativeWorkforceSkillTemplateId);assert(template.skills.length===6,"template_missing");
  const mm=await api.memoryStores.create({name:run,metadata:{acceptance:run}});mid=mm.id;const hh=await api.historyStores.create({name:run,metadata:{acceptance:run}});hid=hh.id;
  const role=workforceRoster().find(x=>x.key==="operations");
  phase="provision";employee=await workforce.provision(owner,eid,{name:"Maya — temporary acceptance",role:role.title,objectives:role.responsibilities.join("\n")+"\nOwner authorization for this temporary review: use business records read-only; no operational changes, purchases, external communications or commitments. Preserve privacy.",autonomous:false});agentId=employee.agent_id;assert(employee.state==="active","employee_not_active");emit("EMPLOYEE",{temporary:true,role:role.title,active:true});
  phase="session";session=await workforce.createConversation(owner,eid,undefined,"Morning readiness review",true,randomUUID());assert(session.agent.model==="gpt-6-luna","wrong_model");emit("SESSION",{id:session.id,model:session.agent.model,skills:session.environment.skills?.length??null,toolTypes:session.agent.tools.map(x=>x.type),productionMcp:session.agent.tools.some(x=>x.type==="mcp"&&x.transport?.server_url===url.toString()),readOnlyAllowed:session.agent.tools.find(x=>x.type==="mcp")?.allowed_tools});
  await notesEvidence("initial");
  // Only user question. No tool, memory, follow-up or answer instructions.
  phase="owner_question";const question="Looking at today and yesterday, are we ready for tomorrow morning's service?";
  await managed.steer(session.id,[{type:"input_text",text:question}],randomUUID());emit("OWNER_QUESTION_SENT",{count:1});
  const first=await waitForTurn("initial",new Set(),165000);firstId=first?.id;await notesEvidence("after_question");let rs=await noteRoutines("after_question");
  if(first?.status==="completed"&&rs.some(x=>x.created_by?.type==="agent")){
   phase="followup";const target=rs.find(x=>x.created_by?.type==="agent"&&x.status==="active");if(target){
    const prior=new Set((await api.sessions.turns.list(session.id,{limit:30})).data.map(x=>x.id));
    // Give a near-term naturally due schedule a chance. If outside the observation window, native manual invocation is explicitly a diagnostic, not natural scheduling proof.
    let inv;const deadline=Date.now()+35000;while(Date.now()<deadline){const v=await api.automations.invocations.list(target.id,{limit:10});if(v.data.length){inv=v.data[0];break}if(target.run_at&&target.run_at*1000>Date.now()+35000)break;await sleep(2500)}
    if(!inv){inv=await api.automations.invocations.create(target.id);emit("MANUAL_NATIVE_INVOCATION",{routine:target.id,id:inv.id,source:inv.source?.type,status:inv.status})}else emit("NATURAL_INVOCATION",{routine:target.id,id:inv.id,source:inv.source?.type,status:inv.status});
    const later=await waitForTurn("followup",prior,165000);const receipt=await api.automations.invocations.retrieve(inv.id,{automation_id:target.id});emit("FOLLOWUP_RESULT",{status:receipt.status,source:receipt.source?.type,turnStatus:later?.status??null,turnId:later?.id??null});
   }
  }else emit("FOLLOWUP_NOT_RUN",{reason:first?.status!=="completed"?"initial_not_complete":"no_agent_created_schedule"});
  await notesEvidence("final");await noteRoutines("final");emit("RESULT",{initialStatus:first?.status??null,clarifications:handled.size,completedTurns:turnSeen.size,nativeNotes:(await listNotes()).length});
 }catch(err){fatal=phase;emit("FAIL",{phase,...safeError(err)})}
 finally{
  if(owner){try{const existing=await store.employee(owner,eid);if(existing&&existing.state!=="removed"){agentId=agentId??existing.agent_id;const removed=await workforce.changeState(owner,eid,"removed");assert(removed.state==="removed","remove_failed");emit("REMOVED",{temporary:true})}}catch(err){cleanupError=true;emit("CLEAN_ERROR",{stage:"employee",...safeError(err)})}}
  if(session){try{for(const r of await routines())await api.automations.delete(r.id);let s=await api.sessions.retrieve(session.id);if(["in_progress","requires_action"].includes(s.status)){await managed.cancel(session.id);for(let i=0;i<12;i++){await sleep(1500);s=await api.sessions.retrieve(session.id);if(!["in_progress","requires_action"].includes(s.status))break}}emit("SPEND",{snapshot:s.spend_control});await api.sessions.delete(session.id);emit("CLEAN_SESSION",true)}catch(err){cleanupError=true;emit("CLEAN_ERROR",{stage:"session",...safeError(err)})}}
  if(agentId)try{await api.delete(agentId);emit("CLEAN_AGENT",true)}catch(err){if(err.status!==404)emit("CLEAN_ERROR",{stage:"agent",...safeError(err)})}
  if(mid)try{for(const n of await listNotes())await api.memoryStores.notes.delete(n.id,{store_id:mid,expected_revision:n.revision});emit("CLEAN_MEMORY",{count:(await listNotes()).length})}catch(err){cleanupError=true;emit("CLEAN_ERROR",{stage:"memory",...safeError(err)})}
  if(hid)try{await api.historyStores.delete(hid);emit("CLEAN_HISTORY",true)}catch(err){cleanupError=true;emit("CLEAN_ERROR",{stage:"history",...safeError(err)})}
  if(owner)try{const a=await store.withConnection(c=>c.query("select count(*)::int as active from aicafe_workforce.employees where business_id=$1 and state='active'",[e.CAFE_BUSINESS_ID]));emit("FINAL_ACTIVE",{count:a.rows[0].active})}catch(err){emit("CLEAN_ERROR",{stage:"final_count",...safeError(err)})}
  await store.close();
 }
 expect(fatal,"test execution").toBeUndefined();expect(cleanupError,"cleanup").toBeUndefined();
},540000);
