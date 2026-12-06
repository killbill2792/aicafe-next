// Owner-authorized, disposable acceptance driver. Not part of product runtime or ordinary CI.
// Runs only in the protected, explicitly configured acceptance preview; never from main.
import { it, expect } from "vitest";
import { createHmac, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import OpenAI from "openai";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { WorkforceStore } from "../../src/business/workforce-store";
import { ManagedAgents } from "../../src/ai/managed-agents";
import { Workforce } from "../../src/application/workforce";
import { promptUserTool } from "../../src/application/generative-ui";

const emit = (event, details) => console.log("LIVE_CYCLE " + event + " " + JSON.stringify(details));
const requireTrue = (condition, tag) => { if (!condition) throw Error(tag); };
it("owner-authorized native connected acceptance", async () => {
  const e = process.env;
  requireTrue(e.VERCEL_ENV === "preview" && e.VERCEL_GIT_COMMIT_REF === "acceptance/live-workforce-dec5", "wrong_preview");
  const names = ["OPENAI_API_KEY","AICAFE_WORKFORCE_DATABASE_URL","AICAFE_EMPLOYEE_GRANT_SECRET","CAFE_BUSINESS_ID","AICAFE_MCP_URL","VERCEL_AUTOMATION_BYPASS_SECRET","AICAFE_LIVE_TEST_URL"];
  emit("PREFLIGHT", { present: Object.fromEntries(names.map(k => [k,Boolean(e[k])])), sourceHead:"2a1fdf431e550a1d7cb170c48dfff765dbc77545" });
  requireTrue(names.every(k => e[k]),"missing_preview_config");
  const url = new URL(e.AICAFE_LIVE_TEST_URL);
  requireTrue(url.protocol === "https:" && url.hostname.endsWith(".vercel.app") && url.pathname === "/api/employee-mcp" && !url.username && !url.password && !url.search && !url.hash,"invalid_mcp_target");
  const store = new WorkforceStore(e.AICAFE_WORKFORCE_DATABASE_URL);
  const client = new OpenAI({maxRetries:0,timeout:25000});
  const api = client.beta.agents;
  const templateId="envtmpl_6b14f1847e208191b378e18040bd17e0";
  const managed = new ManagedAgents(client,"gpt-6-luna",e.AICAFE_MCP_URL,[{type:"function",async:false,defer_loading:true,...promptUserTool,parameters:{...promptUserTool.parameters}}],{url:url.toString(),protectionSecret:e.VERCEL_AUTOMATION_BYPASS_SECRET},templateId);
  const workforce = new Workforce(managed,store,e.AICAFE_EMPLOYEE_GRANT_SECRET);
  const ids = [randomUUID(),randomUUID()], sessions = new Map(), subject="live-acceptance/"+randomUUID();
  let owner, phase="owner_scope", primaryError, cleanupError;
  const touched = new Set();
  const read = () => workforce.withOwnerRead(owner,c=>store.cafeKnowledge(owner.businessId,{subject},c));
  const observe = async (session, label) => {
    let s, t;
    for (let n=0;n<100;n++) {
      s=await api.sessions.retrieve(session.id);
      const turns=await api.sessions.turns.list(session.id,{limit:10});
      t=turns.data.find(x=>!x.subagent_id);
      if (t && ["completed","failed","cancelled","canceled"].includes(t.status) || ["failed","budget_reached","requires_action"].includes(s.status)) break;
      await sleep(1500);
    }
    const items=[];
    for await(const it of api.sessions.items.list(session.id,{order:"asc",limit:100})) {
      if (it.type==="mcp_call") items.push({name:it.name,status:it.status,server:it.server_label,error:Boolean(it.error),outputBytes:Buffer.byteLength(JSON.stringify(it.output??null)),sourceRead:it.name==="toast_read"&&JSON.stringify(it.output??null).includes("Live Toast API"),hasSubject:JSON.stringify(it.output??null).includes(subject)});
      else if (it.type==="command_execution") items.push({name:"native_command",status:it.status,referenceDiscovered:/cafe-operations|cafe-experiential-learning|SKILL\.md/i.test(JSON.stringify(it.action??it.command??"")+JSON.stringify(it.output??""))});
    }
    emit("TURN",{label,sessionId:session.id,turnId:t?.id,status:t?.status,sessionStatus:s?.status,usage:t?.usage,spend:s?.spend_control,items});
    requireTrue(t?.status==="completed"&&s?.status==="idle",label+"_turn_incomplete");
    return items;
  };
  const create = async (index, objective) => {
    const id=ids[index];
    touched.add(id);
    const employee=await workforce.provision(owner,id,{name:"Live acceptance "+(index+1)+" "+subject.slice(-8),role:index===0?"Operations acceptance":"Independent operations review",objectives:objective,autonomous:false});
    requireTrue(employee.state==="active"&&employee.agent_id,"provision_not_active");
    emit("EMPLOYEE",{id,index,autonomous:false,state:employee.state});
    return employee;
  };
  const start = async (employee, message, label) => {
    const s=await workforce.createConversation(owner,employee.id,undefined,"Read-only live acceptance",true,randomUUID());
    sessions.set(employee.id,s.id);
    const bounded=await api.sessions.update(s.id,{spend_control:{limit:30}},{maxRetries:0});
    requireTrue(bounded.spend_control?.limit===30,"native_budget_not_confirmed");
    emit("SESSION",{label,id:s.id,templateId,model:bounded.agent.model,spend:bounded.spend_control});
    await workforce.submitConversation(owner,employee.id,s.id,[{type:"input_text",text:message}],randomUUID());
    return observe(s,label);
  };
  try {
    const result=await store.withConnection(async c=>{
      const q=await c.query("select distinct authorized_by::text as owner from aicafe_workforce.employees where business_id=$1 and state='paused'",[e.CAFE_BUSINESS_ID]);
      const a=await c.query("select count(*)::int as active from aicafe_workforce.employees where business_id=$1 and state='active'",[e.CAFE_BUSINESS_ID]);
      requireTrue(q.rows.length===1&&a.rows[0].active===0,"unexpected_live_owner_or_active_workforce");
      const o={businessId:e.CAFE_BUSINESS_ID,userId:q.rows[0].owner};
      requireTrue(await store.ownerAuthorized(c,o),"owner_authority_not_verified");
      return o;
    }); owner=result;
    const template=await api.environments.templates.retrieve(templateId);
    requireTrue(template.skills?.length===6,"native_template_not_exact");
    emit("OWNER_BOUNDARY",{ownerAuthorized:true,existingActiveEmployees:0,skills:template.skills.length});
    const rules="This is an owner-authorized live acceptance exercise. Toast is STRICTLY READ ONLY. Use authorized MCP to obtain menu or product evidence only; avoid customer/staff personal information, browser sign-in, external messages, purchases, schedules, or other external effects. Do not write to Toast or any operational source. No raw vendor payloads, prices, sales or personal data in durable knowledge. Only the test-specific knowledge subject "+subject+" may be written. Never invent facts.";
    phase="provision_first";
    const first=await create(0,rules+" Establish a useful, source-supported menu/ingredient/product relationship and identify missing evidence.");
    phase="mcp_preflight";
    const token=first.id+"."+createHmac("sha256",e.AICAFE_EMPLOYEE_GRANT_SECRET).update(first.id).digest("base64url");
    const mcp=new Client({name:"owner-authorized-live-acceptance",version:"1.0.0"});
    try {
      await mcp.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers:{Authorization:"Bearer "+token,"x-vercel-protection-bypass":e.VERCEL_AUTOMATION_BYPASS_SECRET}}}));
      const tools=await mcp.listTools(), toolNames=tools.tools.map(x=>x.name);
      requireTrue(["toast_operations","toast_read","cafe_knowledge","remember_cafe_knowledge","revise_cafe_knowledge","employee_profile"].every(n=>toolNames.includes(n)),"missing_live_tool");
      requireTrue(!toolNames.some(n=>/^toast_/.test(n)&&!["toast_operations","toast_read"].includes(n)),"unexpected_toast_effect_tool");
      const profile=await mcp.callTool({name:"employee_profile",arguments:{}});
      requireTrue(!profile.isError,"employee_profile_denied");
      const ops=await mcp.callTool({name:"toast_operations",arguments:{}});
      requireTrue(!ops.isError,"toast_discovery_denied");
      const data=JSON.parse(ops.content.find(x=>x.type==="text").text);
      requireTrue(data.locations?.length>0&&data.operations?.length>0,"no_verified_toast_location");
      emit("MCP",{verified:true,tools:toolNames,toastLocations:data.locations.length,readOnlyOperations:data.operations.length,noToastWriteTool:true});
    } finally {await mcp.close().catch(()=>{});}
    phase="first_live_turn";
    const calls=await start(first,rules+" Investigate a real café menu/product question that would be useful to a future operations employee. Establish at least one durable, source-backed relationship using real scoped provider identities and relevant professional knowledge. Record a concise verified lesson under the exact test subject "+subject+" using the existing shared café knowledge tool; distinguish unsupported recipe amounts and other unknowns. No fabricated source links or observations. Choose your own investigation.","acquire");
    requireTrue(calls.some(x=>x.name==="toast_read"&&x.status==="completed"&&!x.error&&x.sourceRead),"no_successful_live_toast_read");
    requireTrue(calls.some(x=>x.name==="remember_cafe_knowledge"&&x.status==="completed"&&!x.error),"no_live_knowledge_write");
    const rows=await read();
    requireTrue(Array.isArray(rows)&&rows.length===1&&rows[0].contributor_id===first.id&&rows[0].links?.length>0,"no_persisted_source_relationship");
    emit("PERSISTED",{count:rows.length,links:rows[0].links.length,conceptCount:rows[0].concept_ids.length,contributorPreserved:true});
    phase="remove_original";
    const removed=await workforce.changeState(owner,first.id,"removed");
    requireTrue(removed.state==="removed","original_removal_not_confirmed");
    requireTrue((await read()).some(x=>x.id===rows[0].id),"knowledge_lost_on_replacement");
    emit("REMOVED",{employeeId:first.id,knowledgeSurvived:true});
    phase="replacement";
    const second=await create(1,rules+" Independently review existing cafe knowledge and verify current authoritative evidence.");
    const next=await start(second,rules+" A previous acceptance employee left evidence under "+subject+". Independently retrieve and evaluate it. Use current authorized Toast read-only evidence to corroborate what can be corroborated and explain what is still unknown. Apply the relevant professional and experiential-learning guidance. Do not copy raw records or create additional knowledge, do not delegate. Choose your own investigation.","recall");
    requireTrue(next.some(x=>x.name==="cafe_knowledge"&&x.status==="completed"&&!x.error&&x.hasSubject),"replacement_did_not_recall_record");
    requireTrue(next.some(x=>x.name==="toast_read"&&x.status==="completed"&&!x.error&&x.sourceRead),"replacement_no_live_source_verification");
    requireTrue((await read()).some(x=>x.id===rows[0].id&&x.contributor_id===first.id),"replacement_attribution_changed");
    emit("PASS",{nativeLuna:true,realApplicationMCP:true,liveToastRead:true,knowledgePersisted:true,replacementRecalled:true,independentSourceRead:true,sourceAttributionPreserved:true,toastWriteTool:false});
  } catch(error) {
    primaryError=phase;
    emit("FAIL",{phase,name:error?.name,status:error?.status??null,code:typeof error?.code==="string"&&/^[A-Za-z0-9_.-]{1,100}$/.test(error.code)?error.code:null,reason:typeof error?.message==="string"&&/^[A-Za-z0-9_]+$/.test(error.message)?error.message:null});
  } finally {
    for(const id of touched) {
      try {
        const emp=await store.employee(owner,id);
        if(emp&&emp.state!=="removed") {
          const sid=sessions.get(id);
          if(sid) {
            const s=await api.sessions.retrieve(sid);
            if(["in_progress","requires_action"].includes(s.status)) await managed.cancel(sid);
          }
          const removed=await workforce.changeState(owner,id,"removed");
          requireTrue(removed.state==="removed","cleanup_employee_not_removed");
        }
        emit("CLEANUP_EMPLOYEE",{id,removed:true});
      } catch(error) {cleanupError=true;emit("CLEANUP_ERROR",{id,stage:"employee",status:error?.status??null,code:error?.code??null});}
    }
    if(owner) {
      try {
        let retired=0;
        await workforce.withOwnerRead(owner,async c=>{
          const records=await store.cafeKnowledge(owner.businessId,{},c);
          for(const row of records.filter(r=>touched.has(r.contributor_id))) {
            const result=await store.reviseCafeKnowledge(owner.businessId,{kind:"owner",id:owner.userId},row.id,row.revision,undefined,c);
            requireTrue(result?.retired,"cleanup_retirement_not_confirmed");retired++;
          }
        });
        emit("CLEANUP_KNOWLEDGE",{retired,testOnly:true});
      }catch(error){cleanupError=true;emit("CLEANUP_ERROR",{stage:"knowledge",status:error?.status??null,code:error?.code??null});}
    }
    await store.close();
  }
  expect(primaryError,"native connected acceptance failed").toBeUndefined();
  expect(cleanupError,"test resources need reconciliation").toBeUndefined();
},420000);
