import {it,vi,expect} from "vitest";vi.mock("server-only",()=>({}));
import {configuredWorkforce} from "../../src/application/workforce";import OpenAI from "openai";
const business="0200c26e-b971-4236-ac6b-56dd191ec59b",luna="de79f725-eb4a-57a5-af65-ed82931c6796",agent="agent_6b0df6e363588191b52c01e3f2fef103";
const emit=(k:string,v:unknown)=>console.log("STOP51 "+k+" "+JSON.stringify(v));const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));
it("verify production test cleanup through existing owner pause lifecycle",async()=>{
 if(process.env.VERCEL_ENV!=="production"||process.env.CAFE_BUSINESS_ID!==business)throw Error("Wrong production workspace");
 process.env.VERCEL_GIT_COMMIT_REF="main";
 const {workforce:w}=configuredWorkforce();let all=true;
 try{const owner=await w.store.ownerOfNativeEmployee(agent,business,luna);expect(owner?.businessId).toBe(business);expect(await w.store.withConnection(c=>w.store.ownerAuthorized(c,owner!))).toBe(true);
 for(const e of await w.store.employees(owner!)){let confirmed=false;
  for(let i=0;i<3&&!confirmed;i++){try{const x=await w.changeState(owner!,e.id,"paused");confirmed=x.state==="paused";}catch(err:any){emit("RETRY",{employee:e.name,attempt:i+1,status:err.status??null,message:err.status===409?String(err.message).slice(0,180):"operation failed"});if(err.status!==409)break;await sleep(2500);}}
  let active=0,working=0,unrestricted=0,attachedMemory=0,checked=0,missing=0;
  const receipts=await w.store.employeeRequests(undefined,e);const ids=new Set(receipts.filter(x=>["work","conversation","peer"].includes(x.kind)&&x.native_id).map(x=>x.native_id!));
  if(e.work_session_id)ids.add(e.work_session_id);if(e.agent_id)for await(const s of w.agents.sessions(e.agent_id,{business_id:business,employee_id:e.id}))ids.add(s.id);
  for(const id of ids){let s;try{s=await w.agents.session(id);}catch(err){if(err instanceof OpenAI.NotFoundError){missing++;continue;}throw err;}
    expect(s.metadata.business_id).toBe(business);expect(s.metadata.employee_id).toBe(e.id);checked++;
    if(["in_progress","requires_action"].includes(s.status))working++;
    if(s.agent.tools.some(t=>t.type==="automations"))unrestricted++;
    if(s.agent.tools.some(t=>t.type==="memory"||t.type==="history"))attachedMemory++;
    for await(const r of w.agents.routines(id))if(r.target.type==="existing_session"&&r.target.session_id===id&&r.status==="active")active++;
  }
  const pending=receipts.filter(r=>r.dispatched&&!r.native_id&&["work","conversation","peer","routine"].includes(r.kind)).map(r=>r.kind);
  const state=(await w.store.employee(owner!,e.id))?.state;
  emit("EMPLOYEE",{employee:e.name,state,confirmed,checked,missing,activeRoutines:active,workingSessions:working,unrestricted,attachedMemory,pendingReceiptKinds:pending});if(!confirmed||active||working||unrestricted||attachedMemory||state!=="paused")all=false;
 }
 emit("RESULT",{allStopped:all});expect(all).toBe(true);
 }finally{await w.store.close();}
},240000);
