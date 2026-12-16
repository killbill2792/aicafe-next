// Read-only GitHub gate. No API token is given to PR test commands.
const {execFileSync} = require('node:child_process');
const {cleanReview} = require('./outcomes.cjs');
const {setTimeout: sleep} = require('node:timers/promises');
async function check() {
  const {GITHUB_REPOSITORY:repo, OUTCOME_PR:pr, OUTCOME_HEAD:head}=process.env;
  if (!/^\d+$/.test(pr) || !/^[a-f0-9]{40}$/.test(head)) throw Error('Invalid pull request context');
  const get = route => JSON.parse(execFileSync('gh',['api','--paginate','--slurp','repos/'+repo+'/'+route+'?per_page=100'],
    {encoding:'utf8',maxBuffer:32*1024*1024})).flat();
  for (let attempt=0; attempt<10; attempt++) {
    const reviews=get('pulls/'+pr+'/reviews').filter(r=>r.commit_id===head);
    if (reviews.some(r=>r.state==='CHANGES_REQUESTED')) throw Error('Resolve requested changes on this revision.');
    if (cleanReview(get('issues/'+pr+'/comments'),head)) {
      console.log('Independent Codex receipt for '+head);
      return;
    }
    if (reviews.some(r=>r.user.id===199175422 && r.body?.includes('Codex Review'))) break;
    if (attempt<9) await sleep(30000);
  }
  throw Error('A clean independent Codex review for '+head+' is missing. Resolve findings, request review on the current head and rerun this check.');
}
check().catch(e=>{console.error(e.message);process.exitCode=1;});
