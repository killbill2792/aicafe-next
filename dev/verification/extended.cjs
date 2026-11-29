const fs=require('node:fs');
const path=require('node:path');
const cp=require('node:child_process');
const crypto=require('node:crypto');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const lock=require('./tools.lock.json');
const formalTools=require('./formal.cjs');
const docs=['AGENTS.md','ARCHITECTURE.md','DEVELOPMENT.md','README.md','docs/approved-research.md','dev/verification/README.md','dev/verification/SCOPE.md','dev/verification/feature-map.json','dev/verification/CORRECTIONS.md','dev/verification/HOSTS.md'];
function create(cache,modules){
  const dir=path.join(cache,'upstream'), brain=path.join(dir,'gbrain'), gstack=path.join(dir,'gstack'), plugins=path.join(dir,'cursor-plugins');
  const brainHome=path.join(cache,'brain-home'), blank=path.join(cache,'workspace'), evidence=path.join(cache,'evidence');
  const clean={};
  for(const k of ['PATH','Path','SystemRoot','WINDIR','COMSPEC','PATHEXT','TMP','TEMP','TMPDIR','LANG','LC_ALL','TERM','SHELL','CI','SSL_CERT_FILE','SSL_CERT_DIR','HTTPS_PROXY','HTTP_PROXY','NO_PROXY','AICAFE_ARCH_BASE'])if(process.env[k])clean[k]=process.env[k];
  Object.assign(clean,{HOME:blank,USERPROFILE:blank,AICAFE_DEV_CACHE:cache,XDG_CONFIG_HOME:path.join(blank,'config'),XDG_DATA_HOME:path.join(blank,'data'),GBRAIN_HOME:brainHome,GSTACK_STATE_ROOT:path.join(cache,'gstack-state'),PLAYWRIGHT_BROWSERS_PATH:path.join(cache,'browsers'),NODE_PATH:modules,DO_NOT_TRACK:'1',NO_COLOR:'1',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:path.join(blank,'gitconfig'),GIT_TERMINAL_PROMPT:'0'});
  for(const d of [dir,blank,evidence])fs.mkdirSync(d,{recursive:true,mode:0o700});
  fs.writeFileSync(clean.GIT_CONFIG_GLOBAL,'');
  function call(cmd,args,cwd=blank,print=true){
    const x=cp.spawnSync(cmd,args,{cwd,env:clean,encoding:'utf8',input:'',maxBuffer:16*1024*1024});
    if(print){if(x.stdout)process.stdout.write(x.stdout);if(x.stderr)process.stderr.write(x.stderr);}
    if(x.error)throw x.error;if(x.status!==0)throw Error(cmd+' '+args[0]+' failed ('+x.status+'): '+(print?'see output':x.stderr?.slice(-2000)));
    return x.stdout;
  }
  function git(args,cwd=root,print=false){return call('git',args,cwd,print).trim();}
  function checkoutReady(name,where){
    try{return fs.existsSync(path.join(where,'.git'))&&git(['rev-parse','HEAD'],where)===lock[name].commit&&!git(['status','--porcelain','--untracked-files=all'],where);}catch{return false;}
  }
  function pinnedCheckout(name,where){
    const spec=lock[name];if(checkoutReady(name,where))return;
    const temp=fs.mkdtempSync(path.join(dir,name+'-'));
    try{
      git(['init','-q'],temp);git(['remote','add','origin',spec.repository],temp);
      git(['fetch','--depth=1','origin',spec.commit],temp,true);git(['-c','advice.detachedHead=false','checkout','--detach','FETCH_HEAD'],temp,true);
      assert.equal(git(['rev-parse','HEAD'],temp),spec.commit);
      // These exact directories are kit-owned upstream clones, never the application checkout.
      fs.rmSync(where,{recursive:true,force:true});fs.renameSync(temp,where);
    }finally{fs.rmSync(temp,{recursive:true,force:true});}
  }
  function bun(args,cwd=blank,print=true){return call(path.join(cache,'bin','bun'),['--no-env-file','--config='+path.join(blank,'bunfig.toml'),...args],cwd,print);}
  fs.writeFileSync(path.join(blank,'bunfig.toml'),'');
  function gbrain(args,print=true){return call(brain,args,blank,print);}
  function pstackSkill(name){return path.join(plugins,'pstack','skills',name,'SKILL.md');}
  function gstackCheck(){return bun([path.join(gstack,'bin','gstack-checks'),'detect','--for','health'],root);}
  function pstackLog(args){if(args.length!==5)throw Error('pstack-log <phase> <decision> <why> <evidence> <result>');return call('bash',[path.join(plugins,'pstack','skills','show-me-your-work','scripts','log.sh'),path.join(evidence,'decisions.tsv'),...args]);}
  function sync(){
    const files=docs.map(p=>[p,git(['show','HEAD:'+p])]);
    const sha=git(['rev-parse','HEAD']);
    const fingerprint=crypto.createHash('sha256').update('index-v2:'+lock.gbrain.version+JSON.stringify(files)).digest('hex');
    const stamp=path.join(brainHome,'aicafe-index');
    if(fs.existsSync(stamp)&&fs.readFileSync(stamp,'utf8')===fingerprint&&fs.existsSync(path.join(brainHome,'.gbrain','brain.pglite'))){
      try{const rows=JSON.parse(gbrain(['search','native capability preservation','--json'],false));if(Array.isArray(rows)&&rows.some(r=>/ARCHITECTURE|AGENTS/i.test(r.title||''))){console.log('GBrain index current '+sha);return;}}catch(e){console.log('Rebuild derived GBrain index: '+e.message);}
    }
    // Only this checkout's derived cache is rebuilt, not a user brain. No worktree/customer data or credentials.
    fs.rmSync(brainHome,{recursive:true,force:true});fs.mkdirSync(brainHome,{recursive:true});
    const corpus=path.join(blank,'corpus');fs.rmSync(corpus,{recursive:true,force:true});fs.mkdirSync(corpus,{recursive:true});
    for(const [p,content] of files){const dest=path.join(corpus,'engineering-'+p.replace(/\//g,'-').replace(/\.json$/,'.md'));fs.writeFileSync(dest,'# '+p+'\n\n'+content+'\n');}
    const initialized=JSON.parse(gbrain(['init','--pglite','--no-embedding','--json'],false));
    assert.equal(initialized.engine,'pglite');assert.equal(initialized.embedding_check.skipped,'no_embedding');
    gbrain(['config','set','maintenance.auto','false']);
    gbrain(['config','set','memory.auto_writeback','off']);
    gbrain(['transcripts','archive','off']);
    const imported=JSON.parse(gbrain(['import',corpus,'--no-embed','--json'],false));
    assert.equal(imported.errors,0);assert.equal(imported.imported,files.length,'All allowlisted docs must be indexed');
    console.log('GBrain imported '+imported.imported+' docs; '+imported.chunks+' chunks');
    fs.writeFileSync(stamp,fingerprint);console.log('GBrain indexed '+files.length+' committed engineering documents at '+sha);
  }
  function search(query){
    if(!query)throw Error('brain-search requires query');
    sync();const result=gbrain(['search',query,'--json'],false);
    const rows=JSON.parse(result);
    if(!Array.isArray(rows))throw Error('Unexpected GBrain response');
    const compact=JSON.stringify(rows.map(x=>({source:x.title,slug:x.slug,text:x.chunk_text})),null,2);
    console.log(compact);return compact;
  }
  async function setup(){
    const asset=lock.gbrain.assets[process.platform+'-'+process.arch];
    if(!asset)throw Error('GBrain release binary not available on this host; full kit supported on Linux x64 and Apple Silicon macOS; on Windows use WSL2 Linux x64');
    const bunBin=await formalTools.setupBun(cache);
    const bunVersion=call(bunBin,['--version'],blank,false).trim();
    if(bunVersion!==lock.bun)throw Error('Install Bun '+lock.bun+' from official distribution; found '+bunVersion);
    if(!fs.existsSync(brain)||crypto.createHash('sha256').update(fs.readFileSync(brain)).digest('hex')!==asset.sha256){
      const response=await fetch(lock.gbrain.base+asset.name,{signal:AbortSignal.timeout(180000)});
      if(!response.ok)throw Error('GBrain download HTTP '+response.status);
      const bytes=Buffer.from(await response.arrayBuffer());assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'),asset.sha256);
      fs.writeFileSync(brain,bytes,{mode:0o700});
    }
    console.log('GBrain verified binary '+asset.sha256);gbrain(['--version']);
    pinnedCheckout('gstack',gstack);pinnedCheckout('pstack',plugins);
    // No upstream global plugin installer, hooks, model delegation, or auto-ship.
    // The actual pinned skills and executable helpers are loaded directly from their source trees.
    console.log('GStack '+lock.gstack.commit+'; PStack '+lock.pstack.commit);
    call(process.execPath,[path.join(modules,'playwright','cli.js'),'install','chromium']);
    sync();gstackCheck();
    await formalTools.create(cache,modules,clean,plugins).setup();
    console.log('PStack skills: '+pstackSkill('principle-fix-root-causes')+'; '+pstackSkill('tdd')+'; '+pstackSkill('create-verification-skill')+'; '+pstackSkill('benchmark-checklist'));
    console.log('GStack skills: '+path.join(gstack,'review','SKILL.md')+'; '+path.join(gstack,'health','SKILL.md')+'; '+path.join(gstack,'design-review','SKILL.md'));
    console.log('Apple HIG: '+lock.hig.urls.join(' | '));
  }
  function gstackVerify(){
    const gate=path.join(gstack,'bin','gstack-verify-gate');
    const declaration=fs.readFileSync(path.join(root,'CLAUDE.md'),'utf8').match(/^<!-- gstack:verify: (.*?) -->$/m)?.[1];
    assert.equal(declaration,'node dev/verification/kit.cjs check','Only canonical reviewed command is trusted');
    call('bash',[gate,'--trust'],root);const outcome=call('bash',[gate],root);assert.match(outcome,/declared check passed/);
  }
  function verify(){
    const q='native capability preservation';
    const raw=docs.map(p=>git(['show','HEAD:'+p])).join('\n');
    const started=performance.now(),result=search(q),elapsed=Math.round(performance.now()-started);
    assert.match(result,/AGENTS|ARCHITECTURE|DEVELOPMENT/i,'GBrain must retrieve a relevant source');
    const tok=require(path.join(modules,'js-tiktoken')).getEncoding('o200k_base');const size=x=>tok.encode(x,[],[]).length;
    console.log('GBRAIN RETRIEVAL source corpus tokens='+size(raw)+' result tokens='+size(result)+' elapsed_ms='+elapsed+' (not equivalent to a targeted Git read)');
    const checks=gstackCheck();assert.match(checks,/DIMENSION .*node dev\/verification\/kit\.cjs check/);
    gstackVerify();
    for(const name of ['health','review','design-review'])assert.match(fs.readFileSync(path.join(gstack,name,'SKILL.md'),'utf8'),/^---/);
    for(const name of ['principle-fix-root-causes','tdd','benchmark-checklist','create-verification-skill','maintain-verification-skill','correct','statechart'])assert.match(fs.readFileSync(pstackSkill(name),'utf8'),/^---/);
    pstackLog(['verify','Use upstream decision ledger','root-cause verification','tool smoke','PASS']);
    const ledger=fs.readFileSync(path.join(evidence,'decisions.tsv'),'utf8');assert.match(ledger,/tool smoke\tPASS/);
    // Exercise actual upstream PStack statechart parser without inventing a product formal model.
    const parser=path.join(plugins,'pstack','skills','statechart','scripts','frontends','value.ts');
    bun(['-e','import {parseValue} from '+JSON.stringify(parser)+'; if(parseValue("TRUE")!==true) throw Error("statechart parse failure"); console.log("PStack statechart parser PASS")']);
    console.log('GStack detector and actual verification gate, PStack upstream executable checks PASS');
  }
  function skill(group,name){
    const allowed=group==='gstack'?['health','review','design-review','qa-only','build-check']:['correct','principle-fix-root-causes','tdd','create-verification-skill','maintain-verification-skill','benchmark-checklist','architect','show-me-your-work','statechart','create-formal-verification-skill'];
    if(!allowed.includes(name))throw Error('Skill not in approved single-agent development set');
    const p=group==='gstack'?path.join(gstack,name,'SKILL.md'):pstackSkill(name);
    console.log(fs.readFileSync(p,'utf8'));
  }
  function formal(){return formalTools.create(cache,modules,clean,plugins);}
  async function ready(){
    const asset=lock.gbrain.assets[process.platform+'-'+process.arch];if(!asset||!fs.existsSync(brain)||await formalTools.hash(brain)!==asset.sha256)return false;
    if(!checkoutReady('gstack',gstack)||!checkoutReady('pstack',plugins))return false;
    if(!await formalTools.bunReady(cache)||!await formal().ready())return false;
    const chrome=call(process.execPath,['-e','console.log(require("playwright").chromium.executablePath())'],blank,false).trim();
    if(!fs.existsSync(chrome))return false;
    // Check the actual default headless executable as well as full Chromium used by Bombadil.
    const ok=call(process.execPath,['-e','(async()=>{const b=await require("playwright").chromium.launch({headless:true});await b.close();console.log("ready")})().catch(e=>{console.error(e.message);process.exitCode=1})'],blank,false).trim();
    return ok==='ready';
  }
  return {ready,setup,verify,sync,search,gstackCheck,gstackVerify,pstackLog,skill,call,clean,evidence,formal};
}
module.exports={create};
