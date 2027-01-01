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

// Parse only literal named tests. Compare executable callback syntax, stripping
// comments and formatting. Unknown/dynamic names cannot satisfy a regression.
function bodies(text, file) {
  const ts=require(require('./architecture-paths.cjs').kitCompiler());
  const ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true);
  const printer=ts.createPrinter({removeComments:true});
  const result=new Map();
  function walk(node,parents) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const kind=node.expression.text;
      const [name]=node.arguments;
      const body=node.arguments.find(n=>ts.isArrowFunction(n)||ts.isFunctionExpression(n));
      if (name && ts.isStringLiteralLike(name) && body) {
        const keys=[...parents,name.text];
        if (kind==='describe' || kind==='suite') return walk(body.body,keys);
        if (kind==='it' || kind==='test') {
          const key=keys.join(' ').trim();
          result.set(key,result.has(key)?null:printer.printNode(ts.EmitHint.Unspecified,body.body,ast));
          return;
        }
      }
    }
    ts.forEachChild(node,n=>walk(n,parents));
  }
  walk(ast,[]);
  return result;
}
function changed(scope, key) {
  const sep=key.indexOf('::'),file=key.slice(0,sep),name=key.slice(sep+2);
  if (!scope.files.includes(file) || !isTest(file)) return false;
  const before=git('ls-tree',scope.base,'--',file)?git('show',scope.base+':'+file):'';
  const old=bodies(before,file), current=bodies(fs.readFileSync(path.join(root,file),'utf8'),file);
  const value=current.get(name);
  return !!value && ![...old.values()].includes(value);
}
function verify(scope, plan, passed, modified=key=>changed(scope,key), postgres=!!process.env.AICAFE_TEST_POSTGRES_URL) {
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
    // Every runner must execute both portable checks. The deterministic job
    // also requires every named database case in the same native test report.
    if (entry.postgres !== undefined) assert(Array.isArray(entry.postgres) && entry.postgres.length &&
      entry.postgres.every(k => typeof k === 'string' && k.startsWith('src/business/business-records.test.ts::')),
      'Invalid PostgreSQL evidence for '+name);
    for (const key of [entry.negative,entry.positive,...(postgres ? entry.postgres ?? [] : [])]) {
      assert(passed.has(key),'Missing successful test for '+name+': '+key);
      if (scope.product && name!=='verification') assert(!key.startsWith(prefix),'Product behavior requires an application test');
    }
  }
  const primary=scope.product?plan.journeys.primary:plan.journeys.verification;
  assert(primary && modified(primary.negative),
    'Change the body of the linked primary regression. Use a unique literal test or it name.');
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
// GitHub can move an inline comment to a newer diff without a new review.
function findingCommit(finding) {
  return finding.original_commit_id ?? finding.commit_id;
}
function cleanReview(comments, sha, reviews=[], findings=[]) {
  const bot=x=>x.user?.id===199175422 && x.user.type==='Bot';
  const current=reviews.filter(r=>r.commit_id===sha);
  if (current.some(r=>r.state==='CHANGES_REQUESTED')) return false;
  const latest=Math.max(0,...current.filter(r=>bot(r)&&r.state==='COMMENTED').map(r=>Date.parse(r.submitted_at)),
    ...findings.filter(r=>bot(r)&&findingCommit(r)===sha).map(r=>Date.parse(r.created_at)));
  const receipts=[];
  for (const c of comments.filter(bot)) {
    const m=c.body.match(/<!-- codex-review-state:v1 (.+) -->/);
    if (m) {
      const state=JSON.parse(m[1]);
      for (const [kind,r] of Object.entries(state)) if (r?.commit_sha===sha) {
        if (r.status!=='completed' || r.has_unresolved_findings!==false) return false;
        if (kind==='code_review' && r.has_any_findings===false) receipts.push(Date.parse(c.updated_at));
      }
    }
    if (c.body.startsWith('<!-- codex-review-receipt:v1 -->')
        && c.body.includes("Codex Review: Didn't find any major issues.")
        && c.body.includes('**Reviewed commit:** '+String.fromCharCode(96)+sha.slice(0,10)+String.fromCharCode(96))) {
      receipts.push(Date.parse(c.created_at));
    }
  }
  return receipts.some(time=>time>latest);
}
function editorial(files, body) {
  const allowed=new Set(['docs/native-upstream-maintenance.md','dev/verification/README.md',
    'dev/verification/HOSTS.md','dev/verification/TOOL-EVALUATION.md']);
  return /^Editorial review exemption: .{16,}$/m.test(body) && files.length>0 &&
    files.every(f=>f.status==='modified' && allowed.has(f.filename));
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
  for(const [name,j] of Object.entries(plan.journeys)) {
    lines.push('- '+name+' — '+(j.unaffected?'review exclusion — '+j.unaffected:j.expected+' ('+j.negative+', '+j.positive+')'));
    if(j.postgres) lines.push(process.env.AICAFE_TEST_POSTGRES_URL
      ? '  - PostgreSQL passed — '+j.postgres.join(', ') : '  - PostgreSQL evidence is checked separately in the deterministic job.');
  }
  lines.push('','Historical audit replay (previous observations only)');
  for (const x of Object.values(require('./outcome-history.json'))) if(x.pr) lines.push('- #'+x.pr+' '+x.kind+' — '+evaluate(x));
  lines.push('',scope.product?'Production evidence pending deployment.':'Development checks only. No live business improvement claimed.');
  report(lines.join('\n'));
}
module.exports={bodies,editorial,discover,verify,evaluate,cleanReview,findingCommit,report,inventory};
if(require.main===module) main(process.argv.slice(2)).catch(e=>{console.error(e.message);process.exitCode=1;});
