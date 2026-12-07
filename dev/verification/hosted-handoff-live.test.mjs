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
 let rejectedBody, preparedBody;const client=new OpenAI({maxRetries:0,timeout:30000,fetch:async(input,init)=>{const pathname=new URL(String(input)).pathname;if(pathname.endsWith("/agents/environments")&&init?.method==="POST")preparedBody=JSON.parse(init.body);const response=await fetch(input,init);if(!response.ok&&new URL(String(input)).pathname.endsWith("/agents/sessions")&&init?.method==="POST"){rejectedBody=JSON.parse(init.body);const parsed=await response.clone().json().catch(()=>null);const message=String(parsed?.error?.message??"").replace(/(?:sess|env|agt|cred|vault|mem|hist|req)_[A-Za-z0-9_-]+/g,"[native id]").replace(/sk-[A-Za-z0-9_-]+/g,"[redacted]").replace(/[A-Za-z0-9_-]{40,}/g,"[redacted]").slice(0,400);log("native_session_rejection",{status:response.status,message});}return response;}}),api=client.beta.agents;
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
  phase="hosted_config";
  try{const probe=await workforce.createConversation(owner,employeeId,undefined,"Synthetic native hosted config",true,randomUUID());sessions.add(probe.id);log("configuration",{environment:probe.environment.type,capabilities:await managed.hasCurrentHostedCapabilities(probe)});}
  catch(error){if(!rejectedBody||!preparedBody)throw error;
    const original=structuredClone(rejectedBody),standalone=structuredClone(preparedBody.environment);
    log("attachment_shape",{agent_id:!!original.agent_id,vault_count:original.vault_ids?.length??0,environment_type:original.environment.type,tool_types:original.agent.tools.map(t=>t.type),template:!!standalone.environment_template_id});
    // Try the provider's documented inline native environment, without changing credentials or tools.
    try{const probe=await api.sessions.create({...original,environment:standalone},{maxRetries:0});sessions.add(probe.id);log("inline_native",{accepted:true,environment:probe.environment.type,capabilities:await managed.hasCurrentHostedCapabilities(probe)});}
    catch(e){log("inline_native",{accepted:false,...safe(e)});}
    // Recreate the standalone environment under the same API identity, then attach unchanged session config.
    // No input is provided to either control.
    try{const env=await api.environments.create({environment:standalone,"Idempotency-Key":"diagnostic-"+randomUUID()},{maxRetries:0});log("fresh_environment",{status:env.status});
      const probe=await api.sessions.create({...original,environment:{type:"openai_hosted",environment_id:env.id}},{maxRetries:0});sessions.add(probe.id);log("fresh_attachment",{accepted:true,capabilities:await managed.hasCurrentHostedCapabilities(probe)});}
    catch(e){log("fresh_attachment",{accepted:false,...safe(e)});}
  }
  log("DIAGNOSTIC_COMPLETE",{inference:false});
 }catch(e){failure=e;log("ERROR",{phase,...safe(e),...(phase==="db"?{diagnostic:String(e.stderr??e.message).slice(0,350)}:{})});}
 finally{
  vi.restoreAllMocks();
  if(pg){
   try{await pg.db.query("update public.memberships set can_see_profit=true where business_id=$1 and user_id=$2",[owner.businessId,owner.userId]);}catch{}
   const rs=await receipts().catch(()=>[]);
   for(const r of rs){if(r.kind==="conversation"&&r.native_id)sessions.add(r.native_id);}
   for(const id of sessions){try{const s=await native(id);if(["in_progress","requires_action"].includes(s.status)){await api.sessions.events.create(id,{events:[{type:"agent.session.input.cancel"}]});await sleep(1000);}log("cleanup_session",{deleted:(await api.sessions.delete(id)).deleted});}catch(e){log("cleanup_error",{kind:"session",...safe(e)});failure??=e;}}
   for(const r of rs){try{if(r.kind==="vault")await api.vaults.delete(r.native_id);if(r.kind==="history")await api.historyStores.delete(r.native_id);if(r.kind==="memory"){for await(const note of api.memoryStores.notes.list(r.native_id)){const n=await api.memoryStores.notes.retrieve(note.id,{store_id:r.native_id});await api.memoryStores.notes.delete(note.id,{store_id:r.native_id,expected_revision:n.revision});}log("cleanup_memory",{remaining:(await api.memoryStores.notes.list(r.native_id)).data.length});}}catch(e){log("cleanup_error",{kind:r.kind,...safe(e)});failure??=e;}}
   if(agentId){try{await api.delete(agentId);log("cleanup_agent",{deleted:true});}catch(e){log("cleanup_error",{kind:"agent",...safe(e)});failure??=e;}}
   await store?.close();await pg.stop();
  }
  if(savedWebhookSecret===undefined)delete process.env.OPENAI_WEBHOOK_SECRET;else process.env.OPENAI_WEBHOOK_SECRET=savedWebhookSecret;
 }
 rmSync(pgBinRoot,{recursive:true,force:true});
 if(failure)throw Error("live_acceptance_"+phase);
},300000);
