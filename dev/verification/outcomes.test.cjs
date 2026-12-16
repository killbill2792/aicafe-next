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
  verify(scope,plan,passed);
  verify(scope,{...plan,journeys:{...plan.journeys,owner:{unaffected:'Only staff chat delivery changed, owner callbacks retain their own claims.'}}},passed);
});
test('independent review must come from the connector and identify this head',()=>{
  const comment={user:{id:199175422,type:'Bot'},body:"<!-- codex-review-receipt:v1 -->\nCodex Review: Didn't find any major issues.\n**Reviewed commit:** `aaaaaaaaaa`"};
  assert(cleanReview([comment],scope.base));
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
