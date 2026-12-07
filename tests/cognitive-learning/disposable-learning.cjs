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
    'LANG', 'LC_ALL', 'CI', 'SystemRoot', 'WINDIR', 'USERPROFILE']);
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
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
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
      assert.equal(s.environment.type,"openai_hosted");
      assert.equal(s.environment.skills.length,6);
      assert.equal(s.agent.tools.filter(t=>t.type==="memory").length,1);
      assert.equal(s.agent.tools.filter(t=>t.type==="history").length,1);
      assert.equal(s.metadata.aicafe_learning_scope,"cafe");
      return s;
    }
    const a=await fresh(worker,"Synthetic acquisition"),b=await fresh(peer,"Synthetic colleague application");
    const mem=notesId(a),personal=historyId(a);
    assert.equal(notesId(b),mem);
    assert.notEqual(historyId(b),personal);
    assert.equal((await api.memoryStores.retrieve(mem)).metadata.business_id,businessId);
    assert.equal((await api.historyStores.retrieve(personal)).metadata.employee_id,worker.id);
    // Recorded model-side note, not a claim that a live model chose to write it.
    const note=await api.memoryStores.notes.create(mem,{path:"inventory/reconciliation.md",
      content:"Synthetic result: separate actual waste from donations; source: count reconciliation 001."});
    const visible=async employee=>(await owner("/api/workforce/"+employee.id+"/lessons")).lessons;
    assert.equal((await visible(peer)).find(n=>n.id===note.id).lesson,note.content);
    const url="/api/workforce/"+worker.id+"/lessons/"+encodeURIComponent(note.id);
    const correction="Synthetic verified correction: reconcile opening, receipts and closing counts; donations are not waste.";
    const revised=await owner(url,"PATCH",{scope:"cafe",revision:note.revision,replacement:{content:correction}});
    assert.equal(revised.revision,note.revision+1);
    await owner(url,"PATCH",{scope:"cafe",revision:note.revision,replacement:{content:"Stale"}},409);
    const c=await fresh(worker,"Synthetic later recall"),d=await fresh(peer,"Synthetic corrected outcome");
    assert.equal(notesId(c),mem);assert.equal(historyId(c),personal);
    assert.equal(notesId(d),mem);assert.equal(historyId(d),historyId(b));
    assert.equal((await visible(peer)).find(n=>n.id===note.id).lesson,correction);
    // Business-owned source relationships are not AI lessons.
    const ref=(kind,id)=>({system:"synthetic-fixture",scope:businessId,kind,id});
    const sourceId=randomUUID(),ingredient=ref("ingredient","whole-milk"),variant=ref("variant","latte-whole");
    const businessFact={id:sourceId,subject:"synthetic:recipe",topic:"Owner recipe",lesson:"Whole milk latte uses 8 fl oz milk.",
      source:"synthetic owner recipe",effectiveFrom:"2026-01-01T00:00:00Z",conceptIds:["FOODON:03306581"],
      links:[{from:variant,relation:"uses_ingredient",to:ingredient}]};
    await owner("/api/workforce/cafe-knowledge","POST",businessFact);
    const credential=s=>app.agents.api.credentials.get(s.agent.tools.find(t=>t.type==="mcp"&&t.server_label==="aicafe").credential_id);
    // The very same normal shared-memory session can independently choose to
    // save an individual note through the existing authenticated MCP boundary.
    async function privateNote(session,request,denied=false) {
      const client=new Client({name:"team4-private-native-note",version:"1.0.0"});
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL("/api/employee-mcp",app.url),
          {requestInit:{headers:{Authorization:"Bearer "+credential(session).auth.token}}}));
        const result=await client.callTool({name:"private_notes",arguments:{request}});
        assert.equal(Boolean(result.isError),denied,result.content[0].text);
        return denied?null:JSON.parse(result.content[0].text);
      }finally{await client.close();}
    }
    assert.deepEqual((await privateNote(a,{operation:"list"})).data,[]);
    const privateContent="Synthetic owner instruction only for this employee, not confidential: put the vendor reference before the item name in reports. Reference TULIP-735.";
    const privateSaved=await privateNote(a,{operation:"create",path:"working-method.md",content:privateContent});
    const privateStore=[...app.agents.api.memoryStores.values()].find(store=>store.metadata.scope==="private"&&store.metadata.employee_id===worker.id);
    assert.ok(privateStore);
    assert.notEqual(privateStore.id,mem);
    assert.equal((await api.memoryStores.notes.retrieve(privateSaved.id,{store_id:privateStore.id})).content,privateContent);
    assert.equal((await privateNote(c,{operation:"read",note_id:privateSaved.id})).content,privateContent);
    const listed=await privateNote(c,{operation:"list",limit:1});
    assert.equal(listed.data[0].id,privateSaved.id);
    assert.equal("content" in listed.data[0],false,"List must not replay note contents");
    assert.deepEqual((await privateNote(b,{operation:"list"})).data,[]);
    await privateNote(b,{operation:"read",note_id:privateSaved.id},true);
    await privateNote(b,{operation:"update",note_id:privateSaved.id,expected_revision:privateSaved.revision,content:"Unauthorized"},true);
    const privateRevised=await privateNote(c,{operation:"update",note_id:privateSaved.id,expected_revision:privateSaved.revision,content:"Revised individual technique"});
    assert.equal(privateRevised.revision,privateSaved.revision+1);
    await privateNote(c,{operation:"update",note_id:privateSaved.id,expected_revision:privateSaved.revision,content:"Stale"},true);
    assert.ok((await visible(worker)).some(n=>n.id===privateSaved.id&&n.scope==="private"));
    assert.ok(!(await visible(peer)).some(n=>n.id===privateSaved.id));
    // A nonconfidential owner preference is still employee-specific. Owner
    // correction must persist through the same native note, not a second store.
    const individualCorrection="Synthetic owner instruction only for this employee: item name before vendor reference. Reference TULIP-736.";
    const ownerCorrected=await owner("/api/workforce/"+worker.id+"/lessons/"+encodeURIComponent(privateSaved.id),"PATCH",{scope:"private",revision:privateRevised.revision,replacement:{content:individualCorrection}});
    assert.equal(ownerCorrected.revision,privateRevised.revision+1);
    await owner("/api/workforce/"+worker.id+"/lessons/"+encodeURIComponent(privateSaved.id),"PATCH",{scope:"private",revision:privateRevised.revision,replacement:{content:"Stale"}},409);
    assert.equal((await privateNote(c,{operation:"read",note_id:privateSaved.id})).content,individualCorrection);
    await privateNote(d,{operation:"read",note_id:privateSaved.id},true);
    assert.ok(!(await visible(peer)).some(n=>n.lesson.includes("TULIP-73")));
    assert.ok(!(await visible(worker)).some(n=>n.scope==="cafe"&&n.lesson.includes("TULIP-73")));
    const token=credential(b).auth.token;
    const client=new Client({name:"team4-native-learning",version:"1.0.0"});
    try{
      await client.connect(new StreamableHTTPClientTransport(new URL("/api/employee-mcp",app.url),{requestInit:{headers:{Authorization:"Bearer "+token}}}));
      const result=await client.callTool({name:"cafe_knowledge",arguments:{reference:ingredient}});
      assert.equal(Boolean(result.isError),false);
      assert.equal(JSON.parse(result.content[0].text)[0].id,sourceId);
      const {tools}=await client.listTools();
      for(const name of ["employee_lessons","remember_lesson","revise_lesson","remember_cafe_knowledge","revise_cafe_knowledge"])
        assert.ok(!tools.some(t=>t.name===name),name+" must be retired from native runtime");
    } finally {await client.close();}
    const oldToken=credential(a).auth.token;
    await owner("/api/workforce/"+worker.id,"DELETE");
    const denied=await fetch(app.url+"/api/employee-mcp",{method:"POST",headers:{Authorization:"Bearer "+oldToken,"Content-Type":"application/json",Accept:"application/json, text/event-stream"},
      body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"cafe_knowledge",arguments:{}}})});
    assert.equal(denied.status,401);
    assert.equal(await denied.text(),"");
    const replacement=await owner("/api/workforce","POST",{id:randomUUID(),name:"Synthetic replacement",role:worker.role,objectives:"Continue authorized cafe work.",autonomous:true});
    const e=await fresh(replacement,"Synthetic replacement recall");
    assert.equal(notesId(e),mem);
    assert.notEqual(historyId(e),personal);
    assert.equal((await visible(replacement)).find(n=>n.id===note.id).lesson,correction);
    await privateNote(e,{operation:"read",note_id:privateSaved.id},true);
    assert.ok(!(await visible(replacement)).some(n=>n.id===privateSaved.id));
    const deleted=await owner("/api/workforce/"+replacement.id+"/lessons/"+encodeURIComponent(note.id),"PATCH",{scope:"cafe",revision:revised.revision});
    assert.equal(deleted.deleted,true);
    assert.ok(!(await visible(peer)).some(n=>n.id===note.id));
    await assert.rejects(()=>api.memoryStores.notes.retrieve(note.id,{store_id:mem}),error=>error.status===404);
    const {rows:[counts]}=await app.pg.db.query("select (select count(*)::int from aicafe_workforce.lessons) as lessons,(select count(*)::int from aicafe_workforce.cafe_knowledge) as facts");
    assert.deepEqual(counts,{lessons:0,facts:1},"Only the actual owner business fact is stored in Supabase, no AI lessons");
    assert.deepEqual((await persistent.query("select id from aicafe_workforce.cafe_knowledge")).rows,[],"Unscoped RLS denies owner fact");
    const receipts=await app.pg.db.query("select kind,native_id from aicafe_workforce.work_requests where kind in ('memory','history') and business_id=$1",[businessId]);
    assert.equal(receipts.rows.filter(r=>r.kind==="memory").length,2,"One café store and one lazily created individual store, both native");
    assert.ok(receipts.rows.every(r=>r.native_id));
    console.log(JSON.stringify({distinctNativeSessions:sessions.size,sharedMemoryStores:1,privateNativeStores:1,privateNoteScopeAndCAS:true,employeeHistories:receipts.rows.filter(r=>r.kind==="history").length,ownerCorrection:true,staleRevisionDenied:true,replacementRecall:true,revokedGrantDenied:true,legacyLessonRows:0,businessFactRows:1,inferenceCalls:0,provider:"recorded native SDK transport; not live model behavior"}));
  }finally{await persistent.end().catch(()=>{});await app.stop();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
