// Run the existing recorded acceptance driver against the disposable Next app.
// The Managed Agents provider is emulated; MCP HTTP and persistence are real.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client: PgClient } = require('pg');
const fs = require('node:fs');
const path = require('node:path');

async function main() {
  const root = path.resolve(__dirname, '../..');
  assert.ok(!fs.readdirSync(root).some(name =>
    /^\.env(?:\.|$)/.test(name) && name !== '.env.example'),
  'Run only in a clean synthetic checkout');
  const allowed = new Set(['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'TMP', 'TEMP',
    'LANG', 'LC_ALL', 'CI', 'SystemRoot', 'WINDIR', 'USERPROFILE', 'AICAFE_TEST_PGMQ_SQL']);
  for (const key of Object.keys(process.env)) {
    if (!allowed.has(key)) delete process.env[key];
  }
  // Match the owner-app workflow's version-independent PostgreSQL binary discovery.
  // Ubuntu images may ship a newer major than the shared fixture's 16/17 paths.
  const pgRoot = '/usr/lib/postgresql';
  if (fs.existsSync(pgRoot)) {
    const bin = fs.readdirSync(pgRoot).filter(name => /^\d+$/.test(name))
      .sort((a, b) => Number(b) - Number(a)).map(name => path.join(pgRoot, name, 'bin'))
      .find(dir => ['initdb', 'pg_ctl', 'psql'].every(name => fs.existsSync(path.join(dir, name))));
    if (bin) process.env.PATH = bin + path.delimiter + (process.env.PATH || '');
  }
  const { startApp, verifyEmployeeMcp, ownerEmail, ownerPassword, businessId } =
    require('../../dev/verification/app-fixture.cjs');
  const { Client } = await import('@modelcontextprotocol/client');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client');
  const app = await startApp();
  // Same disposable application, real HTTP and database, recorded native SDK provider.
  // No model is called and no behavioral competence is inferred from this fixture.
  const OpenAI = require("openai").default;
  const sdk = new OpenAI({apiKey:"fixture-key",baseURL:app.agents.url,maxRetries:0});
  const api = sdk.beta.agents;
  const persistent = new PgClient({connectionString:app.pg.app});
  try {
    await persistent.connect();
    for (const url of [app.url,app.supabase.url,app.agents.url])
      assert.equal(new URL(url).hostname,"127.0.0.1");
    const login = await fetch(app.supabase.url+"/auth/v1/token?grant_type=password",{
      method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({email:ownerEmail,password:ownerPassword})
    });
    assert.ok(login.ok);
    const {access_token}=await login.json();
    async function owner(url,method="GET",body,status) {
      const response=await fetch(app.url+url,{method,headers:{Authorization:"Bearer "+access_token,"Content-Type":"application/json"},
        body:body===undefined?undefined:JSON.stringify(body)});
      const raw=await response.text();
      if(status!==undefined){assert.equal(response.status,status,method+" "+url);if(!response.ok)return null;}
      else assert.ok(response.ok,method+" "+url+": "+response.status+" "+raw.slice(0,300));
      return raw?JSON.parse(raw):null;
    }
    await owner("/api/workforce/initialize","POST");
    await owner("/api/workforce/initialize","POST");
    const {employees}=await owner("/api/workforce");
    assert.equal(employees.length,5);
    const standing=[...app.agents.api.automations.values()].filter(a=>a.name==="Standing responsibilities");
    assert.equal(standing.length,5,"One native standing automation per authorized employee, even after initialization retry");
    assert.equal(new Set(standing.map(a=>a.target.session_id)).size,5);
    assert.ok(standing.every(a=>a.type==="periodic"&&a.status==="active"));
    await verifyEmployeeMcp(app);
    const worker=employees.find(e=>e.name==="Luna"),peer=employees.find(e=>e.name==="Alex");
    assert.ok(worker&&peer);
    const sessions=new Set();
    const notesId=session=>session.agent.tools.find(t=>t.type==="memory").store_id;
    const historyId=session=>session.agent.tools.find(t=>t.type==="history").store_id;
    async function fresh(employee,input) {
      const requestId=randomUUID();
      const args={requestId,title:"Recorded native learning",input};
      const a=await owner("/api/workforce/"+employee.id+"/conversations","POST",args);
      const b=await owner("/api/workforce/"+employee.id+"/conversations","POST",args);
      assert.equal(a.id,b.id,"Retry reuses the native session");
      assert.ok(!sessions.has(a.id));sessions.add(a.id);
      const s=await api.sessions.retrieve(a.id);
      assert.equal(s.metadata.business_id,businessId);
      assert.equal(s.metadata.employee_id,employee.id);
      assert.equal(s.agent.model,"gpt-6-luna");
      // One computer (PR 163): every session is environment-free; the café computer is reached through the business MCP.
      assert.equal(s.environment.type,"none");
      assert.match(s.agent.instructions??"",/Café professional guidance/,"Professional guidance in every session");
      assert.equal(s.agent.tools.filter(t=>t.type==="memory").length,1);
      assert.equal(s.agent.tools.filter(t=>t.type==="history").length,1);
      assert.equal(s.metadata.aicafe_learning_scope,"employee");
      assert.equal(s.agent.tools.find(t=>t.type==="memory").instructions??undefined,undefined,"Native default memory guidance");
      return s;
    }
    const a=await fresh(worker,"Synthetic acquisition"),b=await fresh(peer,"Synthetic colleague application");
    const mem=notesId(a),personal=historyId(a);
    // Each employee has its own native memory; colleagues never share a memory store.
    assert.notEqual(notesId(b),mem);
    assert.notEqual(historyId(b),personal);
    const memoryMeta=(await api.memoryStores.retrieve(mem)).metadata;
    assert.equal(memoryMeta.business_id,businessId);
    assert.equal(memoryMeta.employee_id,worker.id);
    assert.equal(memoryMeta.scope,"private");
    assert.equal((await api.historyStores.retrieve(personal)).metadata.employee_id,worker.id);
    // Recorded model-side note through the native memory tool, not a claim that a live model chose to write it.
    const privateContent="Synthetic owner instruction only for this employee: put the vendor reference before the item name in reports. Reference TULIP-735.";
    const note=await api.memoryStores.notes.create(mem,{path:"working-method.md",content:privateContent});
    const visible=async employee=>(await owner("/api/workforce/"+employee.id+"/lessons")).lessons;
    assert.ok((await visible(worker)).some(n=>n.id===note.id&&n.scope==="private"&&n.lesson===privateContent));
    assert.ok(!(await visible(peer)).some(n=>n.id===note.id));
    // The owner corrects the same native note (compare-and-swap); no second store.
    const url="/api/workforce/"+worker.id+"/lessons/"+encodeURIComponent(note.id);
    const correction="Synthetic owner correction: item name before vendor reference. Reference TULIP-736.";
    const revised=await owner(url,"PATCH",{scope:"private",revision:note.revision,replacement:{content:correction}});
    assert.equal(revised.revision,note.revision+1);
    await owner(url,"PATCH",{scope:"private",revision:note.revision,replacement:{content:"Stale"}},409);
    // Fresh chats of the same employee attach the corrected memory and its own history.
    const c=await fresh(worker,"Synthetic later recall"),d=await fresh(peer,"Synthetic corrected outcome");
    assert.equal(notesId(c),mem);assert.equal(historyId(c),personal);
    assert.equal(notesId(d),notesId(b));assert.equal(historyId(d),historyId(b));
    assert.equal((await api.memoryStores.notes.retrieve(note.id,{store_id:notesId(c)})).content,correction);
    assert.ok(!(await visible(peer)).some(n=>n.lesson.includes("TULIP-73")));
    // The employee's standing work uses the same memory as its owner chats.
    const standingSessions=await Promise.all(standing.map(auto=>api.sessions.retrieve(auto.target.session_id)));
    const workerStanding=standingSessions.filter(session=>session.metadata.employee_id===worker.id);
    assert.equal(workerStanding.length,1);
    assert.equal(workerStanding[0].metadata.kind,"work");
    assert.equal(notesId(workerStanding[0]),mem,"Chat corrections reach the employee's standing work");
    assert.equal(historyId(workerStanding[0]),personal);
    // Business-owned source relationships are shared through cafe_knowledge, not memory.
    const ref=(kind,id)=>({system:"synthetic-fixture",scope:businessId,kind,id});
    const sourceId=randomUUID(),ingredient=ref("ingredient","whole-milk"),variant=ref("variant","latte-whole");
    const businessFact={id:sourceId,subject:"synthetic:recipe",topic:"Owner recipe",lesson:"Whole milk latte uses 8 fl oz milk.",
      source:"synthetic owner recipe",effectiveFrom:"2026-01-01T00:00:00Z",conceptIds:["FOODON:03306581"],
      links:[{from:variant,relation:"uses_ingredient",to:ingredient}]};
    await owner("/api/workforce/cafe-knowledge","POST",businessFact);
    // Like the real service, session retrieval redacts transport headers.
    // Exercise the precise scoped request the native provider would send.
    const businessTool=s=>app.agents.api.sessions.get(s.id).tools.find(t=>t.type==="mcp"&&t.server_label==="aicafe");
    const credential=s=>app.agents.api.credentials.get(businessTool(s).credential_id);
    const knowledge=(session,args)=>mcp(session,"cafe_knowledge",args);
    async function mcp(session,name,args) {
      const client=new Client({name:"team4-native-learning",version:"1.0.0"});
      try{
        assert.ok(businessTool(session).transport.headers["x-aicafe-presentation-scope"]);
        await client.connect(new StreamableHTTPClientTransport(new URL("/api/employee-mcp",app.url),{requestInit:{headers:{...businessTool(session).transport.headers,Authorization:"Bearer "+credential(session).auth.token}}}));
        const result=await client.callTool({name,arguments:args});
        assert.equal(Boolean(result.isError),false,result.isError ? result.content[0].text : undefined);
        const {tools}=await client.listTools();
        for(const name of ["employee_lessons","remember_lesson","revise_lesson","private_notes"])
          assert.ok(!tools.some(t=>t.name===name),name+" must be retired from native runtime");
        return JSON.parse(result.content[0].text);
      } finally {await client.close();}
    }
    assert.equal((await knowledge(b,{reference:ingredient}))[0].id,sourceId);
    // An employee records where the café keeps its recipes (a source entry) and which supplier
    // item the milk is bought as; neither shares a word with a later question about lattes.
    const sheet=ref("spreadsheet","kitchen-recipes"),supplierItem=ref("supplier-item","dairy-case");
    const whereId=randomUUID(),supplyId=randomUUID();
    await mcp(b,"remember_cafe_knowledge",{id:whereId,subject:"synthetic:where-recipes",topic:"Recipe records",kind:"source",
      lesson:"Kept in the Kitchen spreadsheet, tab Drinks.",source:"synthetic owner answer",effectiveFrom:"2026-01-01T00:00:00Z",
      links:[{from:ref("thing","recipe"),relation:"is_kept_in",to:sheet}]});
    await mcp(b,"remember_cafe_knowledge",{id:supplyId,subject:"synthetic:dairy",topic:"Supply",
      lesson:"Bought as the Acme dairy case, delivered Mondays.",source:"synthetic invoice",effectiveFrom:"2026-01-01T00:00:00Z",
      links:[{from:ingredient,relation:"is_supplied_as",to:supplierItem}]});
    // Employees write verified experience to the shared layer from an ordinary chat session.
    const lessonId=randomUUID();
    const learned=await mcp(b,"remember_cafe_knowledge",{id:lessonId,subject:"synthetic:receiving",topic:"Delivery check",
      lesson:"Count oat milk cartons at delivery; the synthetic supplier shorted them twice.",source:"synthetic verified delivery counts",
      effectiveFrom:"2026-01-01T00:00:00Z",conceptIds:["FOODON:00004515"]});
    assert.equal(learned.contributor_id,peer.id);
    // Replay the dated lookup through a real chat grant and the other
    // employee's pre-existing standing session, including a correction by the contributor.
    const dayId=randomUUID(),day={subject:"drinks-sold:2026-01-14",topic:"Daily beverage sales",
      lesson:"9 units on 6 checks",source:"Synthetic closed-day report",effectiveFrom:"2026-01-15",status:"confirmed"};
    await mcp(b,"remember_cafe_knowledge",{...day,id:dayId});
    const search="How many drinks did we sell on January 14, 2026?";
    const results=await Promise.all([knowledge(d,{search}),knowledge(workerStanding[0],{search}),knowledge(b,{subject:day.subject})]);
    for(const result of results)assert.deepEqual(result.map(k=>[k.id,k.revision,k.lesson]),[[dayId,1,day.lesson]]);
    await mcp(b,"revise_cafe_knowledge",{id:dayId,revision:1,replacement:{...day,lesson:"8 units after correction"}});
    for(const session of [d,workerStanding[0]]){
      const followUp=await knowledge(session,{search:"14 Jan 2026 drinks"});
      assert.deepEqual(followUp.map(k=>[k.id,k.revision,k.lesson]),[[dayId,2,"8 units after correction"]]);
    }
    const oldToken=credential(a).auth.token;
    await owner("/api/workforce/"+worker.id,"DELETE");
    const denied=await fetch(app.url+"/api/employee-mcp",{method:"POST",headers:{Authorization:"Bearer "+oldToken,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"cafe_knowledge",arguments:{}}})});
    assert.equal(denied.status,401);
    assert.equal(await denied.text(),"");
    // A replacement employee starts with its own empty memory but finds shared café knowledge.
    const replacement=await owner("/api/workforce","POST",{id:randomUUID(),name:"Synthetic replacement",role:worker.role,objectives:"Continue authorized cafe work.",autonomous:true});
    const e=await fresh(replacement,"Synthetic replacement recall");
    // Auto-load: the replacement's new session starts with the shared lesson in its working context,
    // as the same record cafe_knowledge returns, while the predecessor's private memory stays out.
    assert.match(e.agent.instructions,/Working context, loaded automatically/);
    const recalled=e.agent.instructions.split("\n").filter(line=>line.startsWith("- café knowledge: ")).map(line=>JSON.parse(line.slice(18)));
    assert.ok(recalled.some(k=>k.id===lessonId&&k.subject==="synthetic:receiving"&&k.topic==="Delivery check"&&k.kind==="fact"&&k.status==="proposed"&&k.author==="employee"&&/Count oat milk cartons at delivery/.test(k.lesson)),"replacement recalls the shared record as cafe_knowledge returns it");
    assert.ok(!e.agent.instructions.includes(privateContent),"A predecessor's private note is not auto-loaded");
    // A question about lattes recalls the latte recipe first, then what is linked to it through the
    // same source record (the milk's supplier item), then the café's source map, then the rest.
    const asked=await fresh(replacement,"What does a whole milk latte cost us?");
    const order=asked.agent.instructions.split("\n").filter(line=>line.startsWith("- café knowledge: ")).map(line=>JSON.parse(line.slice(18)).id);
    assert.equal(order[0],sourceId,"the latte recipe matches the question");
    // Without following links the supplier fact (an unconfirmed fact) would come after the source map.
    assert.ok(order.indexOf(supplyId)>=0&&order.indexOf(supplyId)<order.indexOf(whereId),"knowledge linked to the same source record is recalled with it");
    assert.ok(order.indexOf(whereId)>=0,"the café's source map is recalled");
    assert.notEqual(notesId(e),mem);
    assert.notEqual(historyId(e),personal);
    assert.ok(!(await visible(replacement)).some(n=>n.id===note.id));
    assert.deepEqual((await knowledge(e,{reference:ingredient})).map(k=>k.id).sort(),[sourceId,supplyId].sort(),"a source record's lookup returns every entry linked to it");
    assert.ok((await knowledge(e,{search:"oat milk delivery"})).some(r=>r.id===lessonId),"A replacement finds a colleague's shared lesson");
    // An integration that is not connected has no tool; the profile is how an employee can tell, and ask the owner.
    const {connections}=await mcp(e,"employee_profile",{});
    // This disposable café has no Toast credentials; the state is the café's own, not the server's configuration.
    // A café without a connected point of sale is not assumed to use any particular system.
    // Only what is known not to be connected says who connects it.
    assert.deepEqual(connections.pointOfSale,{state:"not connected",connectable:["Toast"],managedBy:"The owner connects these in Settings."});
    assert.ok(connections.googleWorkspace.state,"the profile reports Google Workspace's state");
    const oat=await mcp(e,"universal_reference",{id:"FOODON:00004515"});
    assert.ok(oat.some(r=>r.record.label==="oat milk"),"Universal reference resolves the lesson's concept");
    const {rows:[counts]}=await app.pg.db.query("select (select count(*)::int from aicafe_workforce.lessons) as lessons,(select count(*)::int from aicafe_workforce.cafe_knowledge) as facts");
    assert.deepEqual(counts,{lessons:0,facts:6},"Shared knowledge holds the owner fact and the employees' sourced entries; no legacy AI lessons");
    assert.deepEqual((await persistent.query("select id from aicafe_workforce.cafe_knowledge")).rows,[],"Unscoped RLS denies owner fact");
    const receipts=await app.pg.db.query("select kind,native_id,recipient_id from aicafe_workforce.work_requests where kind in ('memory','history') and business_id=$1",[businessId]);
    const memoryReceipts=receipts.rows.filter(r=>r.kind==="memory");
    assert.equal(new Set(memoryReceipts.map(r=>r.recipient_id)).size,memoryReceipts.length,"One native memory store per employee");
    assert.ok(receipts.rows.every(r=>r.native_id));
    // Cross-role handoff under context pressure. No typed relationship was supplied
    // by the employee, only the existing fact's ID in the required source field.
    const priceId="e840ad56-d922-4631-a23a-9c47f058ab77";
    const trayId="4819b073-38f5-4301-bb91-14c1bb5255fd";
    const evidence={effectiveFrom:"2026-01-01",topic:"Wholesale supply",subject:"Lot LZ91",
      lesson:"Nori Farm charges $17.40 per case of 12 sealed cups, no additional fees.",source:"Signed price sheet",status:"confirmed"};
    await mcp(e,"remember_cafe_knowledge",{id:priceId,...evidence});
    for(let i=0;i<25;i++) await owner("/api/workforce/cafe-knowledge","POST",{id:randomUUID(),effectiveFrom:"2026-01-01",
      topic:"Saturday sign "+i,subject:"Store opening "+i,lesson:"Saturday tasting room notice. Check signage at opening.",source:"Bulletin "+i});
    await mcp(e,"remember_cafe_knowledge",{id:trayId,effectiveFrom:"2026-01-01",subject:"Aurora tasting tray",topic:"Portion cost",
      lesson:"Each Aurora tasting tray uses three sealed cups from lot LZ91 and nothing else.",source:"Owner recipe. Purchase evidence "+priceId});
    const question="How much does one Aurora tasting tray cost us for Saturday? Show the numbers behind it.";
    const costing=await fresh(peer,question);
    const context=costing.agent.instructions.slice(costing.agent.instructions.indexOf("Working context, loaded automatically"));
    assert.ok(context.includes(trayId));
    assert.ok(context.includes("Nori Farm"),"A plain citation resolves to the supplier evidence before the context fills");
    assert.ok(!context.includes(privateContent));
    assert.ok(context.length<=12000);
    const offer=randomUUID();
    await mcp(e,"remember_cafe_knowledge",{id:offer,kind:"decision",subject:"Offer review",topic:"Check margin",
      effectiveFrom:"2026-01-01",lesson:"Review after the first sale.",source:"Calculation "+priceId});
    const related=await owner("/api/workforce/cafe-knowledge?relatedTo="+offer);
    assert.deepEqual(related.knowledge.map(k=>k.id),[priceId]);
    await owner("/api/workforce/cafe-knowledge?relatedTo="+offer+"&search=offer","GET",undefined,400);
    const refreshed=await mcp(costing,"employee_profile",{refreshContext:true});
    assert.ok(refreshed.workingContext.includes(offer)&&refreshed.workingContext.includes("Nori Farm"));
    assert.deepEqual((await knowledge(costing,{relatedTo:offer})).map(k=>k.id),[priceId]);
    console.log(JSON.stringify({distinctNativeSessions:sessions.size,employeeMemoryStores:memoryReceipts.length,sharedMemoryStores:0,colleagueMemoryDenied:true,ownerCorrection:true,staleRevisionDenied:true,replacementSharedKnowledge:true,employeeSharedLesson:true,universalReference:true,revokedGrantDenied:true,legacyLessonRows:0,businessFactRows:counts.facts,sourceMapRecalled:true,linkedRecall:true,citationRecall:true,inferenceCalls:0,provider:"recorded native SDK transport; not live model behavior"}));
  }finally{await persistent.end().catch(()=>{});await app.stop();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
