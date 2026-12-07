import {it,expect} from "vitest";
import {createHash,randomUUID} from "node:crypto";
import OpenAI from "openai";
import {ManagedAgents,nativeWorkforceSkillTemplateId} from "../../src/ai/managed-agents";
import {Workforce} from "../../src/application/workforce";
import {configurePairedMemory,peerNames} from "./paired-memory-config.mjs";

// Recorded SDK transport and in-memory authority fixture; no live database,
// production credential, inference, or assertion about agent behavior.
for(const arm of ["default","custom"])it("configures root, peer, and nested peer before dispatch — "+arm,async()=>{
  const businessId=randomUUID(),userId=randomUUID(),owner={businessId,userId};
  const employees=Array.from({length:3},(_,i)=>({id:randomUUID(),business_id:businessId,authorized_by:userId,state:"active",agent_id:"fixture-agent-"+i,authorization_version:"fixture-version",name:"Employee "+i,role:"Role "+i,objectives:"Own assigned work.",autonomous:false}));
  const grants=new Map(employees.map(e=>[e.id,createHash("sha256").update(e.id+".fixture").digest("hex")]));
  const receipts=new Map(),sessions=new Map(),requests=[],events=[];
  const key=r=>JSON.stringify([r.businessId,r.kind,r.requesterId,r.id]);
  const mcp={type:"mcp",server_label:"aicafe",transport:{type:"http",server_url:"https://fixture.test/mcp"}};
  const client=new OpenAI({apiKey:"fixture",baseURL:"https://fixture.test/v1",maxRetries:0,fetch:async (url,init)=>{
    const path=new URL(String(url)).pathname,method=init?.method??"GET";
    if(method==="GET"&&path.startsWith("/v1/agents/fixture-agent-"))return Response.json({id:path.split("/").at(-1),model:"gpt-6-luna",tools:[mcp]});
    if(method==="POST"&&path==="/v1/agents/sessions"){
      const body=JSON.parse(String(init.body));requests.push(body);const id="fixture-session-"+requests.length;
      const session={id,status:"idle",metadata:body.metadata,agent:{...body.agent,id:body.agent_id,tools:body.agent.tools.filter(x=>x.type!=="tool_search")}};
      sessions.set(id,session);return Response.json(session);
    }
    if(method==="GET"&&path.startsWith("/v1/agents/sessions/"))return Response.json(sessions.get(path.split("/").at(-1)));
    throw Error("unexpected fixture request "+method+" "+path);
  }});
  const fn=[...peerNames].map(name=>({type:"function",name,description:"Recorded transport fixture",parameters:{type:"object",properties:{}},async:false,defer_loading:true}));
  const managed=new ManagedAgents(client,"gpt-6-luna","https://fixture.test/mcp",fn,undefined,nativeWorkforceSkillTemplateId);
  configurePairedMemory(managed,arm,()=>["cafe_knowledge","toast_read"],(k,v)=>events.push({k,...v}));
  const connection={};const store={
    withConnection:async f=>f(connection),transaction:async(c,f)=>f(),ownerAuthorized:async(c,o)=>o.businessId===businessId&&o.userId===userId,
    employee:async(o,id)=>o.businessId===businessId&&o.userId===userId?employees.find(e=>e.id===id):undefined,
    grant:async(id,digest)=>grants.get(id)===digest?employees.find(e=>e.id===id):undefined,
    workRequest:async(c,r)=>receipts.get(key(r)),
    reserveRequest:async(c,r,id,digest)=>{receipts.set(key(r),{recipient_id:id,input_digest:digest,dispatched:false});return true},
    dispatchRequest:async(c,r)=>{receipts.get(key(r)).dispatched=true;return true},
    recordRequest:async(c,r,id)=>{receipts.get(key(r)).native_id=id;return true},
  };
  const workforce=new Workforce(managed,store,"fixture",undefined,true);
  // Keep real requestedSession, grant admission, peer dispatch, native tool
  // config, and SDK payload. Stub only previously tested native resource receipts.
  workforce.learningResources=async e=>({memory:"fixture-shared",history:"fixture-history-"+e.id,scope:"cafe"});
  workforce.businessVault=async e=>({vaultId:"fixture-vault-"+e.id,credentialId:"fixture-credential-"+e.id});
  await workforce.createConversation(owner,employees[0].id,undefined,"Parent",true,randomUUID());
  const rootTools=await workforce.tools(employees[0].id+".fixture");
  const requestId=randomUUID();
  const peer=await rootTools.askCoworker(employees[1].id,requestId,"Review the supplier evidence");
  const nested=await (await workforce.tools(employees[1].id+".fixture")).askCoworker(employees[2].id,randomUUID(),"Review the receiving evidence");
  expect(peer.sessionId).toBe("fixture-session-2");expect(nested.sessionId).toBe("fixture-session-3");
  expect(await rootTools.askCoworker(employees[1].id,requestId,"Review the supplier evidence")).toMatchObject({sessionId:peer.sessionId});
  expect(requests).toHaveLength(3);
  expect(events.map(x=>[x.kind,x.guidance,x.nativeToolSearch])).toEqual([["conversation",arm,true],["peer",arm,true],["peer",arm,true]]);
  for(let i=0;i<3;i++){
    const b=requests[i];expect(b.metadata.employee_id).toBe(employees[i].id);
    expect(b.environment.environment_template_id).toBe(nativeWorkforceSkillTemplateId);
    expect(b.agent.model).toBe("gpt-6-luna");
    expect(b.agent.multi_agent.enabled).toBe(true);
    expect(b.agent.tools.filter(x=>x.type==="memory")).toHaveLength(1);
    const memory=b.agent.tools.find(x=>x.type==="memory");expect(memory.store_id).toBe("fixture-shared");expect(Boolean(memory.instructions)).toBe(arm==="custom");
    expect(b.agent.tools.find(x=>x.type==="history").store_id).toBe("fixture-history-"+employees[i].id);
    expect(b.agent.tools.find(x=>x.type==="mcp")).toMatchObject({allowed_tools:["cafe_knowledge","toast_read"],credential_id:"fixture-credential-"+employees[i].id});
    expect(b.agent.tools.some(x=>x.type==="tool_search")).toBe(true);
    if(i>0){expect(b.metadata.kind).toBe("peer");expect(b.metadata.requester).toBe(employees[i-1].id);expect(b.input).toContain("Colleague request")}
  }
  expect(await workforce.tools(employees[0].id+".wrong")).toBeNull();
  // Mutation control: a conflicting variant must be rejected before any SDK create.
  const valid=requests[0].agent.tools.filter(t=>t.type!=="computer_use").map(t=>t.type==="memory"?{...t,instructions:arm==="default"?"wrong variant":undefined}:t);
  await expect(managed.createSession({agentId:employees[0].agent_id,tools:valid,metadata:{kind:"conversation"}})).rejects.toThrow("pre_create_arm_mismatch");
  expect(requests).toHaveLength(3);
});
