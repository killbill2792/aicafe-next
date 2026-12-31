const test = require('node:test');
const assert = require('node:assert/strict');
const { discover, verify, evaluate, compare, cleanReview } = require('./outcomes.cjs');
const history = require('./outcome-history.json');

test('replay #124 distinguishes explicit labels from actual coverage', () => {
  assert.equal(evaluate(history.schedule), 'insufficient');
  assert.equal(evaluate({...history.schedule, matched:12}), 'pass');
});
test('replay #133 catches the ordinary lookup miss despite an exact-key hit', () => {
  assert.equal(evaluate(history.ordinary), 'fail');
  assert.equal(evaluate(history.exact), 'control');
  assert.equal(evaluate({...history.ordinary, found:1, reads:0}), 'pass');
});
test('replay #143 separates historical age and reminder inference', () => {
  assert.equal(evaluate(history.reminder), 'fail');
  assert.equal(evaluate({...history.reminder, expiredClaims:0}), 'pass');
  assert.equal(evaluate({...history.reminder, expiredClaims:0, turns:1}), 'fail');
});
test('replay #144 rejects savings from failed schedules and test accounts', () => {
  assert.equal(evaluate(history.health), 'fail');
  assert.equal(evaluate(history.staff), 'insufficient');
  assert.equal(evaluate({...history.staff, genuine:1, resumed:1}), 'pass');
});
const map = require('./feature-map.json');
test('impact includes downstream work and a new unclassified path',()=>{
  const {journeys,owners}=discover(['src/application/workforce.ts','unknown/dispatch.ts'],[map]);
  for(const name of ['primary','owner','staff','coworker','meetings','zero-staff','knowledge','recovery','routines','existing-records','deadlines','conversation','unmapped']) assert(journeys.includes(name),name);
  assert(owners.includes('application.identity'));
});
test('base map still applies after a candidate removes its mapping',()=>{
  assert(discover(['src/business/workforce-store.ts'],[map,{features:[]}]).journeys.includes('owner'));
});
test('a verification change alone makes no production claim',()=>{
  const scope=discover(['dev/verification/native.cjs'],[map]);
  assert.equal(scope.product,false);
  assert.deepEqual(scope.journeys,['verification']);
});
const file='src/application/conversations.test.ts';
const scope={product:true,journeys:['primary','owner'],files:['dev/verification/outcome.json',file],base:'a'.repeat(40)};
const proof={expected:'Resume the right question once',negative:file+'::reject duplicate',positive:file+'::accept answer'};
const plan={base:scope.base,prior:scope.base,goal:'Never wake an idle employee for a duplicate reply',reason:'Retries can arrive concurrently',failure:'One answer started two turns',preserve:'Other requests remain actionable',retirement:'Use the existing delivery receipt',measure:'Measure turns for each real reply',acceptance:'production',journeys:{primary:proof,owner:proof}};
const passed=new Set([proof.negative,proof.positive]);
test('reject missing journeys, missing tests, stale evidence and unsupported exclusions',()=>{
  assert.throws(()=>verify(scope,{...plan,journeys:{primary:proof}},passed),/owner/);
  assert.throws(()=>verify(scope,plan,new Set([proof.positive])),/successful test/);
  assert.throws(()=>verify(scope,{...plan,base:'old'},passed),/merge base/);
  assert.throws(()=>verify(scope,{...plan,acceptance:'tooling'},passed),/live follow-up/);
  assert.throws(()=>verify(scope,{...plan,journeys:{...plan.journeys,primary:{unaffected:'It does not matter here'}}},passed),/explain/i);
});
test('accept linked passing regressions and preserve independent work',()=>{
  verify(scope,plan,passed,()=>true);
  verify(scope,{...plan,journeys:{...plan.journeys,owner:{unaffected:'Only staff chat delivery changed, owner callbacks retain their own claims.'}}},passed,()=>true);
});
test('portable proof stays mandatory and the database runner also needs the linked PostgreSQL result',()=>{
  const key='src/business/business-records.test.ts::separate staff requests';
  const linked={...plan,journeys:{...plan.journeys,primary:{...proof,postgres:[key]}}};
  verify(scope,linked,passed,()=>true,false);
  assert.throws(()=>verify(scope,linked,passed,()=>true,true),/Missing successful test/);
  verify(scope,linked,new Set([...passed,key]),()=>true,true);
  for(const database of [false,true])
    assert.throws(()=>verify(scope,linked,new Set([proof.positive,key]),()=>true,database),/Missing successful test/);
});
test('independent review must come from the connector and identify this head',()=>{
  const comment={created_at:'2026-01-02T10:00:00Z',user:{id:199175422,type:'Bot'},body:"<!-- codex-review-receipt:v1 -->\nCodex Review: Didn't find any major issues.\n**Reviewed commit:** `aaaaaaaaaa`"};
  assert(cleanReview([comment],scope.base));
  const finding={user:comment.user,state:'COMMENTED',commit_id:scope.base,submitted_at:'2026-01-02T10:01:00Z'};
  assert(!cleanReview([comment],scope.base,[finding]));
  assert(!cleanReview([comment],scope.base,[],[{...finding,created_at:finding.submitted_at}]));
  const moved={...finding,created_at:finding.submitted_at,original_commit_id:'b'.repeat(40)};
  assert(cleanReview([comment],scope.base,[],[moved]));
  assert(!cleanReview([comment],scope.base,[],[{...moved,commit_id:moved.original_commit_id,original_commit_id:scope.base}]));
  assert(cleanReview([{...comment,created_at:'2026-01-02T10:02:00Z'}],scope.base,[finding]));
  assert(!cleanReview([comment],'b'.repeat(40)));
  assert(!cleanReview([{...comment,user:{id:1,type:'User'}}],scope.base));
});
const production=require('./outcome-production.cjs');
test('production compares like groups and flags quiet, failed and unknown workloads',()=>{
  const before={...production.empty(),completed:5,input:50,cached:40};
  const compare=(extra,pause=0)=>production.compare(new Map([['work',[before,{...before,...extra}]]]),pause);
  assert.deepEqual(compare({}),{alerts:[],incomplete:false});
  assert(compare({completed:0}).incomplete);
  assert(compare({unknown:1}).incomplete);
  assert(compare({failed:1}).alerts.length);
  assert(compare({},1).alerts.length);
  assert(compare({cached:0}).alerts.includes('uncached increased per completed turn'));
  assert(production.compare(new Map(),0).incomplete);
  const row=production.empty();
  production.add(row,{status:'completed',usage:null});
  assert.equal(row.unknown,1);
});
test('deployment status from the wrong actor cannot supply a release boundary',()=>{
  assert.equal(production.vercel([{context:'Vercel',creator:{type:'User',id:1}}]),undefined);
});

const {bodies,editorial}=require('./outcomes.cjs');
test('reject comment-only edits to named tests and changes to unrelated assertions',()=>{
  const source="describe('queue',()=>{it('once',()=>{expect(sent).toBe(1)})})";
  const read=text=>bodies(text,file).get('queue once');
  assert(read(source));
  assert.equal(read(source),read(source.replace('expect','/* new comment */ expect')+"; test('other',()=>true)"));
  assert.notEqual(read(source),read(source.replace('toBe(1)','toBe(2)')));
  assert.throws(()=>verify(scope,plan,passed,()=>false),/body/);
});
test('the tools read source with their own pinned compiler, whichever one the app installs',()=>{
  const {kitCompiler}=require('./architecture-paths.cjs');
  assert.equal(require(kitCompiler()).version,require('./package.json').dependencies.typescript);
  assert.equal(require('node:path').dirname(require('node:path').dirname(kitCompiler('bin/tsc'))),kitCompiler());
});
test('review exemptions require explicit reasons and only known editorial changes',()=>{
  const docs=[{filename:'dev/verification/README.md',status:'modified'}];
  const reason='Editorial review exemption: correct a spelling mistake';
  assert(editorial(docs,reason));
  assert(!editorial(docs,''));
  assert(!editorial([...docs,{filename:'src/app.ts',status:'modified'}],reason));
});
test('a tooling merge preserves the preceding product deployment boundary',()=>{
  const log=(op,ref)=>op==='log'?'tools\nproduct\nprior':JSON.stringify({acceptance:ref.startsWith('tools:')?'tooling':'production'});
  assert.equal(production.productRelease(log),'product');
  assert.equal(production.productRelease(()=>''),undefined);
});

test('hosted sessions count separately while native subagents and other scopes stay excluded',async()=>{
  const release=10000;
  const metadata={business_id:'cafe',employee_id:'employee',kind:'conversation'};
  const hosted={...metadata,aicafe_hosted_parent:'parent'};
  const samples=(session,input)=>[3,2,1,-3,-4,-5].map(offset=>({
    id:session+offset,created_at:release+offset,started_at:release+offset,completed_at:release+offset+1,
    status:'completed',usage:{input_tokens:offset>0?input:10,input_tokens_details:{cached_tokens:0},output_tokens:1}
  }));
  const failure={id:'failed',created_at:release+4,status:'failed'};
  const turns={parent:samples('parent',10),child:[failure]};
  const api={sessions:{
    list:()=>[{id:'parent',metadata},{id:'child',metadata:hosted},
      {id:'foreign',metadata:{...hosted,business_id:'other'}},{id:'test',metadata:{...hosted,test:'yes'}},
      {id:'acceptance',metadata:{...hosted,acceptance:'yes'}}],
    turns:{list:id=>{assert(Object.hasOwn(turns,id));return turns[id]}}
  }};
  const observe=()=>production.observe(api,'cafe',release,release+5000);
  assert.deepEqual(await observe(),{alerts:['unsuccessful turns'],incomplete:true});
  turns.child=[{...failure,subagent_id:'native'},...samples('child',10)];
  assert.deepEqual(await observe(),{alerts:[],incomplete:false});
  // Cheaper parent turns must not hide a matching increase in hosted usage.
  turns.parent=samples('parent',5);
  turns.child=samples('child',15);
  assert((await observe()).alerts.includes('input increased per completed turn'));
});
