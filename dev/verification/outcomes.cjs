// Development evidence only. The application never imports this module.
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../..');
const git = (...args) => execFileSync('git', args, {cwd:root, encoding:'utf8', maxBuffer:32*1024*1024}).trimEnd();
const planPath = 'dev/verification/outcome.json';
const mapPath = 'dev/verification/feature-map.json';
const prefix = 'dev/verification/';
const list = s => s.split('\0').filter(Boolean);
const meaningful = s => typeof s === 'string' && s.trim().length >= 16 && !/^(todo|tbd|pending|n\/a)\b/i.test(s.trim());
const isTest = p => /\.(test|spec)\.[cm]?[jt]sx?$/.test(p);
function discover(files, maps) {
  const journeys = new Set(), owners = new Set();
  let product = false;
  for (const f of files) {
    if (f === planPath) continue;
    if (f.startsWith(prefix) || f.startsWith('.github/') || /^(\.agents|\.claude|\.codex|\.cursor)\//.test(f)
        || /^(AGENTS|DEVELOPMENT|CLAUDE)\.md$/.test(f)) {
      journeys.add('verification');
      continue;
    }
    if (/^docs\/[^/]+\.md$/.test(f) || f === 'README.md') continue;
    product = true;
    let matched = false;
    for (const map of maps) {
      for (const feature of map.features) {
        if (feature.paths.includes(f) || feature.roots?.some(p => f.startsWith(p))) owners.add(feature.id);
      }
      for (const group of map.outcomes || []) {
        if (group.roots.some(p => f.startsWith(p))) { for (const j of group.journeys) journeys.add(j); matched = true; }
      }
    }
    if (!matched) journeys.add('unmapped');
  }
  if (product) journeys.add('primary');
  return {product, owners:[...owners].sort(), journeys:[...journeys].sort()};
}
function inventory(ref) {
  assert(ref && !ref.startsWith('-'), 'Supply a Git base ref');
  const base = git('merge-base',ref,'HEAD');
  const paths = list(git('diff','--name-only','--no-renames','-z',base));
  const files = [...new Set(paths.concat(list(git('ls-files','--others','--exclude-standard','-z'))))];
  const scope = discover(files, [JSON.parse(git('show',base+':'+mapPath)),require('./feature-map.json')]);
  const history = files.length ? git('log',base,'-6','--format=%h %s','--',...files.filter(f=>f!==planPath)) : '';
  return {...scope,base,files,history,head:git('rev-parse','HEAD')};
}

function verify(scope, plan, passed) {
  assert(scope.files.includes(planPath), 'Record this change in '+planPath+' after kit impact');
  for (const field of ['goal','reason','failure','preserve','retirement','measure']) {
    assert(meaningful(plan[field]), 'Explain '+field+' in '+planPath);
  }
  assert(new Set([plan.goal,plan.reason,plan.failure,plan.preserve,plan.retirement,plan.measure]).size===6,'Explain each decision separately');
  assert.equal(plan.base,scope.base,'Refresh outcome evidence against the merge base');
  assert(/^[0-9a-f]{40}$/.test(plan.prior),'Identify the original decision commit');
  assert(['tooling','production'].includes(plan.acceptance),'Specify production or tooling acceptance');
  if (scope.product) assert.equal(plan.acceptance,'production','Product changes need live follow-up');
  const required = new Set([...scope.journeys,...Object.keys(plan.journeys)]);
  for (const name of required) {
    const entry = plan.journeys[name];
    assert(entry, 'Missing impact decision for '+name);
    if ('unaffected' in entry) {
      assert(!['primary','verification','unmapped'].includes(name) && meaningful(entry.unaffected)
        && Object.keys(entry).length===1, 'Explain unaffected journey or supply proof for '+name);
      continue;
    }
    assert(meaningful(entry.expected),'Specify observable behavior for '+name);
    assert(entry.negative && entry.positive && entry.negative!==entry.positive,'Need distinct regression and preservation tests for '+name);
    for (const key of [entry.negative,entry.positive]) {
      assert(passed.has(key),'Missing successful test for '+name+': '+key);
      if (scope.product && name!=='verification') assert(!key.startsWith(prefix),'Product behavior requires an application test');
    }
  }
  const evidence = Object.values(plan.journeys).flatMap(j=>[j.negative,j.positive]).filter(Boolean);
  assert(evidence.some(k=>scope.files.includes(k.split('::')[0]) && (!scope.product || !k.startsWith(prefix))),
    'Add or strengthen an executable regression for this change');
}
function evaluate(item) {
  switch (item.kind) {
    case 'coverage': return item.total>0 && item.matched===item.total ? 'pass' : 'insufficient';
    case 'reuse': return item.found!==1 || item.reads!==0 ? 'fail' : item.control ? 'control' : 'pass';
    case 'reminder': return item.expiredClaims || item.turns ? 'fail' : item.claims>0 ? 'pass' : 'insufficient';
    case 'schedule': return item.failedTargets ? 'fail' : item.active>0 ? 'pass' : 'insufficient';
    case 'staff': return !item.genuine ? 'insufficient' : item.resumed===item.genuine ? 'pass' : 'fail';
    default: throw Error('Unknown outcome');
  }
}
function cleanReview(comments, sha) {
  return comments.some(c => c.user?.id===199175422 && c.user.type==='Bot'
    && c.body.startsWith('<!-- codex-review-receipt:v1 -->')
    && c.body.includes("Codex Review: Didn't find any major issues.")
    && c.body.includes('**Reviewed commit:** '+String.fromCharCode(96)+sha.slice(0,10)+String.fromCharCode(96)));
}
function report(text) {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,text+'\n');
}
async function runChecks(scope, vitest) {
  const passed = new Set();
  const stream = require('node:test').run({files:[path.join(__dirname,'outcomes.test.cjs')]});
  let failures=0;
  stream.on('test:pass', t=>{
    if (!t.skip && !t.todo) passed.add('dev/verification/outcomes.test.cjs::'+t.name);
  });
  stream.on('test:fail',t=>{failures++;console.error(t.name,t.details.error);});
  for await (const event of stream) { /* consume until completion */ }
  assert(!failures && passed.size,'Outcome regression suite failed or did not execute');
  if (scope.product) {
    assert(vitest,'Run through kit check so Vitest evidence belongs to this run');
    const data=JSON.parse(fs.readFileSync(vitest,'utf8'));
    assert(data.success,'Native tests did not succeed');
    for (const suite of data.testResults) {
      const file=path.relative(root,suite.name).split(path.sep).join('/');
      if (!isTest(file)) continue;
      for (const t of suite.assertionResults) if (t.status==='passed') passed.add(file+'::'+t.fullName.trim());
    }
  }
  return passed;
}
async function main([command,ref,vitest]) {
  const scope=inventory(ref||'origin/main');
  if (command==='impact') {
    console.log(JSON.stringify(scope,null,2));
    return;
  }
  if (!scope.journeys.length && !scope.files.includes(planPath)) return report('No changed business or verification surface.');
  assert(scope.journeys.length,'Outcome evidence must accompany a change');
  const plan=JSON.parse(fs.readFileSync(path.join(root,planPath),'utf8'));
  const passed=await runChecks(scope,vitest);
  verify(scope,plan,passed);
  git('merge-base','--is-ancestor',plan.prior,scope.base);
  if (process.env.GITHUB_EVENT_NAME==='pull_request') {
    const pr=JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH,'utf8')).pull_request;
    assert.equal(pr.head.sha,scope.head);
    assert(pr.body?.split(/\r?\n/).includes(plan.goal),'The PR must state the agreed goal verbatim');
  }
  const lines=['## Outcome evidence for '+scope.head,'',plan.goal,'','Earlier decision '+plan.prior+' — '+plan.reason,
    'Failure — '+plan.failure,'Preserve — '+plan.preserve,'Old paths — '+plan.retirement,'Measurement — '+plan.measure,''];
  for(const [name,j] of Object.entries(plan.journeys)) lines.push('- '+name+' — '+(j.unaffected?'review exclusion — '+j.unaffected:j.expected+' ('+j.negative+', '+j.positive+')'));
  lines.push('','Historical audit replay (previous observations only)');
  for (const x of Object.values(require('./outcome-history.json'))) if(x.pr) lines.push('- #'+x.pr+' '+x.kind+' — '+evaluate(x));
  lines.push('',scope.product?'Production evidence pending deployment.':'Development checks only. No live business improvement claimed.');
  report(lines.join('\n'));
}
module.exports={discover,verify,evaluate,cleanReview,report,inventory};
if(require.main===module) main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
