const assert=require('node:assert/strict');
const {getEncoding}=require('js-tiktoken');
const tokenizer=getEncoding('o200k_base');
const cp=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const bin=process.argv[2];
const root=path.resolve(__dirname,'../..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'aicafe-rtk-'));
const emptyConfig=path.join(tmp,'empty-git-config');
fs.writeFileSync(emptyConfig,'');
const env={...process.env,RTK_TELEMETRY_DISABLED:'1',RTK_TEE:'0',NO_COLOR:'1',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:emptyConfig};
function capture(cmd,args,cwd){const start=performance.now();const r=cp.spawnSync(cmd,args,{cwd,env,encoding:'utf8',maxBuffer:4*1024*1024});if(r.error)throw r.error;return{status:r.status,output:r.stdout+r.stderr,ms:Math.round(performance.now()-start)};}
function git(args){const r=capture('git',args,tmp);assert.equal(r.status,0,r.output);}
const rows=[];
function pair(label,rawCmd,rawArgs,compactArgs,cwd,expected,marker){
  for(let trial=1;trial<=5;trial++){
  let raw,compact;
  if(trial%2){raw=capture(rawCmd,rawArgs,cwd);compact=capture(bin,compactArgs,cwd);}
  else{compact=capture(bin,compactArgs,cwd);raw=capture(rawCmd,rawArgs,cwd);}
  assert.equal(raw.status,expected,raw.output);
  const eligible=compactArgs[0]==='git';
  if(eligible)assert.equal(compact.status,raw.status,compact.output);
  if(marker){assert.ok(raw.output.includes(marker),'raw diagnostic missing');if(eligible)assert.ok(compact.output.includes(marker),'compact diagnostic missing');}
  const rawBytes=Buffer.byteLength(raw.output),compactBytes=Buffer.byteLength(compact.output);
  // Actual tokenizer counts for output text, not model usage or billing.
  const rawEst=tokenizer.encode(raw.output,[],[]).length,compactEst=tokenizer.encode(compact.output,[],[]).length;
  rows.push({label,trial,eligible,exitMatches:raw.status===compact.status,rawBytes,compactBytes,rawTokens:rawEst,compactTokens:compactEst,savingsPct:Math.round((1-compactEst/Math.max(1,rawEst))*1000)/10,rawExit:raw.status,compactExit:compact.status,compactMarker:marker?compact.output.includes(marker):null,rawMs:raw.ms,compactMs:compact.ms});
  }
}
try{
  git(['init','-q']);git(['config','user.email','fixture@example.invalid']);git(['config','user.name','Fixture']);
  for(let i=0;i<24;i++)fs.writeFileSync(path.join(tmp,'module-'+i+'.txt'),'old line\n'.repeat(12));
  git(['add','--','module-*.txt']);git(['commit','-qm','synthetic baseline']);
  for(let i=0;i<24;i++)fs.appendFileSync(path.join(tmp,'module-'+i+'.txt'),'new line\n'.repeat(12));
  pair('repo recent log','git',['log','-10'],['git','log','-10'],root,0);
  pair('synthetic dirty status','git',['status'],['git','status'],tmp,0,'module-0.txt');
  pair('synthetic multi-file diff','git',['diff'],['git','diff'],tmp,0,'new line');
  const passing=path.join(tmp,'passing.cjs'),failing=path.join(tmp,'failing.cjs');
  fs.writeFileSync(passing,"const test=require('node:test');for(let i=0;i<40;i++)test('passing '+i,()=>{});");
  fs.writeFileSync(failing,"const test=require('node:test');const assert=require('node:assert/strict');for(let i=0;i<40;i++)test('passing '+i,()=>{});test('diagnostic test',()=>assert.fail('CAFE_DIAGNOSTIC_SENTINEL'));");
  pair('passing Node tests',process.execPath,['--test',passing],['test',process.execPath,'--test',passing],tmp,0);
  pair('failing Node tests',process.execPath,['--test',failing],['test',process.execPath,'--test',failing],tmp,1,'CAFE_DIAGNOSTIC_SENTINEL');
  console.log(JSON.stringify({version:capture(bin,['--version'],tmp).output.trim(),method:'js-tiktoken 1.0.21 o200k_base, actual output token counts, not model billing; five alternating paired runs',rows},null,2));
  const median=a=>[...a].sort((a,b)=>a-b)[Math.floor(a.length/2)];
  const trials=Array.from({length:5},(_,i)=>rows.filter(r=>r.eligible&&r.trial===i+1).reduce((a,r)=>[a[0]+r.rawTokens,a[1]+r.compactTokens],[0,0]));
  const total=[median(trials.map(x=>x[0])),median(trials.map(x=>x[1]))];
  console.log('ELIGIBLE GIT TOKENS '+total[0]+' -> '+total[1]+' ('+(100*(1-total[1]/total[0])).toFixed(1)+'% median reduction across 5 pairs); totals '+JSON.stringify(trials));
  if(rows.some(r=>!r.exitMatches||r.compactMarker===false))console.log('RAW REQUIRED: exit status or important diagnostic was lost. Test wrappers remain rejected; raw commands are canonical.');
}finally{fs.rmSync(tmp,{recursive:true,force:true});}
