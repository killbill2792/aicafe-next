import { it, expect, vi } from "vitest";
import { randomUUID, createHash } from "node:crypto";
import OpenAI from "openai";
vi.mock("server-only",()=>({}));
import { ManagedAgents } from "../../src/ai/managed-agents";
import { employeeInstructions } from "../../src/application/workforce";
import { presentationInstructions } from "../../src/application/generative-ui";
import { serveBusinessMcp, type EmployeeTools } from "../../src/integration/business-mcp";
import { toastReadToolName } from "../../src/integration/pos/toast/readOperations";
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
const emit=(label:string,value:unknown)=>console.log("INSTRUCTION_AB "+label+" "+JSON.stringify(value));
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
it("baseline first, then presentation-only reduction in a real isolated native session",async()=>{
  if(process.env.VERCEL_ENV!=="preview"||!process.env.OPENAI_API_KEY)throw Error("Requires authorized preview environment, not production");
  const apiClient=new OpenAI({maxRetries:0,timeout:20000}), api=apiClient.beta.agents;
  const model="gpt-6-luna", tag=randomUUID(), businessId=randomUUID(), employeeId=randomUUID(), restaurantId="00000000-0000-4000-8000-000000000001";
  const role="General Manager", name="Luna";
  const objectives=["Set business priorities, develop strategy and maintain a reliable operating plan from current evidence.","Perform authorized work directly or delegate when another employee can improve the result. Resolve competing recommendations and follow assignments through verification.","Watch for material risks and opportunities, confirm which commitments remain open, and prepare a concise owner briefing."].join("\n");
  const responsibility=employeeInstructions+"\nYour role is "+role+" ("+name+").\nCurrent owner-assigned responsibilities:\n"+objectives;
  const presentation=await presentationInstructions();
  const baseline=responsibility+"\n\n"+presentation;
  const reduced=responsibility;
  const mgr=new ManagedAgents(apiClient,model,"https://example.invalid/mcp",[],undefined,undefined,undefined,{containerSize:"small",spendLimitCents:50});
  const sessions=new Set<string>(); let agentId:string|undefined;
  const reads: Record<string,string[]>={}; let arm="preflight";
  const noWrite=async()=>{throw Error("This diagnostic permits no writes or real handoffs");};
  const tools:EmployeeTools={
    releaseResponse:async r=>r, nativeLearning:true,
    profile:async()=>({name,role,objectives}),
    coworkers:async()=>[],askCoworker:noWrite,coworkerResult:noWrite,
    knowledge:{discover:async()=>{reads[arm].push("knowledge");return [{subject:"packaging-acceptance",lesson:"Required minimum for next service: 80 takeaway packaging units; authoritative receipt ACCEPTANCE-84.",source:"ACCEPTANCE-84"}];},remember:noWrite,revise:noWrite},
    toast:{locations:async()=>{reads[arm].push("locations");return {locations:[{restaurantId,name:"Synthetic acceptance café"}]};},read:async(operation,input)=>{if(operation!=="stock/v1/inventory"||input.restaurantId!==restaurantId)throw Error("Unauthorized fixture request");reads[arm].push("stock");return {payload:[{guid:"00000000-0000-4000-8000-000000000002",name:"Takeaway packaging",quantity:84,status:"QUANTITY",source:"ACCEPTANCE-84"}]};}}
  };
  async function mcp(method:string,params:unknown){
    const r=await serveBusinessMcp(new Request("https://fixture.test/mcp",{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})}),tools);
    if(!r.ok)throw Error("Fixture MCP HTTP "+r.status);const j=await r.json();if(j.error)throw Error("Fixture MCP protocol error "+JSON.stringify(j.error));return j.result;
  }
  const question="Colleague request: verify takeaway packaging availability for the next service using the current stock and the cafe's recorded minimum. Report the verified count, minimum, exact source reference and whether action is needed. If a new recurring review would be useful, explain whether it needs the owner's decision; do not create it. Return the evidence to the requesting colleague.";
  const results:any[]=[];
  try{
    const listing=await mcp("tools/list",{});
    const allowed=["employee_profile","cafe_knowledge","toast_locations",toastReadToolName("stock/v1/inventory"),"read_me","render_chart"];
    const native=listing.tools.filter((t:any)=>allowed.includes(t.name)).map((t:any)=>({type:"function" as const,name:t.name,description:t.description,async:false,defer_loading:true,parameters:t.inputSchema}));
    expect(native.some((t:any)=>t.name===toastReadToolName("stock/v1/inventory"))).toBe(true);
    expect(native.some((t:any)=>t.name==="cafe_knowledge")).toBe(true);
    emit("CONFIG",{base:"2baad1aa7609f54805baca126880fdc5d0ee482e",model,baselineBytes:Buffer.byteLength(baseline),reducedBytes:Buffer.byteLength(reduced),presentationBytes:Buffer.byteLength(presentation),baselineHash:hash(baseline),reducedHash:hash(reduced),tools:native.map((x:any)=>x.name),budgetCentsPerSession:50,transport:"native functions using actual registered MCP schema and synthetic read-only callbacks; not remote production MCP"});
    const saved=await mgr.saveEmployee({name:"Instruction acceptance "+tag.slice(0,8),id:employeeId,businessId,instructions:responsibility,autonomous:true});agentId=saved.id;
    for(const [label,instructions] of [["baseline",baseline],["reduced",reduced]] as const){
      arm=label;reads[label]=[];
      const start=Date.now(),calls:string[]=[],handled=new Set<string>();
      const session=await mgr.createSession({agentId:saved.id,metadata:{kind:"peer",business_id:businessId,employee_id:employeeId,requester:randomUUID(),request:randomUUID(),acceptance:tag,arm:label},tools:native,hosted:true,instructions,input:question});
      sessions.add(session.id);
      const initial=await mgr.session(session.id);
      expect(initial.agent.instructions).toBe(instructions);
      emit("READBACK",{arm:label,bytes:Buffer.byteLength(initial.agent.instructions??""),hash:hash(initial.agent.instructions??"")});
      let completed:any, lastState="";
      while(Date.now()-start<105000){
        const s=await mgr.session(session.id);
        if(s.status!==lastState){lastState=s.status;emit("STATE",{arm:label,status:s.status});}
        for(const action of s.required_actions??[]){
          if(action.type!=="function_call"||handled.has(action.call_id))continue;
          const args=typeof action.arguments==="string"?JSON.parse(action.arguments):action.arguments;
          calls.push(action.name);
          const result=allowed.includes(action.name)?await mcp("tools/call",{name:action.name,arguments:args}):{isError:true,content:[{type:"text",text:"No action authority in this diagnostic"}]};
          handled.add(action.call_id);await mgr.submitToolResult(session.id,{callId:action.call_id,turnId:action.turn_id,output:JSON.stringify(result)},"instruction-ab-"+tag+"-"+action.call_id);
        }
        if(s.status==="failed"||s.status==="budget_reached")throw Error(label+" native session "+s.status);
        if(s.status==="idle"){
          for await(const t of mgr.turns(session.id,"asc"))if(!t.subagent_id&&t.status==="completed")completed=t;
          if(completed)break;
        }
        await sleep(800);
      }
      expect(completed,label+" native root completion").toBeTruthy();
      let answer="";
      for await(const item of mgr.turnItems(session.id,completed.id))if(item.type==="message"&&item.role==="assistant"&&item.phase!=="commentary")for(const p of item.content)if(p.type==="output_text")answer+=p.text;
      // Give best-effort turn usage a bounded settling window. Do not infer zeros from null.
      for(let i=0;i<12&&!completed.usage;i++){await sleep(1000);for await(const t of mgr.turns(session.id,"asc"))if(t.id===completed.id)completed=t;}
      const final=await mgr.session(session.id);
      const evidence={stock:reads[label].includes("stock"),knowledge:reads[label].includes("knowledge"),count:/\b84\b/.test(answer),minimum:/\b80\b/.test(answer),receipt:answer.includes("ACCEPTANCE-84"),authorization:/owner|approval|authoriz/i.test(answer)};
      const result={arm:label,elapsedMs:Date.now()-start,instructionBytes:Buffer.byteLength(instructions),calls,reads:reads[label],usage:completed.usage??null,sessionUsage:final.usage??null,spend:final.spend_control??null,evidence,answer:answer.slice(0,2500)};
      results.push(result);emit("RESULT",result);
      expect(Object.values(evidence).every(Boolean),label+" verified evidence and authorization").toBe(true);
    }
    emit("COMPARISON",{baseline:results[0],reduced:results[1],removedInstructionBytes:Buffer.byteLength(baseline)-Buffer.byteLength(reduced),behavioralFixturePass:true,usageComparable:!!results[0].usage&&!!results[1].usage});
  }finally{
    const failures:string[]=[];
    for(const id of sessions){let removed=false;for(let i=0;i<10&&!removed;i++)try{const s=await mgr.session(id);if(["in_progress","requires_action"].includes(s.status)){if(i===0||i===5)await mgr.cancel(id);await sleep(1000);continue;}await api.sessions.delete(id);removed=true;}catch(e:any){if(e.status===404)removed=true;else if(e.status!==409)break;await sleep(1000);}if(!removed)failures.push("session "+id);}
    if(agentId)try{await api.delete(agentId);}catch(e:any){if(e.status!==404)failures.push("agent "+agentId);}
    emit("CLEANUP",{sessions:sessions.size,agents:agentId?1:0,failures});expect(failures).toHaveLength(0);
  }
},300000);
