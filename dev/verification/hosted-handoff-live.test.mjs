import {it,expect,vi} from "vitest";
import {randomUUID,randomBytes,createHmac} from "node:crypto";
import {setTimeout as sleep} from "node:timers/promises";
import {chmodSync,existsSync,cpSync,mkdtempSync,rmSync} from "node:fs";
import {dirname,join} from "node:path";
import {execFileSync} from "node:child_process";
import OpenAI from "openai";
import {ManagedAgents,nativeWorkforceSkillTemplateId} from "../../src/ai/managed-agents";
import {WorkforceStore} from "../../src/business/workforce-store";
import {Workforce,employeeInstructions} from "../../src/application/workforce";
import * as workforceRuntime from "../../src/application/workforce";
import {managedLifecycleRequest} from "../../src/application/managed-lifecycle";
import {promptUserTool} from "../../src/application/generative-ui";
import fixture from "./app-fixture.cjs";
const log=(name,value={})=>console.log("PR45_REAL "+JSON.stringify({name,...value}));
const safe=e=>({name:e?.name,status:e?.status??null,code:e?.code??null,tag:/^[a-zA-Z0-9_ -]{1,100}$/.test(e?.message??"")?e.message:null});
it("real provider through the actual staged application connector with disposable postgres",async()=>{
 if(process.env.VERCEL_ENV!=="preview"||!process.env.OPENAI_API_KEY||process.env.VERCEL_GIT_COMMIT_REF!=="acceptance/pr45-native-handoff-dec7")throw Error("wrong_preview");
 const binary=await import("@embedded-postgres/linux-x64");
 execFileSync(process.execPath,[join(dirname(dirname(dirname(binary.initdb))),"scripts","hydrate-symlinks.js")],{stdio:"pipe"});
 const pgBinRoot=mkdtempSync("/tmp/pr45-pg-binaries-");chmodSync(pgBinRoot,0o755);
 cpSync(dirname(dirname(binary.initdb)),join(pgBinRoot,"native"),{recursive:true,verbatimSymlinks:true});
 process.env.LD_LIBRARY_PATH=join(pgBinRoot,"native","lib")+(process.env.LD_LIBRARY_PATH?":"+process.env.LD_LIBRARY_PATH:"");
 process.env.PR45_TEST_PG_BIN=join(pgBinRoot,"native","bin");
 process.env.LC_ALL="C";process.env.LANG="C";
 for(const name of ["initdb","pg_ctl","postgres"])chmodSync(join(process.env.PR45_TEST_PG_BIN,name),0o755);
 log("preflight",{binary:existsSync(binary.initdb),uid:process.getuid(),preview:true});
 let pg,store,employee,agentId;
 const employeeId=randomUUID(),owner={businessId:fixture.businessId,userId:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"};
 const client=new OpenAI({maxRetries:0,timeout:30000,fetch:async(input,init)=>{const response=await fetch(input,init);if(!response.ok){const parsed=await response.clone().json().catch(()=>null);const message=String(parsed?.error?.message??"").replace(/(?:sess|env|agt|cred|vault|mem|hist|req)_[A-Za-z0-9_-]+/g,"[native id]").replace(/sk-[A-Za-z0-9_-]+/g,"[redacted]").replace(/[A-Za-z0-9_-]{40,}/g,"[redacted]").slice(0,300);log("native_rejection",{status:response.status,message});}return response;}}),api=client.beta.agents;
 const secret=randomBytes(32),grant=randomBytes(32).toString("hex");
 const savedWebhookSecret=process.env.OPENAI_WEBHOOK_SECRET;
 process.env.OPENAI_WEBHOOK_SECRET="whsec_"+secret.toString("base64");
 const sessions=new Set();let phase="db",failure;
 const receipts=async()=> (await pg.db.query("select kind,native_id from aicafe_workforce.work_requests where business_id=$1 and recipient_id=$2 and native_id is not null",[owner.businessId,employeeId])).rows;
 const verifyScope=s=>{expect(s.metadata.business_id).toBe(owner.businessId);expect(s.metadata.employee_id).toBe(employeeId);expect(s.agent.id).toBe(agentId);return s};
 async function native(id){return verifyScope(await api.sessions.retrieve(id));}
 function makeWebhook(id,type){
  const eventId="evt_"+randomUUID(),timestamp=String(Math.floor(Date.now()/1000));
  const body=JSON.stringify({id:eventId,object:"event",type,created_at:Number(timestamp),data:{id}});
  const signature=createHmac("sha256",secret).update(eventId+"."+timestamp+"."+body).digest("base64");
  return ()=>managedLifecycleRequest(new Request("https://fixture.example.test/api/managed-lifecycle/openai",{method:"POST",headers:{"content-type":"application/json","webhook-id":eventId,"webhook-timestamp":timestamp,"webhook-signature":"v1,"+signature},body}),"openai");
 }
 try{
  pg=await fixture.startPostgres();store=new WorkforceStore(pg.app);
  log("database",{loopback:new URL(pg.app).hostname==="127.0.0.1",fixture:true});
  // Only a public documentation MCP receives the synthetic fixture grant.
  // No production DB, real café data or production MCP endpoint is used.
  const managed=new ManagedAgents(client,"gpt-6-luna","https://developers.openai.com/mcp",[{type:"function",async:false,defer_loading:true,...promptUserTool}],undefined,nativeWorkforceSkillTemplateId,employeeInstructions,{spendLimitCents:30});
  const workforce=new Workforce(managed,store,grant,undefined,true,true);
  vi.spyOn(workforceRuntime,"configuredWorkforce").mockReturnValue({workforce,membership:null});
  phase="provision";
  employee=await workforce.provision(owner,employeeId,{name:"Synthetic acceptance "+employeeId.slice(0,8),role:"Public website acceptance assistant",objectives:"Only synthetic read-only tasks. Answer simple arithmetic directly. Use authorized browser for interactive public example.com inspection. Never sign into real accounts, submit forms or use real business data.",autonomous:false});
  agentId=employee.agent_id;expect(agentId).toBeTruthy();log("provision",{nativeAgent:true});
  phase="ordinary";
  const root=await workforce.createConversation(owner,employeeId,"What is 3 plus 4? Answer briefly.","Synthetic native handoff",false,randomUUID());
  sessions.add(root.id);expect(root.environment.type).toBe("none");expect(root.agent.tools.some(t=>t.type==="computer_use")).toBe(false);
  async function items(id){return (await api.sessions.items.list(id,{order:"asc",limit:100})).data;}
  const wait=async(fn,ms=75000)=>{const end=Date.now()+ms;while(Date.now()<end){const result=await fn();if(result)return result;await sleep(1800);}throw Error("deadline_"+phase)};
  const rootIdle=async(expected=1)=>wait(async()=>{const s=await native(root.id);if(s.status==="failed"||s.status==="budget_reached")throw Error("root_"+s.status);if(s.status!=="idle")return;const ts=(await api.sessions.turns.list(root.id,{limit:100})).data.filter(t=>!t.subagent_id);if(ts.length<expected||ts.filter(t=>t.status==="completed").length<expected)return;const rows=await items(root.id);return rows.some(x=>x.type==="message"&&x.role==="assistant"&&x.phase==="final_answer")?rows:undefined;});
  const ordinary=await rootIdle();expect(ordinary.some(x=>x.type==="function_call"&&x.name==="run_hosted_task")).toBe(false);
  expect((await receipts()).filter(r=>r.kind==="conversation")).toHaveLength(1);
  log("ordinary",{rootEnvironment:"none",hostedChildren:0,final:ordinary.filter(x=>x.type==="message"&&x.role==="assistant"&&x.phase==="final_answer").at(-1)?.content?.some(p=>p.text?.includes("7"))});
  const marker="aicafe-real-"+employeeId.slice(0,8);let childId,environmentId,originApprovals=0,computerCount=0;
  const childReceipts=async()=> (await receipts()).filter(r=>r.kind==="conversation"&&r.native_id!==root.id);
  async function browserTurn(prompt,label){
    phase=label;
    const before=(await items(root.id)).filter(x=>x.type==="function_call_output").length;
    await workforce.submitConversation(owner,employeeId,root.id,[{type:"input_text",text:prompt}],randomUUID());
    const action=await wait(async()=>{const s=await native(root.id);if(s.status==="failed"||s.status==="budget_reached")throw Error("root_"+s.status);return s.required_actions?.find(a=>a.type==="function_call"&&a.name==="run_hosted_task")});
    const dispatch=makeWebhook(root.id,"agent.session.action_required");
    const first=await dispatch();log("dispatch",{label,http:first.status});expect(first.status).toBe(204);
    const child=(await wait(async()=>{const rows=await childReceipts();return rows.length===1?rows[0].native_id:undefined;}));
    sessions.add(child);const cs=await native(child);
    expect(cs.environment.type).toBe("openai_hosted");expect(cs.metadata.aicafe_hosted_parent).toBe(root.id);
    if(childId){expect(child).toBe(childId);expect(cs.environment.id).toBe(environmentId);}else{childId=child;environmentId=cs.environment.id;expect(await managed.hasCurrentHostedCapabilities(cs)).toBe(true);}
    expect((await dispatch()).status).toBe(204); // same signed delivery, real native idempotency
    await wait(async()=>{
      const s=await native(child);if(s.status==="failed"||s.status==="budget_reached")throw Error("child_"+s.status);
      for(const a of s.required_actions??[]){
        if(a.type!=="computer_use_approval_request")throw Error("unexpected_child_action");
        if(a.request.type!=="browser_origin_access"||a.request.origin!=="https://example.com")throw Error("unexpected_origin");
        await expect(workforce.answerComputerApproval({...owner,userId:randomUUID()},employeeId,child,a.request_id,{type:"browser_origin_access",decision:"approve"})).rejects.toBeTruthy();
        await workforce.answerComputerApproval(owner,employeeId,child,a.request_id,{type:"browser_origin_access",decision:"approve"});
        originApprovals++;log("native_origin",{label,authorized:true});
      }
      if(s.status!=="idle")return;
      const rr=await makeWebhook(child,"agent.session.idle")();
      if(rr.status!==204&&rr.status!==503)throw Error("unexpected_webhook_"+rr.status);
      const rootState=await native(root.id);return !rootState.required_actions?.some(x=>x.type==="function_call"&&x.call_id===action.call_id);
    });
    const rows=await rootIdle(label==="first"?2:3),outputs=rows.filter(x=>x.type==="function_call_output"&&x.call_id===action.call_id);
    expect(outputs).toHaveLength(1);const raw=outputs[0].output;const serialized=typeof raw==="string"?raw:Array.isArray(raw)?raw.filter(p=>p.type==="input_text"||p.type==="output_text").map(p=>p.text).join(""):null;log("native_result_shape",{type:Array.isArray(raw)?"array":typeof raw,parts:Array.isArray(raw)?raw.map(p=>p.type):undefined});expect(typeof serialized).toBe("string");const result=JSON.parse(serialized);expect(result.status).toBe("completed");
    const childItems=await items(childId),calls=childItems.filter(x=>x.type==="computer_use_call"&&x.status==="completed");
    expect(calls.length).toBeGreaterThan(computerCount);computerCount=calls.length;
    expect(result.answer).toContain(marker);
    expect((await makeWebhook(childId,"agent.session.idle")()).status).toBe(204);
    expect((await items(root.id)).filter(x=>x.type==="function_call_output").length).toBe(before+1);
    log("browser_turn",{label,sameSession:child===childId,sameEnvironment:cs.environment.id===environmentId,computerCalls:calls.length,rootResultCount:outputs.length,rootEnv:(await native(root.id)).environment.type});
  }
  await browserTurn("Open https://example.com/?probe="+marker+" in the hosted interactive browser. Inspect the title and exact current URL, leave the tab open. Report both.","first");
  await browserTurn("Inspect the tab currently open in the hosted browser, without navigating or opening a new tab. Report its title and exact URL using the browser observation.","reuse");
  expect(await childReceipts()).toHaveLength(1);
  phase="ordinary_again";await workforce.submitConversation(owner,employeeId,root.id,[{type:"input_text",text:"What is 8 plus 1? Answer briefly."}],randomUUID());
  const finalRows=await rootIdle(4);expect(finalRows.filter(x=>x.type==="function_call"&&x.name==="run_hosted_task")).toHaveLength(2);expect(await childReceipts()).toHaveLength(1);
  phase="revoke";
  await pg.db.query("update public.memberships set can_see_profit=false where business_id=$1 and user_id=$2",[owner.businessId,owner.userId]);
  let stopped=false;for(let i=0;i<4;i++){const r=await makeWebhook(childId,"agent.session.action_required")();if(r.status===204){stopped=true;break;}expect(r.status).toBe(503);await sleep(1500);}
  expect(stopped).toBe(true);
  for(const id of sessions){const s=await native(id);expect(s.status).toBe("idle");expect(s.agent.tools.some(t=>t.type==="memory"||t.type==="history")).toBe(false);}
  log("revocation",{stopped,learningDetached:true});log("PASS",{rootTurns:4,hostedChildren:1,originApprovals,computerCalls:computerCount});
 }catch(e){failure=e;log("ERROR",{phase,...safe(e),...(phase==="db"?{diagnostic:String(e.stderr??e.message).slice(0,350)}:{})});}
 finally{
  vi.restoreAllMocks();
  if(pg){
   try{await pg.db.query("update public.memberships set can_see_profit=true where business_id=$1 and user_id=$2",[owner.businessId,owner.userId]);}catch{}
   const rs=await receipts().catch(()=>[]);
   for(const r of rs){if(r.kind==="conversation"&&r.native_id)sessions.add(r.native_id);}
   for(const id of sessions){try{const s=await native(id);if(["in_progress","requires_action"].includes(s.status)){await api.sessions.events.create(id,{events:[{type:"agent.session.input.cancel"}]});await sleep(1000);}for(let attempt=0;attempt<10;attempt++){try{log("cleanup_session",{deleted:(await api.sessions.delete(id)).deleted});break;}catch(error){if(error.status!==409||attempt===9)throw error;await sleep(2000);}}}catch(e){log("cleanup_error",{kind:"session",...safe(e)});failure??=e;}}
   for(const r of rs){try{if(r.kind==="vault")await api.vaults.delete(r.native_id);if(r.kind==="history")await api.historyStores.delete(r.native_id);if(r.kind==="memory"){for await(const note of api.memoryStores.notes.list(r.native_id)){const n=await api.memoryStores.notes.retrieve(note.id,{store_id:r.native_id});await api.memoryStores.notes.delete(note.id,{store_id:r.native_id,expected_revision:n.revision});}log("cleanup_memory",{remaining:(await api.memoryStores.notes.list(r.native_id)).data.length});}}catch(e){log("cleanup_error",{kind:r.kind,...safe(e)});failure??=e;}}
   if(agentId){try{await api.delete(agentId);log("cleanup_agent",{deleted:true});}catch(e){log("cleanup_error",{kind:"agent",...safe(e)});failure??=e;}}
   await store?.close();await pg.stop();
  }
  if(savedWebhookSecret===undefined)delete process.env.OPENAI_WEBHOOK_SECRET;else process.env.OPENAI_WEBHOOK_SECRET=savedWebhookSecret;
 }
 rmSync(pgBinRoot,{recursive:true,force:true});
 if(failure)throw Error("live_acceptance_"+phase);
},300000);
