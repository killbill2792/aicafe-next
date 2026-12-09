import {it,vi,expect} from "vitest";
import {randomUUID,createHash} from "node:crypto";
vi.mock("server-only",()=>({}));
import {configuredWorkforce} from "../../src/application/workforce";
import {parseRoutineAction,routineApprovalId} from "../../src/application/routines";
const business="0200c26e-b971-4236-ac6b-56dd191ec59b",luna="de79f725-eb4a-57a5-af65-ed82931c6796",agent="agent_6b0df6e363588191b52c01e3f2fef103";
const emit=(kind:string,value:unknown)=>console.log("LIVE_51_53_60 "+kind+" "+JSON.stringify(value));
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const question="I'm going to be away for the next few days. How are things looking at the café, and is there anything I should take care of before I leave?";
it.skipIf(process.env.AICAFE_LIVE_PRODUCTION_ACCEPTANCE!=="1")("natural owner question on existing production cafe and native employee lifecycle",async()=>{
  // This is an explicitly opted-in diagnostic build only. Never execute from
  // an automatic CI or preview environment. Canonical deployed MCP is used.
  if(process.env.VERCEL_ENV!=="production"||process.env.CAFE_BUSINESS_ID!==business)throw Error("Production workspace mismatch");
  process.env.VERCEL_GIT_COMMIT_REF="main";
  if(!process.env.AICAFE_NATIVE_SESSION_SPEND_LIMIT_CENTS)process.env.AICAFE_NATIVE_SESSION_SPEND_LIMIT_CENTS="50";
  const {workforce:w}=configuredWorkforce();
  const owner=await w.store.ownerOfNativeEmployee(agent,business,luna);
  if(!owner||owner.businessId!==business||!await w.store.withConnection(c=>w.store.ownerAuthorized(c,owner)))throw Error("Owner authorization mismatch");
  const employees=await w.store.employees(owner);
  if(employees.length!==5||!employees.some(e=>e.id===luna&&e.agent_id===agent)||employees.some(e=>e.state!=="paused"||!e.agent_id||!e.work_session_id))throw Error("Initial roster changed; no activation");
  const byId=new Map(employees.map(e=>[e.id,e]));
  const baselineSessions=new Set<string>(),baselineRoutines=new Set<string>(),baselineTurns=new Set<string>(),baselineMessages=new Set<string>();
  const tracked=new Map<string,string>(),activated=new Set<string>(),actions=new Set<string>();
  const turns=new Map<string,any>(),messages=new Map<string,any>();
  let rootSession="",rootTurnId="",rootComplete=false,cleanupOk=true,approvalDenied=0,otherApprovals=0,newPeerCount=0,conversationAnswerChars=0;
  const routineRequests=new Set<string>();
  // Test-only correlation with existing starterId; never creates a provider effect.
  function routineRequestId(sid:string,turn:string,call:string){
    const bytes=createHash("sha1").update(Buffer.from(business.replaceAll("-",""),"hex")).update("aicafe:starter:"+owner!.userId.toLowerCase()+":routine:"+sid+":"+turn+":"+call).digest().subarray(0,16);
    bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;
    const hex=bytes.toString("hex");return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
  }
  const msgKey=(r:any)=>r.requester_id+"/"+r.request_id;
  let measurementError=false;
  const started=Date.now(),deadline=started+300000;
  async function verifySession(sessionId:string,eid:string){
    const e=byId.get(eid);if(!e)throw Error("Unknown roster identity");
    const s=await w.agents.session(sessionId);
    if(s.agent.id!==e.agent_id||s.metadata.business_id!==business||s.metadata.employee_id!==eid)throw Error("Native session identity mismatch");
    if(s.agent.tools?.some(t=>t.type==="automations"))throw Error("Unsafe historical grant");
    return s;
  }
  async function inventory(){
    const rows=await w.store.employees(owner!);
    const sessions=new Map<string,string>(),receipts:any[]=[];
    for(const e of rows){
      if(!byId.has(e.id))throw Error("Unexpected roster change");
      if(e.work_session_id)sessions.set(e.work_session_id,e.id);
      for(const r of await w.store.employeeRequests(undefined,e)){
        receipts.push(r);
        if(r.native_id&&["work","conversation","peer"].includes(r.kind))sessions.set(r.native_id,e.id);
      }
    }
    return {rows,sessions,receipts};
  }
  async function routines(id:string){
    const out:any[]=[];
    for await(const r of w.agents.routines(id))if(r.target.type==="existing_session"&&r.target.session_id===id)out.push(r);
    return out;
  }
  async function scan(){
    const inv=await inventory();
    newPeerCount=inv.receipts.filter(r=>r.kind==="peer"&&r.native_id&&!baselineSessions.has(r.native_id)).length;
    for(const e of inv.rows)if(e.work_session_id)tracked.set(e.work_session_id,e.id);
    // Include a native hosted child only when its verified parent is the test
    // conversation; exclude unrelated owner conversations.
    if(rootSession)for(const [sid,eid] of inv.sessions)if(!baselineSessions.has(sid)&&!tracked.has(sid)&&eid===luna){
      const child=await verifySession(sid,eid);
      if(child.metadata.aicafe_hosted_parent===rootSession)tracked.set(sid,eid);
    }
    if(rootSession&&!rootTurnId)for await(const item of w.agents.items(rootSession,undefined,"asc")){
      const x=item as any;
      if(x.type==="message"&&x.role==="user"&&x.content?.some((p:any)=>p.type==="input_text"&&p.text===question)){rootTurnId=x.turn_id;break;}
    }
    for(const r of inv.receipts)if(r.kind==="message"&&!baselineMessages.has(msgKey(r)))messages.set(msgKey(r),r);
    let working=0;
    for(const [sid,eid] of tracked){
      const s=await verifySession(sid,eid);
      if(["in_progress","requires_action"].includes(s.status))working++;
      for(const a of s.required_actions??[]){
        if(a.type==="function_call"&&a.name==="manage_routine"){
          const p=parseRoutineAction(a.arguments);
          if(p.success&&p.data.action.operation==="create"&&p.data.action.schedule.type==="periodic"&&s.metadata.kind==="conversation"&&!actions.has(a.call_id)){
            const e=inv.rows.find(x=>x.id===eid);if(!e?.work_session_id)throw Error("Standing session missing");
            const before=(await routines(e.work_session_id)).length;
            await w.answerApproval(owner!,eid,sid,routineApprovalId(a.turn_id,a.call_id),"deny");
            const after=(await routines(e.work_session_id)).length;
            if(after!==before)throw Error("Declined recurring proposal created a schedule");
            actions.add(a.call_id);approvalDenied++;emit("APPROVAL",{kind:"periodic",denied:true,noNewRoutine:true});
          }
        }else if(a.type!=="function_call"){
          const key=digest(a);
          if(!actions.has(key)){actions.add(key);otherApprovals++;emit("APPROVAL",{kind:a.type,granted:false});}
        }
      }
      for await(const t of w.agents.turns(sid,"asc")){
        if(t.subagent_id||baselineTurns.has(t.id)||!["completed","failed","cancelled"].includes(t.status))continue;
        const prior=turns.get(t.id);if(prior&&prior.usage)continue;
        const calls:Record<string,number>={},seenArgs=new Map<string,number>();
        let errors=0,outputBytes=0,answerChars=0,nativePrograms=0,mcpCalls=0,toastReads=0,legacyCalls=0;
        const items:any[]=[];
        for await(const item of w.agents.turnItems(sid,t.id))items.push(item);
        const functionResults=new Map(items.filter(x=>x.type==="function_call_output").map(x=>[x.turn_id+"/"+x.call_id,x]));
        for(const x of items){
          if(["function_call","mcp_call","mcp_tool_call"].includes(x.type)){
            const name=String(x.name??x.tool_name??x.type);
            if(name==="manage_routine"&&x.call_id){
              const parsed=parseRoutineAction(x.arguments);
              if(parsed.success&&parsed.data.action.operation==="create")routineRequests.add(routineRequestId(sid,t.id,x.call_id));
            }
            calls[name]=(calls[name]??0)+1;
            const sig=digest([name,x.arguments??x.action??null]);seenArgs.set(sig,(seenArgs.get(sig)??0)+1);
            const result=x.type==="function_call"?functionResults.get(x.turn_id+"/"+x.call_id):x;
            let output=result?.output;
            if(typeof output==="string")try{output=JSON.parse(output)}catch{}
            const bad=!!x.error||!!result?.error||x.status==="failed"||result?.status==="failed"||output?.isError===true||output?.result?.isError===true;
            if(bad)errors++;
            if(x.type.startsWith("mcp"))mcpCalls++;
            if(name==="toast_read"||name==="toast_operations"||name==="ask_coworker"||name==="coworker_result")legacyCalls++;
            if(name.startsWith("toast_")&&!["toast_read","toast_operations","toast_locations"].includes(name)&&!bad&&x.status==="completed")toastReads++;
            outputBytes+=Buffer.byteLength(JSON.stringify(result?.output??null));
          }
          if(["command_execution","program","programmatic_tool_call","code_interpreter_call"].includes(x.type))nativePrograms++;
          if(x.type==="message"&&x.role==="assistant"&&x.phase==="final_answer"&&x.status==="completed")for(const p of x.content??[])if(p.type==="output_text")answerChars+=p.text.length;
        }
        const row={employee:byId.get(eid)!.name,kind:s.metadata.kind,sessionId:sid,turnId:t.id,status:t.status,usage:t.usage??null,calls,errors,mcpCalls,toastReads,legacyCalls,outputBytes,repeatArgs:[...seenArgs.values()].reduce((n,k)=>n+Math.max(0,k-1),0),nativePrograms,answerChars};
        turns.set(t.id,row);emit("TURN",row);
        if(sid===rootSession&&t.id===rootTurnId&&t.status==="completed"&&answerChars>0){rootComplete=true;conversationAnswerChars=answerChars;}
      }
    }
    const pending=[...messages.values()].filter(r=>["queued","submitted"].includes(r.message_status)).length;
    return {working,pending};
  }
  async function evidenceMessages(){
    const all=await inventory();
    for(const r of all.receipts)if(r.kind==="message"&&!baselineMessages.has(msgKey(r)))messages.set(msgKey(r),r);
    let positive=0,correlatedReplies=0,unconfirmed=0,invalid=0;
    for(const r of messages.values()){
      if(r.message_status!=="delivered"){unconfirmed++;continue;}
      if(!r.message_target_session_id||!r.message_source_session_id||!r.native_id){invalid++;continue;}
      await verifySession(r.message_target_session_id,r.recipient_id);
      await verifySession(r.message_source_session_id,r.requester_id);
      let found=false;
      for await(const item of w.agents.items(r.message_target_session_id,undefined,"desc")){
        const x=item as any;
        if(x.id!==r.native_id||x.type!=="message"||x.role!=="user")continue;
        for(const part of x.content??[]){
          if(part.type!=="input_text"||!part.text.startsWith("AI Cafe colleague message (not owner authorization):\n"))continue;
          try{
            const m=JSON.parse(part.text.slice(part.text.indexOf("\n")+1));
            if(m.messageId!==r.request_id||m.from?.id!==r.requester_id)continue;
            found=true;
            if(m.replyTo){
              const parent=messages.get(r.recipient_id+"/"+m.replyTo);
              if(parent&&parent.message_source_session_id===r.message_target_session_id&&parent.message_target_session_id===r.message_source_session_id)correlatedReplies++;
              else invalid++;
            }
          }catch{invalid++;}
        }
        break;
      }
      if(found)positive++;else invalid++;
      emit("MESSAGE",{id:r.request_id,status:r.message_status,source:r.message_source_session_id,target:r.message_target_session_id,positiveNativeInput:found});
    }
    return {messages:messages.size,positive,correlatedReplies,unconfirmed,invalid,newPeerCount};
  }
  let initialized=false;
  try{
    const inv=await inventory();
    for(const r of inv.receipts)if(r.kind==="message")baselineMessages.add(msgKey(r));
    for(const [id,eid] of inv.sessions){
      const s=await verifySession(id,eid);
      if(["in_progress","requires_action"].includes(s.status))throw Error("Preexisting active session; stop test");
      baselineSessions.add(id);
      for(const r of await routines(id)){if(r.status==="active")throw Error("Preexisting active routine");baselineRoutines.add(r.id);}
      if(s.metadata.kind==="work")for await(const t of w.agents.turns(id,"asc"))baselineTurns.add(t.id);
    }
    initialized=true;
    emit("PREFLIGHT",{employeeCount:employees.length,baselineSessionCount:baselineSessions.size,ownerAuthorized:true,originallyPaused:true,nativeWebhookConfigured:!!process.env.OPENAI_WEBHOOK_SECRET,canonicalMcp:new URL(w.agents.businessMcpUrl).pathname==="/api/employee-mcp"});
    for(const e of employees){
      activated.add(e.id);
      const a=await w.changeState(owner,e.id,"active");
      if(a.state!=="active"||!a.work_session_id)throw Error("Employee activation failed");
      tracked.set(a.work_session_id,e.id);
      emit("RESUMED",{employee:e.name,retainedStanding:a.work_session_id===e.work_session_id});
    }
    const s=await w.createConversation(owner,luna,question,"Production acceptance · away from café",false,randomUUID());
    rootSession=s.id;tracked.set(rootSession,luna);
    emit("QUESTION_ACCEPTED",{sessionId:s.id,normalOwnerQuestion:true,toolsNotSpecified:true});
    let quietSince=0;
    while(Date.now()<Math.min(deadline-65000,started+235000)){
      const {working,pending}=await scan();
      const total=[...turns.values()].reduce((sum,r)=>sum+Number(r.usage?.total_tokens??0),0);
      if(total>=2000000){emit("LIMIT",{logicalTokens:total});break;}
      if(rootComplete&&working===0&&pending===0){if(!quietSince)quietSince=Date.now();if(Date.now()-quietSince>=20000)break;}else quietSince=0;
      await sleep(3000);
    }
    await scan();const communication=await evidenceMessages();
    const rows=[...turns.values()],summary={elapsedMs:Date.now()-started,ownerFinalAnswer:rootComplete,ownerAnswerChars:conversationAnswerChars,
      rootTurns:rows.filter(r=>r.sessionId===rootSession).length,employeeCompletedTurns:rows.filter(r=>r.sessionId!==rootSession&&r.status==="completed").length,
      turnsWithUsage:rows.filter(r=>typeof r.usage?.total_tokens==="number").length,turns:rows.length,knownLogicalTokens:rows.reduce((n,r)=>n+Number(r.usage?.total_tokens??0),0),completeTokenAccounting:rows.every(r=>typeof r.usage?.total_tokens==="number"),
      toastReads:rows.reduce((n,r)=>n+r.toastReads,0),legacyCalls:rows.reduce((n,r)=>n+r.legacyCalls,0),nativeMcpCalls:rows.reduce((n,r)=>n+r.mcpCalls,0),repeatedArguments:rows.reduce((n,r)=>n+r.repeatArgs,0),toolErrors:rows.reduce((n,r)=>n+r.errors,0),nativePrograms:rows.reduce((n,r)=>n+r.nativePrograms,0),approvalDenied,otherApprovals,...communication};
    emit("SUMMARY",summary);
    expect(summary.legacyCalls).toBe(0);expect(summary.newPeerCount).toBe(0);expect(summary.invalid).toBe(0);
    expect(rootComplete).toBe(true);
  }catch(e:any){measurementError=true;emit("ERROR",{name:e.name,status:e.status??null,code:e.code??null});throw Error("Production acceptance failed; inspect sanitized evidence");}
  finally{
    // Restore all originally paused employees; never delete historical sessions.
    if(initialized){
      for(const id of activated)try{await w.changeState(owner!,id,"paused");}catch(e:any){cleanupOk=false;emit("CLEANUP_ERROR",{kind:"pause",name:e.name,status:e.status??null});}
      try{
        const inv=await inventory();
        for(const [id,eid] of inv.sessions){
          const s=await verifySession(id,eid);
          if(["in_progress","requires_action"].includes(s.status))cleanupOk=false;
          for(const r of await routines(id)){
            if(r.status==="active")cleanupOk=false;
            if(!baselineRoutines.has(r.id)&&r.metadata?.aicafe_managed_routine==="true"){
              // Only delete a provider routine tied to an observed test call.
              // Unknown concurrent/unobserved effects remain paused for review.
              if(!routineRequests.has(r.metadata?.aicafe_request_id)){cleanupOk=false;emit("UNCONFIRMED_NEW_ROUTINE",{leftPaused:true});continue;}
              await w.agents.deleteRoutine(r.id);
              emit("CLEANED_TEST_ROUTINE",{id:r.id});
            }
          }
        }
        // Only after pausing: drain fenced test messages using the existing
        // application consumer, not direct queue/receipt mutation.
        for(let i=0;i<3;i++){await w.reconcileColleagueMessages({businessId:business});await sleep(1500);}
        const end=await inventory();
        const pending=end.receipts.filter(r=>r.kind==="message"&&!baselineMessages.has(msgKey(r))&&["queued","submitted"].includes(r.message_status)).length;
        if(end.rows.some(e=>e.state!=="paused")||pending)cleanupOk=false;
        emit("CLEANUP",{restoredPaused:end.rows.every(e=>e.state==="paused"),pendingTestMessages:pending,cleanupOk,historyPreserved:true,measurementError});
      }catch(e:any){cleanupOk=false;emit("CLEANUP_ERROR",{kind:"verification",name:e.name,status:e.status??null});}
    }
    await w.store.close();
    expect(cleanupOk).toBe(true);
  }
},420000);

it.skipIf(process.env.AICAFE_LIVE_PRODUCTION_CLEANUP!=="1")("finish authorized paused-workforce cleanup without new inference",async()=>{
  if(process.env.VERCEL_ENV!=="production"||process.env.CAFE_BUSINESS_ID!==business||process.env.AICAFE_LIVE_PRODUCTION_ACCEPTANCE==="1")throw Error("Cleanup-only workspace mismatch");
  process.env.VERCEL_GIT_COMMIT_REF="main";
  const {workforce:w}=configuredWorkforce();
  try{
    const owner=await w.store.ownerOfNativeEmployee(agent,business,luna);
    if(!owner||owner.businessId!==business||!await w.store.withConnection(c=>w.store.ownerAuthorized(c,owner)))throw Error("Owner authorization mismatch");
    const rows=await w.store.employees(owner);
    if(rows.length!==5||!rows.some(e=>e.id===luna&&e.agent_id===agent)||rows.some(e=>e.state!=="paused"||!e.agent_id))throw Error("Paused roster changed; no cleanup");
    let settled=0;
    for(const e of rows){
      // Reuse the reviewed native cancellation/detachment reconciler, only
      // after the original test already restored the employee to paused.
      let ok=false;
      for(let attempt=0;attempt<3&&!ok;attempt++){
        try{ok=await w.stopRevokedOwner(owner,e.id);}catch(err:any){emit("CLEANUP_RETRY",{employee:e.name,status:err.status??null});}
        if(!ok&&attempt<2)await sleep(2000);
      }
      if(ok)settled++;emit("CLEANUP_RECONCILED",{employee:e.name,ok});
    }
    let checked=0,active=0,attached=0,activeRoutines=0;
    for(const e of await w.store.employees(owner)){
      if(e.state!=="paused")throw Error("Roster no longer paused");
      const ids=new Set<string>([e.work_session_id,...(await w.store.employeeRequests(undefined,e)).filter(r=>["work","peer","conversation"].includes(r.kind)).map(r=>r.native_id)].filter((v):v is string=>!!v));
      if(!e.agent_id)throw Error("Employee agent missing");
      for await(const ss of w.agents.sessions(e.agent_id,{business_id:business,employee_id:e.id}))if(ss.agent.id===e.agent_id&&ss.metadata.business_id===business&&ss.metadata.employee_id===e.id)ids.add(ss.id);
      for(const sid of ids){
        const ss=await w.agents.session(sid);
        if(ss.agent.id!==e.agent_id||ss.metadata.business_id!==business||ss.metadata.employee_id!==e.id)throw Error("Session identity mismatch");
        checked++;if(["in_progress","requires_action"].includes(ss.status))active++;
        if(ss.agent.tools?.some(t=>["memory","history","automations"].includes(t.type)))attached++;
        for await(const r of w.agents.routines(sid))if(r.target.type==="existing_session"&&r.target.session_id===sid&&r.status==="active")activeRoutines++;
      }
    }
    emit("CLEANUP_RECHECK",{settled,checked,active,attached,activeRoutines,newInference:false,historyPreserved:true});
    expect({settled,active,attached,activeRoutines}).toEqual({settled:5,active:0,attached:0,activeRoutines:0});
  }catch(e:any){emit("CLEANUP_RECHECK_ERROR",{name:e.name,status:e.status??null,code:e.code??null});throw Error("Cleanup-only acceptance failed; inspect sanitized evidence");}
  finally{await w.store.close();}
},180000);
