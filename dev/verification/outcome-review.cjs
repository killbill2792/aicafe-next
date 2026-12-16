// Read-only GitHub gate. No API token is given to PR test commands.
const {execFileSync} = require('node:child_process');
const {cleanReview,editorial,findingCommit} = require('./outcomes.cjs');
const {setTimeout: sleep} = require('node:timers/promises');
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'});
function equivalent(old,head,base) {
  const delta=revision=>git('diff','--no-renames','--raw','--no-abbrev','-z',base+'...'+revision);
  // Require the same file modes and before/after blobs, including the reviewed
  // outcome plan. A missing commit or a changed patch needs a fresh review.
  try { return delta(old)===delta(head) && !!delta(head); } catch {return false;}
}
async function check() {
  const {GITHUB_REPOSITORY:repo, OUTCOME_PR:pr, OUTCOME_HEAD:head}=process.env;
  if (!/^\d+$/.test(pr) || !/^[a-f0-9]{40}$/.test(head)) throw Error('Invalid pull request context');
  const get = route => JSON.parse(execFileSync('gh',['api','--paginate','--slurp','repos/'+repo+'/'+route+'?per_page=100'],
    {encoding:'utf8',maxBuffer:32*1024*1024})).flat();
  const pull=require(process.env.GITHUB_EVENT_PATH).pull_request;
  const body=pull.body || '';
  const files=get('pulls/'+pr+'/files');
  if(files.length===pull.changed_files && editorial(files,body) && !git('diff','--summary',pull.base.sha+'...'+head)) {
    console.log('Existing editorial-only change with explicit exemption.'); return;
  }
  const prior=body.match(/^Unchanged reviewed patch: ([a-f0-9]{40}) .{16,}$/m)?.[1];
  for (let attempt=0; attempt<17; attempt++) {
    const reviews=get('pulls/'+pr+'/reviews'), findings=get('pulls/'+pr+'/comments');
    const comments=get('issues/'+pr+'/comments');
    const approved=sha=>cleanReview(comments,sha,reviews,findings);
    if (approved(head)) { console.log('Independent Codex receipt for '+head); return; }
    if (reviews.some(r=>r.commit_id===head && (r.state==='CHANGES_REQUESTED' || r.user.id===199175422))
      || findings.some(f=>findingCommit(f)===head && f.user.id===199175422)) break;
    if (prior && prior!==head && approved(prior) && equivalent(prior,head,pull.base.sha)) {
      console.log('Identical reviewed Git delta at '+prior); return;
    }
    if (attempt<16) await sleep(30000);
  }
  throw Error('A clean independent Codex review for '+head+' is missing. Resolve findings, request review on the current head and rerun this check.');
}
check().catch(e=>{console.error(e.message);process.exitCode=1;});
