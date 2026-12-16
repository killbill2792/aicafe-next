// Read only. No model calls, session inputs, customer data in GitHub, or schedule edits.
const {report} = require('./outcomes.cjs');
const {setTimeout: sleep}=require('node:timers/promises');
const {execFileSync}=require('node:child_process');
const hour=3600;
const empty=()=>({completed:0,failed:0,unknown:0,latency:0,start:0,input:0,cached:0,output:0});
function add(row,t) {
  if (t.status!=='completed') {
    if (['failed','cancelled'].includes(t.status)) row.failed++;
    else row.unknown++;
    return;
  }
  const cached=t.usage?.input_tokens_details?.cached_tokens;
  if (![t.created_at,t.started_at,t.completed_at,t.usage?.input_tokens,cached,t.usage?.output_tokens].every(Number.isSafeInteger)
    || t.started_at<t.created_at || t.completed_at<t.started_at || cached>t.usage.input_tokens) {
    row.unknown++; return;
  }
  row.completed++;
  row.input+=t.usage.input_tokens;
  row.cached+=cached;
  row.output+=t.usage.output_tokens;
  row.latency+=t.completed_at-t.created_at;
  row.start+=t.started_at-t.created_at;
}
function compare(groups,paused) {
  const alerts=new Set();
  let incomplete=!groups.size;
  if (paused) alerts.add('failed schedule target');
  for (const [before,after] of groups.values()) {
    if (after.failed) alerts.add('unsuccessful turns');
    if (before.failed || before.unknown || after.unknown || Math.min(before.completed,after.completed)<3) {
      incomplete=true; continue;
    }
    for (const key of ['latency','start','input','output','uncached']) {
      const mean=x=>(key==='uncached'?x.input-x.cached:x[key])/x.completed;
      if (mean(after)>mean(before)) alerts.add(key+' increased per completed turn');
    }
    if (after.completed<before.completed) incomplete=true;
  }
  return {alerts:[...alerts],incomplete};
}
async function observe(api,business,release,now) {
  // Equal adjacent windows. Exclude the newest 10 minutes for delayed accounting.
  const width=Math.min(24*hour,now-release-600);
  if (width<hour) return {incomplete:true,alerts:[]};
  let paused=0, sessions=0, records=0;
  const groups=new Map(),seen=new Set();
  for await(const s of api.sessions.list({metadata:{business_id:business},limit:100})) {
    if (++sessions>300) throw Error('scope limit');
    const m=s.metadata;
    if (m?.business_id!==business || !m.employee_id || m.acceptance || m.test
        || !['conversation','work','peer'].includes(m.kind)) continue;
    if (m.kind==='work') {
      for await (const a of api.automations.list({session_id:s.id,limit:100})) {
        if (a.type==='periodic' && a.pause_reason==='target_session_failed') paused++;
      }
    }
    // Hosted tasks have their own session and usage. Compare them separately
    // from parent conversations. Native subagent turns are already accounted for.
    const key=JSON.stringify([m.employee_id,m.kind,s.agent?.model,Boolean(m.aicafe_hosted_parent)]);
    for await (const t of api.sessions.turns.list(s.id,{order:'desc',limit:100})) {
      if (++records>5000) throw Error('scope limit');
      if (t.created_at<release-width) break;
      if (t.created_at>=release+width || t.subagent_id || seen.has(t.id)) continue;
      seen.add(t.id);
      if (!groups.has(key)) groups.set(key,[empty(),empty()]);
      const target=groups.get(key)[Number(t.created_at>=release)];
      if (t.created_at<release && t.completed_at>=release) target.unknown++;
      else add(target,t);
    }
  }
  return compare(groups,paused);
}
function vercel(statuses) {
  // A commit status confirms Vercel completion only. Never infer a production
  // promotion, tenant selection or business success from this signal.
  return statuses.find(s=>s.context==='Vercel' && s.creator?.id===35613825 && s.creator.type==='Bot');
}
// Follow the latest product boundary through later tooling and editorial
// merges. Read Git data only. Never execute a historical revision.
function productRelease(git) {
  const file='dev/verification/outcome.json';
  const revisions=git('log','--first-parent','--format=%H','HEAD','--',file).trim().split('\n').filter(Boolean);
  return revisions.find(sha=>JSON.parse(git('show',sha+':'+file)).acceptance==='production');
}
async function main() {
  const env=process.env;
  const github=env.GITHUB_ACTIONS==='true';
  let release=Number(env.OUTCOME_RELEASE_SECONDS);
  if(github) {
    if(env.GITHUB_REF!=='refs/heads/main' || env.GITHUB_REPOSITORY!=='killbill2792/aicafe-next') throw Error('untrusted ref');
    const get=route=>JSON.parse(execFileSync('gh',['api','repos/'+env.GITHUB_REPOSITORY+'/'+route],{encoding:'utf8'}));
    const product=productRelease((...args)=>execFileSync('git',args,{encoding:'utf8'}));
    let status;
    for(let i=0;i<20;i++){
      if(get('commits/main').sha!==env.GITHUB_SHA) return report('Superseded revision. Live result unknown.');
      status=vercel(get('commits/'+env.GITHUB_SHA+'/statuses?per_page=100'));
      if(status && status.state!=='pending') break;
      await sleep(15000);
    }
    if(status?.state!=='success') throw Error('deployment not confirmed');
    report('Vercel completed for '+env.GITHUB_SHA+'. This timestamp is a comparison boundary only.');
    if (!product) return report('No tracked product release yet. No change in café performance claimed.');
    if (product!==env.GITHUB_SHA) status=vercel(get('commits/'+product+'/statuses?per_page=100'));
    if (status?.state!=='success') throw Error('unconfirmed product deployment');
    release=Math.floor(Date.parse(status.updated_at)/1000);
    report('Product comparison uses '+product+' at '+status.updated_at+'.');
    if(!env.OUTCOME_READ_KEY || !env.OUTCOME_BUSINESS) {
      report('UNVERIFIED — no authorized production metrics connection. Use the trace audit runbook.');
      process.exitCode=1; return;
    }
  }
  if (!github && env.VERCEL_ENV!=='preview') throw Error('preview only');
  const business=env.OUTCOME_BUSINESS;
  if (!business || !Number.isSafeInteger(release) || release<=0) throw Error('missing scope');
  const OpenAI=require('openai').default;
  const api=new OpenAI({apiKey:github?env.OUTCOME_READ_KEY:env.OPENAI_API_KEY,maxRetries:0,timeout:20000}).beta.agents;
  const {alerts,incomplete}=await observe(api,business,release,Math.floor(Date.now()/1000));
  for(const alert of alerts) report('Review — '+alert);
  if(alerts.length || incomplete) {
    report(incomplete?'UNVERIFIED — insufficient comparable activity or incomplete accounting.':'Review flagged changes before attributing performance.');
    process.exitCode=1;
  } else report('No measured increase in sampled groups. Business success still requires evidence of the agreed task outcome.');
}
module.exports={productRelease,add,empty,compare,observe,vercel};
if(require.main===module) main().catch(()=>{report('UNVERIFIED — deployment or authorized read failed. No production success inferred.');process.exitCode=1;});
