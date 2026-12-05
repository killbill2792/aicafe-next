const fs=require('node:fs');
const path=require('node:path');
const cp=require('node:child_process');
const crypto=require('node:crypto');
const assert=require('node:assert/strict');
const {pipeline}=require('node:stream/promises');
const {Readable}=require('node:stream');
const lock=require('./tools.lock.json');
const platform=process.platform+'-'+process.arch;
async function hash(file){const h=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(file))h.update(chunk);return h.digest('hex');}
async function download(url,dest,sha){
  if(fs.existsSync(dest)&&await hash(dest)===sha)return;
  fs.mkdirSync(path.dirname(dest),{recursive:true,mode:0o700});
  const tmp=dest+'.partial-'+process.pid,label=new URL(url).origin+new URL(url).pathname;
  const transient=e=>e instanceof TypeError||['ECONNRESET','ECONNREFUSED','ETIMEDOUT','EAI_AGAIN','UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT','ABORT_ERR'].includes(e.code||e.cause?.code)||e.name==='TimeoutError'||e.name==='AbortError';
  for(let attempt=1;attempt<=3;attempt++){
    try{
      console.log('Download pinned artifact '+label+' (attempt '+attempt+'/3)');
      let response;
      try{response=await fetch(url,{signal:AbortSignal.timeout(600000)});}catch(e){if(transient(e)){e.retryable=true;}throw e;}
      if(!response.ok||!response.body){const e=Error('HTTP '+response.status);e.retryable=[408,429,500,502,503,504].includes(response.status);await response.body?.cancel();throw e;}
      try{await pipeline(Readable.fromWeb(response.body),fs.createWriteStream(tmp,{mode:0o600}));}catch(e){if(transient(e))e.retryable=true;throw e;}
      // A checksum mismatch is never retried or accepted.
      assert.equal(await hash(tmp),sha,'Integrity mismatch: '+label);
      fs.renameSync(tmp,dest);return;
    }catch(e){
      const detail=e.message+(e.cause?.code?' ('+e.cause.code+')':'');
      if(!e.retryable||attempt===3)throw Error('Pinned artifact '+label+': '+detail,{cause:e});
      console.warn('Retry pinned artifact '+label+': '+detail);
      await new Promise(resolve=>setTimeout(resolve,250*attempt));
    }finally{fs.rmSync(tmp,{force:true});}
  }
}

function run(cmd,args,options={}){
  const r=cp.spawnSync(cmd,args,{encoding:'utf8',maxBuffer:32*1024*1024,input:'',...options});
  if(r.error)throw r.error;
  return {status:r.status,output:(r.stdout||'')+(r.stderr||'')};
}
function must(cmd,args,opts={}){const r=run(cmd,args,opts);if(r.status!==0)throw Error(cmd+' '+args[0]+' failed ('+r.status+')\n'+r.output);return r.output;}
// Use the pinned Node runtime's native streaming Zstandard decoder on Linux.
// Older hosts retain the existing tar/zstd prerequisite; no host package install.
async function extractLeanArchive(archive,dest){
  const {createZstdDecompress}=require('node:zlib');
  if(process.platform!=='linux'||typeof createZstdDecompress!=='function'){
    must('tar',['-xf',archive,'-C',dest]);return;
  }
  const tar=cp.spawn('tar',['--ignore-zeros','-xf','-','-C',dest],{stdio:['pipe','ignore','inherit']});
  const closed=new Promise((resolve,reject)=>{
    tar.once('error',reject);
    tar.once('close',(code,signal)=>code===0?resolve():reject(Error('Lean tar extraction failed (exit='+code+', signal='+signal+')')));
  });
  try{
    await Promise.all([pipeline(fs.createReadStream(archive),createZstdDecompress(),tar.stdin),closed]);
  }catch(error){
    tar.kill();await closed.catch(()=>{});throw error;
  }
}
async function bunReady(cache){const bin=path.join(cache,'bin','bun'),stamp=bin+'.sha256';return fs.existsSync(bin)&&fs.existsSync(stamp)&&fs.readFileSync(stamp,'utf8')===await hash(bin)&&must(bin,['--version']).trim()===lock.bun;}
async function setupBun(cache){
  const bin=path.join(cache,'bin','bun');const a=lock.bunAssets.assets[platform];
  if(!a)throw Error('No pinned Bun for '+platform);
  const stamp=bin+'.sha256';
  try{if(await bunReady(cache))return bin;}catch(e){console.log('Repair cached Bun: '+e.message);}
  const archive=path.join(cache,'downloads',a.name);await download(lock.bunAssets.base+a.name,archive,a.sha256);
  const temp=fs.mkdtempSync(path.join(cache,'bun-'));
  try{must('python3',['-m','zipfile','-e',archive,temp]);const source=path.join(temp,a.name.replace(/\.zip$/,''),'bun');fs.mkdirSync(path.dirname(bin),{recursive:true});fs.copyFileSync(source,bin);fs.chmodSync(bin,0o700);assert.equal(must(bin,['--version']).trim(),lock.bun);fs.writeFileSync(stamp,await hash(bin));}finally{fs.rmSync(temp,{recursive:true,force:true});}
  return bin;
}
function create(cache,modules,clean,plugins){
  const downloads=path.join(cache,'downloads'),formal=path.join(cache,'formal'),jar=path.join(formal,'tla2tools.jar'),bombadil=path.join(cache,'bin','bombadil'),lean=path.join(formal,'lean-'+lock.lean.version+(process.platform==='darwin'?'-darwin_aarch64':'-linux')),bun=path.join(cache,'bin','bun');
  const statechart=path.join(plugins,'pstack','skills','statechart','scripts','statechart.ts');
  function formalEnv(){return {...clean,TLA2TOOLS:jar,LEAN_SYSROOT:lean,PATH:path.join(lean,'bin')+path.delimiter+clean.PATH};}
  function leanReady(){
    const l=lock.lean.assets[platform],stamp=path.join(lean,'.aicafe-archive-sha256');
    if(!l||!fs.existsSync(stamp)||fs.readFileSync(stamp,'utf8')!==l.sha256)return false;
    for(const p of ['bin/lean','bin/lake','lib/lean/Init.olean'])if(!fs.existsSync(path.join(lean,p)))return false;
    const proof=path.join(formal,'ready.lean');fs.writeFileSync(proof,'theorem readiness : True := trivial\n');
    return /4\.34\.1/.test(must(path.join(lean,'bin','lean'),['--version'],{env:formalEnv()}))&&run(path.join(lean,'bin','lean'),[proof],{env:formalEnv()}).status===0;
  }
  async function ready(){
    const b=lock.bombadil.assets[platform];return !!b&&fs.existsSync(bombadil)&&await hash(bombadil)===b.sha256&&fs.existsSync(jar)&&await hash(jar)===lock.tla.sha256&&leanReady()&&run('java',['-version'],{env:clean}).status===0;
  }
  async function setup(){
    fs.mkdirSync(formal,{recursive:true,mode:0o700});
    const b=lock.bombadil.assets[platform],l=lock.lean.assets[platform];if(!b||!l)throw Error('Formal/browser fuzz assets unavailable: '+platform);
    await download(lock.bombadil.base+b.name,bombadil,b.sha256);fs.chmodSync(bombadil,0o700);
    await download(lock.tla.url,jar,lock.tla.sha256);
    console.log(must(bombadil,['--version'],{env:clean}).trim());
    console.log(must('java',['-version'],{env:clean}).trim());
    const stamp=path.join(lean,'.aicafe-archive-sha256');
    let leanOk=false;try{leanOk=leanReady();}catch(e){console.log('Repair cached Lean: '+e.message);}
    if(!leanOk){
      const archive=path.join(downloads,l.name);await download(lock.lean.base+l.name,archive,l.sha256);
      fs.rmSync(lean,{recursive:true,force:true});
      await extractLeanArchive(archive,formal);
      assert.ok(fs.existsSync(path.join(lean,'bin','lean')),'Lean archive directory missing');fs.writeFileSync(stamp,l.sha256);
      fs.rmSync(archive,{force:true});
    }
    assert.match(must(path.join(lean,'bin','lean'),['--version'],{env:formalEnv()}),/4\.34\.1/);
    console.log('TLC '+lock.tla.version+' and Lean '+lock.lean.version+' installed; actual proof smoke follows');
  }
  function chart(args,cwd=path.resolve(__dirname,'../..')){
    const x=run(bun,['--no-env-file','--config='+path.join(cache,'workspace','bunfig.toml'),statechart,...args],{cwd,env:formalEnv()});
    process.stdout.write(x.output);return x;
  }
  function smoke(){
    const scratch=fs.mkdtempSync(path.join(formal,'proof-')),out=path.join(cache,'evidence','formal-'+Date.now());fs.mkdirSync(out,{recursive:true});
    try{
      const good=path.join(scratch,'Evidence.tla'),bad=path.join(scratch,'Stale.tla'),cfg='INIT Init\nNEXT Next\nINVARIANT Safe\n';
      const model=(name,guard)=>'---- MODULE '+name+' ----\nEXTENDS Naturals\nVARIABLES head, checked, approved, merged\nvars == <<head, checked, approved, merged>>\nInit == /\\ head = 1 /\\ checked = 0 /\\ approved = 0 /\\ merged = FALSE\nCheck == /\\ ~merged /\\ checked\' = head /\\ UNCHANGED <<head, approved, merged>>\nReview == /\\ ~merged /\\ approved\' = head /\\ UNCHANGED <<head, checked, merged>>\nChange == /\\ ~merged /\\ head = 1 /\\ head\' = 2 /\\ UNCHANGED <<checked, approved, merged>>\nMerge == /\\ ~merged /\\ '+guard+' /\\ merged\' = TRUE /\\ UNCHANGED <<head, checked, approved>>\nDone == UNCHANGED vars\nNext == Check \\/ Review \\/ Change \\/ Merge \\/ Done\nSafe == merged => (checked = head /\\ approved = head)\n====\n';
      fs.writeFileSync(good,model('Evidence','checked = head /\\ approved = head'));
      fs.writeFileSync(bad,model('Stale','checked # 0 /\\ approved # 0'));
      for(const p of [good,bad])fs.writeFileSync(p.replace(/\.tla$/,'.cfg'),cfg);
      const fail=chart([bad,'--out',path.join(out,'stale')],scratch);assert.equal(fail.status,1,'Stale evidence must produce a real invariant violation');assert.match(fail.output,/Safe|invariant|break/i);
      const pass=chart([good,'--out',path.join(out,'current')],scratch);assert.equal(pass.status,0,'Corrected exact-head invariant must pass');
      const theorem=path.join(scratch,'Evidence.lean');fs.writeFileSync(theorem,'theorem exactHead (h c a : Nat) (hc : c = h) (ha : a = h) : c = a := hc.trans ha.symm\n');
      const proof=chart([theorem,'exactHead','--out',path.join(out,'lean')],scratch);assert.equal(proof.status,0,'PStack Lean proof audit must pass');
      for(const p of ['stale','current','lean'])assert.ok(fs.readdirSync(path.join(out,p)).some(x=>x.endsWith('.md')||x.endsWith('.mmd')),'Statechart evidence missing '+p);
      console.log('PStack statechart: stale evidence rejected; corrected TLA+ model and Lean proof PASS. Development-only model, not a product proof. '+out);
    }finally{fs.rmSync(scratch,{recursive:true,force:true});}
  }
  function fuzz(url,spec,trace){
    const {loopback}=require('./loopback.cjs');loopback(url);
    const chrome=must(process.execPath,['-e','console.log(require("playwright").chromium.executablePath())'],{env:clean}).trim();
    assert.ok(fs.existsSync(chrome),'Pinned Playwright Chromium missing: '+chrome);
    const x=run(bombadil,['browser','test','--headless','--time-limit','8s','--exit-on-violation','--output-path',trace,url,spec],{env:{...clean,CHROME:chrome}});
    process.stdout.write(x.output);return x;
  }
  return {ready,setup,chart,smoke,fuzz,bombadil,formalEnv};
}
module.exports={create,setupBun,bunReady,download,hash,extractLeanArchive};
