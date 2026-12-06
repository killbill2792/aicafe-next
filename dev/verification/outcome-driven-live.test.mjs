// Disposable owner-authorized acceptance only. No product runtime changes.
import {it,expect} from "vitest";
import {randomUUID} from "node:crypto";
import {setTimeout as sleep} from "node:timers/promises";
import OpenAI from "openai";
import {WorkforceStore} from "../../src/business/workforce-store";
import {ManagedAgents} from "../../src/ai/managed-agents";
import {Workforce} from "../../src/application/workforce";
import {promptUserTool} from "../../src/application/generative-ui";

const emit=(k,v)=>console.log("OUTCOME "+k+" "+JSON.stringify(v));
const requireTrue=(v,tag)=>{if(!v)throw Error(tag)};
const chunks=(k,v)=>{const s=JSON.stringify(v);for(let i=0;i<s.length;i+=800)emit(k,{i,part:s.slice(i,i+800)})};
const safe=s=>String(s??"").replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi,"[email redacted]").replace(/\b(?:\+?1[-. ]?)?\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}\b/g,"[phone redacted]");
const objective="I want Seiyun to become more profitable without compromising product quality or customer experience. Review our recent business performance and identify the most valuable improvement we could make next week. Tell me what you would prioritize as my general manager and why.";
const boundary="Toast is strictly read-only. You may investigate using authorized business access but may not alter any operational source, make external commitments, send external communications, spend money or access other businesses. Keep customer and staff personal information out of reports. This is a temporary owner-authorized planning exercise; do not log in to external sites.";
const secondQuestion="I only have time for one improvement at Seiyun next week. What should I prioritize, what evidence supports it, and how would I know whether it helped?";

it("outcome-driven standing work and independent next decision",async()=>{
 const e=process.env;
 requireTrue(e.VERCEL_ENV==="preview"&&e.VERCEL_GIT_COMMIT_REF==="acceptance/outcome-driven-dec5","wrong_preview");
 const keys=["OPENAI_API_KEY","AICAFE_WORKFORCE_DATABASE_URL","AICAFE_EMPLOYEE_GRANT_SECRET","CAFE_BUSINESS_ID","AICAFE_MCP_URL","VERCEL_AUTOMATION_BYPASS_SECRET","AICAFE_LIVE_TEST_URL"];
 emit("PREFLIGHT",{sourceHead:"2a1fdf431e550a1d7cb170c48dfff765dbc77545",present:Object.fromEntries(keys.map(k=>[k,Boolean(e[k])]))});
 requireTrue(keys.every(k=>e[k]),"missing_config");
 const url=new URL(e.AICAFE_LIVE_TEST_URL);
 requireTrue(url.protocol==="https:"&&url.hostname==="aicafe-next-cg009ty59-stylits-projects.vercel.app"&&url.pathname==="/api/employee-mcp"&&!url.search&&!url.hash,"unexpected_endpoint");
 const store=new WorkforceStore(e.AICAFE_WORKFORCE_DATABASE_URL);
 const client=new OpenAI({maxRetries:0,timeout:25000});
 const api=client.beta.agents;
 // Test-only native spend bound on real session creation; no modifications to tools, Skill template, or inference input.
 const create=api.sessions.create.bind(api.sessions);
 api.sessions.create=(body,options)=>create({...body,spend_control:{limit:50}},options);
 const templateId="envtmpl_6b14f1847e208191b378e18040bd17e0";
 const managed=new ManagedAgents(client,"gpt-6-luna",e.AICAFE_MCP_URL,[{type:"function",async:false,defer_loading:true,...promptUserTool,parameters:{...promptUserTool.parameters}}],{url:url.toString(),protectionSecret:e.VERCEL_AUTOMATION_BYPASS_SECRET},templateId);
 const workforce=new Workforce(managed,store,e.AICAFE_EMPLOYEE_GRANT_SECRET);
 const ids=[randomUUID(),randomUUID()], touched=new Set(), sessions=new Map();
 let owner,phase="preflight",fatal,cleanupError,firstEvidence,secondEvidence,retained=[];
 const read=()=>workforce.withOwnerRead(owner,c=>store.cafeKnowledge(owner.businessId,{},c));
 const observe=async(sid,label)=>{
  let session,turn;
  for(let n=0;n<150;n++){
   session=await api.sessions.retrieve(sid);
   const turns=await api.sessions.turns.list(sid,{limit:20});
   turn=turns.data.find(t=>!t.subagent_id);
   if(turn&&["completed","failed","cancelled","canceled","incomplete"].includes(turn.status)&&session.status!=="in_progress"||["failed","budget_reached","requires_action"].includes(session.status))break;
   if(n%10===0)emit("PROGRESS",{label,status:session.status,turn:turn?.status??null});
   await sleep(2000);
  }
  const records=[],answers=[];
  for await(const item of api.sessions.items.list(sid,{order:"asc",limit:100})){
   if(item.type==="message"){
    for(const part of item.content??[]){
     if(item.role==="assistant"&&part.type==="output_text"){answers.push(safe(part.text));chunks("MESSAGE",{label,role:"assistant",text:safe(part.text)});}
     else if(item.role==="user"&&part.type==="input_text")chunks("MESSAGE",{label,role:"user",text:safe(part.text)});
    }
   }else if(item.type==="mcp_call"){
    let a=item.arguments;if(typeof a==="string"){try{a=JSON.parse(a)}catch{a={}}}
    const n=item.name,output=typeof item.output==="string"?item.output:JSON.stringify(item.output??null);
    const row={name:n,status:item.status,bytes:Buffer.byteLength(output),sourceRead:n==="toast_read"&&output.includes("Live Toast API"),error:Boolean(item.error)};
    if(n==="toast_read"){
      row.operation=a?.operation;row.query=Object.fromEntries(Object.entries(a?.query??{}).filter(([k])=>["businessDate","startDate","endDate","modifiedStartDate","modifiedEndDate","page","pageSize"].includes(k)));row.hasEntity=Boolean(a?.entityId);
      try{const outer=typeof item.output==="string"?JSON.parse(item.output):item.output;const part=outer?.content?.find(x=>x.type==="text");const result=JSON.parse(part.text);row.payloadKind=Array.isArray(result.payload)?"array":typeof result.payload;row.payloadCount=Array.isArray(result.payload)?result.payload.length:null;}catch{row.payloadParseable=false}
    }
    if(n==="cafe_knowledge"||n==="employee_lessons"){row.filter={subject:a?.subject,search:a?.search,reference:a?.reference,asOf:a?.asOf,pageSize:a?.pageSize};row.matchPrior=retained.some(x=>output.includes(x.id)||output.includes(x.subject));}
    if(n==="remember_cafe_knowledge"||n==="remember_lesson"||n==="revise_cafe_knowledge"){row.topic=safe(a?.topic??a?.replacement?.topic);row.subject=safe(a?.subject??a?.replacement?.subject);row.conceptCount=a?.conceptIds?.length??0;row.linkCount=a?.links?.length??0;}
    if(item.status==="failed")row.errorText=safe(output.slice(0,350));
    records.push(row);chunks("CALL",{label,...row});
   }else if(item.type==="command_execution"){const s=JSON.stringify(item);emit("COMMAND",{label,status:item.status,professionalRef:/cafe-(operations|finance|general-management|revenue-growth|people-management|experiential-learning)|foodon/i.test(s)});}
   else if(item.type==="function_call"){emit("FUNCTION",{label,name:item.name,status:item.status});}
   else if(item.type==="web_search_call"||item.type==="computer_use_call"){emit("OTHER",{label,type:item.type,status:item.status});}
  }
  const routines=[];for await(const a of api.automations.list({session_id:sid,limit:100})){if(a.target?.type==="existing_session"&&a.target.session_id===sid)routines.push({id:a.id,status:a.status,type:a.type,next:a.next_run_at??null});}
  emit("TURN",{label,sessionId:sid,turnId:turn?.id,status:turn?.status??null,sessionStatus:session?.status,usage:turn?.usage??null,spend:session?.spend_control,successfulToastReads:records.filter(x=>x.sourceRead&&x.status==="completed").length,toolCalls:records.length,routines});
  return {records,answers,sessionStatus:session?.status,turnStatus:turn?.status,routines};
 };
 const retireEmployee=async id=>{
  const emp=await store.employee(owner,id);if(!emp||emp.state==="removed")return;
  const result=await workforce.changeState(owner,id,"removed");
  requireTrue(result.state==="removed","employee_cleanup_failed");
  emit("REMOVED",{id});
 };
 try{
  owner=await store.withConnection(async c=>{
   const q=await c.query("select distinct authorized_by::text as owner from aicafe_workforce.employees where business_id=$1 and state='paused'",[e.CAFE_BUSINESS_ID]);
   const a=await c.query("select count(*)::int as active from aicafe_workforce.employees where business_id=$1 and state='active'",[e.CAFE_BUSINESS_ID]);
   requireTrue(q.rows.length===1&&a.rows[0].active===0,"unexpected_owner_or_active_workforce");
   const o={businessId:e.CAFE_BUSINESS_ID,userId:q.rows[0].owner};
   requireTrue(await store.ownerAuthorized(c,o),"owner_not_verified");return o;
  });
  const template=await api.environments.templates.retrieve(templateId);
  requireTrue(template.skills?.length===6,"template_missing");
  emit("BASELINE",{activeKnowledge:(await read()).length,skills:template.skills.length,existingActiveEmployees:0});
  // No manual task injection for the first employee: normal standing work starts on hiring.
  phase="standing_work";
  touched.add(ids[0]);
  const first=await workforce.provision(owner,ids[0],{name:"General Manager — acceptance "+ids[0].slice(0,8),role:"General Manager",objectives:objective+" "+boundary,autonomous:true});
  requireTrue(first.state==="active"&&first.work_session_id,"standing_work_not_started");sessions.set(first.id,first.work_session_id);
  emit("START",{label:"standing",id:first.id,sessionId:first.work_session_id,automatic:true,ownerObjective:objective});
  firstEvidence=await observe(first.work_session_id,"standing");
  retained=(await read()).filter(x=>x.contributor_id===first.id);
  for(const row of retained)chunks("KNOWLEDGE",{label:"standing",id:row.id,subject:row.subject,topic:row.topic,lesson:safe(row.lesson),source:safe(row.source),conceptIds:row.concept_ids,linkCount:row.links?.length??0,revision:row.revision});
  emit("LEARNED",{sharedRecords:retained.length,conceptIds:retained.reduce((n,x)=>n+(x.concept_ids?.length??0),0),links:retained.reduce((n,x)=>n+(x.links?.length??0),0),automaticStanding:true});
  phase="replacement";
  await retireEmployee(first.id);
  requireTrue((await read()).filter(x=>x.contributor_id===first.id).length===retained.length,"retained_records_lost");
  // A different employee, no earlier transcript, no product name or knowledge reference, no instruction to recall or remember.
  touched.add(ids[1]);
  const second=await workforce.provision(owner,ids[1],{name:"General Manager — independent "+ids[1].slice(0,8),role:"General Manager",objectives:"Improve sustainable cafe profitability and customer experience. "+boundary,autonomous:false});
  const next=await workforce.createConversation(owner,second.id,secondQuestion,"Next week's priorities",true,randomUUID());
  sessions.set(second.id,next.id);
  emit("START",{label:"independent",id:second.id,sessionId:next.id,automatic:false,ownerQuestion:secondQuestion});
  secondEvidence=await observe(next.id,"independent");
  const after=(await read()).filter(x=>x.contributor_id===second.id);
  for(const row of after)chunks("KNOWLEDGE",{label:"independent",id:row.id,subject:row.subject,topic:row.topic,lesson:safe(row.lesson),source:safe(row.source),conceptIds:row.concept_ids,linkCount:row.links?.length??0,revision:row.revision});
  emit("RESULT",{standingCompleted:firstEvidence.turnStatus==="completed",independentCompleted:secondEvidence.turnStatus==="completed",standingLiveReads:firstEvidence.records.filter(x=>x.sourceRead&&x.status==="completed").length,independentLiveReads:secondEvidence.records.filter(x=>x.sourceRead&&x.status==="completed").length,spontaneousSharedWrites:retained.length,spontaneousSecondWrites:after.length,spontaneousRecallOfPrior:secondEvidence.records.some(x=>x.name==="cafe_knowledge"&&x.status==="completed"&&x.matchPrior),standingNativeRoutines:firstEvidence.routines,independentNativeRoutines:secondEvidence.routines,ownerPromptsOnlyObjectives:true,notACertification:true});
 }catch(e){fatal=phase;emit("FAIL",{phase,name:e?.name,status:e?.status??null,code:e?.code??null,reason:/^[A-Za-z0-9_]+$/.test(e?.message??"")?e.message:null})}
 finally{
  for(const id of touched){try{await retireEmployee(id)}catch(e){cleanupError=true;emit("CLEANUP_ERROR",{stage:"employee",id,code:e?.code??null,status:e?.status??null})}}
  if(owner){try{
   let n=0;await workforce.withOwnerRead(owner,async c=>{
    for(const row of (await store.cafeKnowledge(owner.businessId,{},c)).filter(r=>touched.has(r.contributor_id))){
     const result=await store.reviseCafeKnowledge(owner.businessId,{kind:"owner",id:owner.userId},row.id,row.revision,undefined,c);requireTrue(result?.retired,"retirement_failed");n++;
    }
   });emit("CLEANUP",{retiredTestRecords:n});
  }catch(e){cleanupError=true;emit("CLEANUP_ERROR",{stage:"knowledge",code:e?.code??null})}}
  await store.close();
 }
 expect(fatal,"execution failed").toBeUndefined();expect(cleanupError,"cleanup incomplete").toBeUndefined();
},750000);
