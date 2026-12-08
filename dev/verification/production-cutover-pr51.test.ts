import {it,vi,expect} from "vitest";
vi.mock("server-only",()=>({}));
import {configuredWorkforce} from "../../src/application/workforce";
import OpenAI from "openai";
const business="0200c26e-b971-4236-ac6b-56dd191ec59b",luna="de79f725-eb4a-57a5-af65-ed82931c6796",agent="agent_6b0df6e363588191b52c01e3f2fef103";
const emit=(k:string,v:unknown)=>console.log("CUTOVER51 "+k+" "+JSON.stringify(v));
it("owner-authorized production cutover: positively pause old native execution, preserve data",async()=>{
 if(process.env.VERCEL_ENV!=="production"||process.env.CAFE_BUSINESS_ID!==business)throw Error("Incorrect production workspace");
 // Bind the actual canonical production service, not the not-yet-deployed test branch alias.
 process.env.VERCEL_GIT_COMMIT_REF="main";
 const {workforce:w}=configuredWorkforce(); const native=new OpenAI({maxRetries:0,timeout:20000}).beta.agents;
 try{
  const owner=await w.store.ownerOfNativeEmployee(agent,business,luna);expect(owner?.businessId).toBe(business);
  expect(await w.store.withConnection(c=>w.store.ownerAuthorized(c,owner!))).toBe(true);
  const employees=await w.store.employees(owner!);expect(employees.some(e=>e.id===luna&&e.agent_id===agent)).toBe(true);
  emit("PREFLIGHT",{source:"57a4af52",environment:"production",membershipVerified:true,employees:employees.map(e=>({name:e.name,state:e.state})),webhookConfigured:!!process.env.OPENAI_WEBHOOK_SECRET,budgetConfigured:!!process.env.AICAFE_NATIVE_SESSION_SPEND_LIMIT_CENTS});
  expect(!!process.env.OPENAI_WEBHOOK_SECRET).toBe(true);
  for(const e of employees){
   if(!e.agent_id)continue;
   const updated=await w.changeState(owner!,e.id,"paused");expect(updated.state).toBe("paused");
   await w.agents.sessionTools(e.agent_id);
   let saved=await native.retrieve(e.agent_id);
   for(let i=0;i<12&&saved.tools.some(t=>t.type==="automations");i++){emit("SAVED_READBACK_PENDING",{name:e.name,attempt:i+1,toolCount:saved.tools.length});await new Promise(r=>setTimeout(r,2000));saved=await native.retrieve(e.agent_id);}
   emit("SAVED_READBACK",{name:e.name,unrestricted:saved.tools.some(t=>t.type==="automations")});expect(saved.tools.some(t=>t.type==="automations")).toBe(false);
   const receipts=await w.store.employeeRequests(undefined,e);
   const ids=new Set(receipts.filter(r=>["work","conversation","peer"].includes(r.kind)&&r.native_id).map(r=>r.native_id!));
   if(e.work_session_id)ids.add(e.work_session_id);
   for await(const s of w.agents.sessions(e.agent_id,{business_id:business,employee_id:e.id}))ids.add(s.id);
   let checked=0,missing=0,routines=0;
   for(const id of ids){
    let s;try{s=await w.agents.session(id);}catch(err){if(err instanceof OpenAI.NotFoundError){missing++;continue;}throw err;}
    expect(s.metadata.business_id).toBe(business);expect(s.metadata.employee_id).toBe(e.id);
    expect(["in_progress","requires_action"]).not.toContain(s.status);expect(s.agent.tools.some(t=>t.type==="automations")).toBe(false);checked++;
    for await(const r of w.agents.routines(id)){if(r.target.type==="existing_session"&&r.target.session_id===id){expect(r.status).not.toBe("active");routines++;}}
   }
   emit("RECONCILED",{name:e.name,checked,missing,routines,savedGrantRemoved:true,state:"paused"});
  }
  emit("PASS",{allPaused:true,legacyGrantRemoved:true,productionDataPreserved:true});
 }catch(e:any){emit("FAIL",{name:e.name,status:e.status??null,code:e.code??null,detail:e.name==="AssertionError"?"Assertion failed":e.name==="Error"?"Backend operation failed":undefined});throw e;}
 finally{await w.store.close();}
},240000);
