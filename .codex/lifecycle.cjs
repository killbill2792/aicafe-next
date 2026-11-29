const fs=require('node:fs');
const path=require('node:path');
const cp=require('node:child_process');
const crypto=require('node:crypto');
const {canReuse}=require('../dev/verification/gate-policy.cjs');
const root=path.resolve(__dirname,'..'),kit=path.join(root,'dev/verification/kit.cjs');
function invoke(command,args){
  const x=cp.spawnSync(command,args,{cwd:root,encoding:'utf8',maxBuffer:32*1024*1024,input:''});
  if(x.error)throw x.error;
  return {ok:x.status===0,out:x.stdout||'',err:x.stderr||''};
}
function git(args){const x=invoke('git',args);if(!x.ok)throw Error(x.err);return x.out;}
function task(args){return invoke(process.execPath,[kit,...args]);}
function fingerprint(){
  const h=crypto.createHash('sha256').update(git(['rev-parse','HEAD'])).update(git(['diff','HEAD','--binary','--no-ext-diff']));
  for(const p of git(['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean).sort()){
    const abs=path.join(root,p);const st=fs.lstatSync(abs);
    h.update(p+'\0');if(st.isFile())h.update(fs.readFileSync(abs));else if(st.isSymbolicLink())h.update(fs.readlinkSync(abs));
  }
  return h.digest('hex');
}
function output(value){process.stdout.write(JSON.stringify(value)+'\n');}
function main(){
  const input=JSON.parse(fs.readFileSync(0,'utf8')||'{}'),mode=process.argv[2];
  // Do not read/store transcript, user prompt, assistant messages, or credentials.
  const cacheResult=task(['cache-path']);if(!cacheResult.ok)throw Error(cacheResult.err);
  const cache=cacheResult.out.trim(),state=path.join(cache,'lifecycle');
  fs.mkdirSync(state,{recursive:true,mode:0o700});
  const receipt=path.join(state,'verified-tree');
  if(mode==='start'){
    const initialized=task(['bootstrap']);
    if(!initialized.ok){output({systemMessage:'AI Cafe setup failed: '+initialized.err.slice(-1800)});return;}
    const context=task(['context']);if(!context.ok)throw Error(context.err);
    const portable=initialized.out.includes('Portable development subset initialized');
    const skills=(portable?'AI Cafe development: portable subset initialized; use WSL2 Linux x64 or existing CI for full upstream tools. ':'AI Cafe development: full project setup complete. ')+'Use applicable original PStack correct / maintain-verification-skill / statechart and GStack review, plus RTK, GBrain, UI/UX Pro Max, local Playwright and Bombadil via the discovered aicafe-development skill. No subagents.';
    output({hookSpecificOutput:{hookEventName:'SessionStart',additionalContext:skills+'\n'+context.out.slice(0,6000)}});return;
  }
  if(mode!=='stop')throw Error('Unknown lifecycle mode');
  const current=fingerprint();
  if(fs.existsSync(receipt)&&canReuse(JSON.parse(fs.readFileSync(receipt,'utf8')),current)){output({});return;}
  const result=task(['finish']);
  if(result.ok&&fingerprint()===current){fs.writeFileSync(receipt,JSON.stringify({fingerprint:current,passed:true}));output({});return;}
  const reason='AI Cafe deterministic verification failed or tree changed during verification. Fix root cause using PStack correct and rerun checks. '+(result.err+'\n'+result.out).slice(-2200);
  if(input.stop_hook_active)output({systemMessage:reason+'; no green receipt recorded.'});
  else output({decision:'block',reason});
}
try{main();}catch(e){output({systemMessage:'AI Cafe lifecycle error: '+e.message});process.exitCode=1;}
