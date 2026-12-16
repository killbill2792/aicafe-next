const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const cp=require('node:child_process');
const root=path.resolve(__dirname,'../..');
const hash=crypto.createHash('sha256').update(root).digest('hex').slice(0,16);
const cache=process.env.AICAFE_DEV_CACHE || path.join(os.homedir(),'.cache','aicafe-dev',hash);
if(!path.isAbsolute(cache))throw Error('Development cache path must be absolute');
const lock=require('./tools.lock.json');
const compiler=path.join(cache,'compiler');
const modules=path.join(compiler,'node_modules');
const bin=path.join(cache,'bin',process.platform==='win32'?'rtk.exe':'rtk');
const design=path.join(cache,'design');
const extended=()=>require('./extended.cjs').create(cache,modules);
const env={...process.env,NODE_PATH:modules,RTK_TELEMETRY_DISABLED:'1',RTK_TEE:'0',RTK_TRACKING:'0',PLAYWRIGHT_BROWSERS_PATH:path.join(cache,'browsers'),XDG_DATA_HOME:path.join(cache,'data'),XDG_CONFIG_HOME:path.join(cache,'config')};
function run(cmd,args,opts={}) {
  const r=cp.spawnSync(cmd,args,{cwd:root,env,stdio:'inherit',...opts});
  if(r.error) throw r.error;
  if(r.status!==0) throw new Error(cmd+' failed: '+(r.status??r.signal));
}
function get(cmd,args,cwd=root) {return cp.execFileSync(cmd,args,{cwd,env,encoding:'utf8'}).trim();}
function digest(file) {return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
function setupFingerprint(){return crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname,'package-lock.json'))).update(fs.readFileSync(path.join(__dirname,'tools.lock.json'))).update(fs.readFileSync(__filename)).update(fs.readFileSync(path.join(__dirname,'extended.cjs'))).update(fs.readFileSync(path.join(__dirname,'formal.cjs'))).digest('hex');}
function compilerReady(){
  const manifest=require('./package-lock.json');
  const stamp=path.join(compiler,'VERIFIED');
  if(!fs.existsSync(stamp)||fs.readFileSync(stamp,'utf8')!==digest(path.join(__dirname,'package-lock.json')))return false;
  for(const [name,entry] of Object.entries(manifest.packages)){
    if(!name||entry.optional)continue;
    const pkg=path.join(compiler,name,'package.json');
    if(!fs.existsSync(pkg)||JSON.parse(fs.readFileSync(pkg,'utf8')).version!==entry.version)return false;
  }
  return true;
}
function rtkReady(){
  const stamp=bin+'.sha256';
  return fs.existsSync(bin)&&fs.existsSync(stamp)&&fs.readFileSync(stamp,'utf8')===digest(bin)&&get(bin,['--version']).split(/\s+/).includes(lock.rtk.version);
}
function designReady(){
  return lock.design.files.every(({name,sha})=>{const p=path.join(design,name);return fs.existsSync(p)&&blobHash(fs.readFileSync(p))===sha;});
}
async function bootstrap(portable=false){
  if(portable||!lock.gbrain.assets[process.platform+'-'+process.arch]){
    await setup(false,true);console.log('Portable development subset initialized; full upstream tools require supported Linux x64 or Apple Silicon macOS (Windows: WSL2)');return;
  }
  const stamp=path.join(cache,'FULL-SETUP');
  let ready=false;
  try{
    ready=fs.existsSync(stamp)&&fs.readFileSync(stamp,'utf8')===setupFingerprint()&&compilerReady()&&rtkReady()&&designReady()&&await extended().ready();
  }catch(e){console.log('Cached tool validation failed: '+e.message);}
  if(!ready){console.log('Initialize or repair required development artifacts');await setup(false,false);}
  else {doctor();extended().sync();console.log('Reused initialized development environment after complete artifact validation');}
}
async function setup(coreOnly,portableOnly) {
  if(Number(process.versions.node.split('.')[0])<22) throw new Error('Use Node 22 or newer');
  fs.mkdirSync(compiler,{recursive:true,mode:0o700});
  const lockfile=path.join(__dirname,'package-lock.json');
  const stamp=path.join(compiler,'VERIFIED');
  const expected=digest(lockfile);
  let compilerOk=false;try{compilerOk=compilerReady();}catch(e){console.log('Compiler cache invalid: '+e.message);}
  if(!compilerOk){
    fs.rmSync(stamp,{force:true});
    for(const f of ['package.json','package-lock.json'])fs.copyFileSync(path.join(__dirname,f),path.join(compiler,f));
    run(process.platform==='win32'?'npm.cmd':'npm',['ci','--ignore-scripts','--no-audit','--no-fund'],{cwd:compiler,shell:process.platform==='win32'});
    fs.writeFileSync(stamp,expected);
  }
  if(!coreOnly){
    if(lock.rtk.archives[process.platform+'-'+process.arch]){let ok=false;try{ok=rtkReady();}catch{}if(!ok)await installRtk();}
    else console.log('RTK unsupported on this platform; use raw Git and record exception');
    if(!designReady())await installDesign();
    designSearch(['keyboard focus','--domain','ux']);
    if(!portableOnly){await extended().setup();fs.writeFileSync(path.join(cache,'FULL-SETUP'),setupFingerprint());}
  }
  doctor();
}
function doctor() {
  console.log('Git '+get('git',['--version'])+'; Node '+process.version+'; '+process.platform+'/'+process.arch);
  const v=require(path.join(modules,'typescript','package.json')).version;
  if(v!==require('./package.json').dependencies.typescript)throw new Error('Compiler version mismatch; rerun setup');
  console.log('Compiler '+v+'; cache '+cache);
  console.log('RTK: '+(fs.existsSync(bin)?get(bin,['--version']):'not installed (required for eligible reads; core CI/unsupported host exception)'));
  console.log('Design guidance: '+(fs.existsSync(path.join(design,'scripts','search.py'))?'installed (search + guidance)':'not installed (use design command)'));
}
async function installRtk() {
  const a=lock.rtk.archives[process.platform+'-'+process.arch];
  if(!a)throw new Error('Pinned RTK archive unsupported on this host; core kit and raw commands still work');
  fs.mkdirSync(cache,{recursive:true,mode:0o700});
  const tmp=fs.mkdtempSync(path.join(cache,'rtk-'));
  try{
    const response=await fetch(lock.rtk.base+a.name,{signal:AbortSignal.timeout(120000)});
    if(!response.ok)throw new Error('Release download HTTP '+response.status);
    const archive=path.join(tmp,a.name);
    fs.writeFileSync(archive,Buffer.from(await response.arrayBuffer()));
    if(digest(archive)!==a.sha256)throw new Error('RTK archive checksum mismatch');
    // Use the already-required Python stdlib for ZIP; GNU tar treats Windows drive letters as remote paths.
    let entry;
    if(a.name.endsWith('.zip')){
      const [cmd,prefix]=pythonCommand();
      const script='import sys,zipfile,re,pathlib; z=zipfile.ZipFile(sys.argv[1]); e=next((n for n in z.namelist() if re.fullmatch(r"(?:\\./)?rtk(?:-oss)?(?:\\.exe)?",n)),None); assert e, "RTK binary missing"; pathlib.Path(sys.argv[2],e).write_bytes(z.read(e)); print(e)';
      entry=get(cmd,[...prefix,'-c',script,archive,tmp]);
    }else{
      entry=get('tar',['-tf',archive]).split(/\r?\n/).find(x=>/^(\.\/)?rtk(?:-oss)?(?:\.exe)?$/.test(x));
      if(!entry)throw new Error('Pinned archive does not contain expected rtk binary');
      run('tar',['-xf',archive,'-C',tmp,entry]);
    }
    const source=path.join(tmp,entry);
    if(!fs.lstatSync(source).isFile())throw new Error('Expected a regular binary');
    fs.mkdirSync(path.dirname(bin),{recursive:true});
    fs.copyFileSync(source,bin);fs.chmodSync(bin,0o700);
    const version=get(bin,['--version']);
    if(!version.split(/\s+/).includes(lock.rtk.version))throw new Error('RTK version mismatch: '+version);
    fs.writeFileSync(bin+'.sha256',digest(bin));
    console.log('Verified archive SHA256 '+a.sha256+'; '+version);
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
}
function pythonCommand(){
  for(const [cmd,args] of (process.platform==='win32'?[['py',['-3']],['python',[]]]:[['python3',[]],['python',[]]])){
    const r=cp.spawnSync(cmd,[...args,'--version'],{encoding:'utf8',env});
    if(r.status===0&&/Python 3\./.test(r.stdout+r.stderr))return [cmd,args];
  }
  throw new Error('UI design search needs Python 3 (standard library only)');
}
function blobHash(bytes){return crypto.createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');}
async function installDesign(){
  fs.mkdirSync(cache,{recursive:true,mode:0o700});
  const ref=lock.design.commit;
  const base='https://raw.githubusercontent.com/nextlevelbuilder/ui-ux-pro-max-skill/'+ref+'/';
  const temp=fs.mkdtempSync(path.join(cache,'design-'));
  try{
    for(const {name,sha} of lock.design.files){
      const p=name==='LICENSE'?name:lock.design.path+'/'+name;
      const dest=path.join(temp,name),cached=path.join(design,name);
      let bytes;
      if(fs.existsSync(cached)&&blobHash(fs.readFileSync(cached))===sha)bytes=fs.readFileSync(cached);
      else{
        const res=await fetch(base+p,{signal:AbortSignal.timeout(60000)});
        if(!res.ok)throw new Error('Design source HTTP '+res.status+': '+p);
        bytes=Buffer.from(await res.arrayBuffer());
      }
      if(blobHash(bytes)!==sha)throw new Error('Design blob integrity mismatch: '+name);
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.writeFileSync(dest,bytes,{mode:0o600});
    }
    fs.writeFileSync(path.join(temp,'REVISION'),ref+'\n');
    fs.rmSync(design,{recursive:true,force:true});fs.renameSync(temp,design);
    console.log('UI/UX Pro Max installed: '+design+'; '+ref+'; '+lock.design.files.length+' verified files');
  }finally{fs.rmSync(temp,{recursive:true,force:true});}
}
function designSearch(args){
  if(!fs.existsSync(path.join(design,'scripts','search.py')))throw new Error('Run kit setup or design first');
  const [cmd,prefix]=pythonCommand();
  run(cmd,[...prefix,path.join(design,'scripts','search.py'),...args],{env:{...env,PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1'}});
}
function context() {
  const map=require('./feature-map.json');
  console.log('AI Cafe | '+get('git',['rev-parse','--short','HEAD'])+' | '+(get('git',['status','--porcelain'])?'dirty checkout':'clean checkout'));
  console.log('Authority: AGENTS.md, DEVELOPMENT.md (mandatory development), ARCHITECTURE.md (product); docs/approved-research.md. Read relevant sections, not historical transfer inventory.');
  for(const f of map.features)console.log(f.id+' | '+f.block+' | '+f.status+' | '+(f.journey||'')+' | '+[...f.paths,...(f.roots||[])].join(', ')+' | '+f.evidence);
  console.log('Workflow: impact [base] and original goal -> setup -> brain-search -> gstack-check -> applicable original skills -> check -> local browser evidence for UI -> review <base-ref>; record PR handoff. No subagents.');
}
function review(ref) {
  if(!ref||ref.startsWith('-'))throw new Error('Usage: kit review <base-ref>');
  const base=get('git',['merge-base','HEAD',ref]);
  console.log('Review base '+base+'; head '+get('git',['rev-parse','HEAD']));
  run('git',['diff','--stat',base,'HEAD']);
  run('git',['diff','--name-status',base,'HEAD']);
  console.log('Full semantic review: git diff '+base+' HEAD (target files as needed).');
  console.log('Examine new dependencies, ownership, execution/auth boundaries, native capability preservation, SQL timeouts/gates, tool/output limits and actual evidence. Do not use word matches as verdicts.');
  const names=get('git',['diff','--name-only',base,'HEAD']).split('\n');
  for(const p of names.filter(x=>/(^|\/)(package\.json|[^/]*lock\.[^/]+|[^/]*\.sql|[^/]*\.ya?ml)$/.test(x)))console.log('Contract/dependency/config review: '+p);
}
async function main(){
  const [command,...args]=process.argv.slice(2);
  switch(command){
    case 'setup':await setup(args.includes('--core'),args.includes('--portable'));break;
    case 'bootstrap':await bootstrap(args.includes('--portable'));break;
    case 'start':await bootstrap(args.includes('--portable'));context();break;
    case 'finish':run(process.execPath,[__filename,'check']);break;
    case 'cache-path':console.log(cache);break;
    case 'formal-smoke':extended().formal().smoke();break;
    case 'statechart':{const result=extended().formal().chart(args);process.exitCode=result.status??1;break;}
    case 'bombadil-smoke':run(process.execPath,[path.join(__dirname,'bombadil-smoke.cjs'),path.join(cache,'bin','bombadil'),get(process.execPath,['-e','console.log(require("playwright").chromium.executablePath())']),fs.mkdtempSync(path.join(cache,'evidence','bombadil-'))]);break;
    case 'bombadil':{const [url,spec]=args;if(!spec)throw Error('bombadil <loopback URL> <specification>');const trace=path.join(fs.mkdtempSync(path.join(cache,'evidence','bombadil-')),'run.trace');const result=extended().formal().fuzz(url,path.resolve(spec),trace);process.exitCode=result.status??1;break;}
    case 'maintain':extended().skill('pstack','maintain-verification-skill');extended().verify();run(process.execPath,[path.join(__dirname,'browser.cjs'),'smoke',path.join(cache,'evidence','browser')]);run(process.execPath,[__filename,'check']);break;
    case 'doctor':doctor();break;
    case 'impact':run(process.execPath,[path.join(__dirname,'outcomes.cjs'),'impact',...args]);break;
    case 'architecture-audit':run(process.execPath,[path.join(__dirname,'architecture-audit.cjs'),...args]);break;
    case 'architecture-replay':run(process.execPath,[path.join(__dirname,'architecture-replay.cjs'),...args]);break;
    case 'check':doctor();run(process.execPath,[path.join(__dirname,'architecture-audit.cjs')]);run(process.execPath,[path.join(__dirname,'native.cjs')]);run(process.execPath,[path.join(__dirname,'run.cjs')]);break;
    case 'context':context();break;
    case 'brain-search':extended().search(args.join(' '));break;
    case 'brain-sync':extended().sync();break;
    case 'gstack-check':extended().gstackCheck();break;
    case 'gstack-verify':extended().gstackVerify();break;
    case 'playwright':run(process.execPath,[path.join(modules,'playwright','cli.js'),...args]);break;
    case 'skill':if(!['gstack','pstack'].includes(args[0]))throw Error('skill gstack|pstack <name>');extended().skill(args[0],args[1]);break;
    case 'pstack-log':extended().pstackLog(args);break;
    case 'verify-tools':extended().verify();run(process.execPath,[path.join(__dirname,'browser.cjs'),'smoke',path.join(cache,'evidence','browser')]);break;
    case 'browser':run(process.execPath,[path.join(__dirname,'browser.cjs'),args[0]==='smoke'?'smoke':'inspect',path.join(cache,'evidence','browser'),args[0]]);break;
    case 'review':review(args[0]);break;
    case 'install-rtk':await installRtk();break;
    case 'rtk':
      if(args[0]!=='git'||!['status','diff','log'].includes(args[1]))throw new Error('RTK compact output only supports git status, diff, log; use raw commands for tests/builds and everything else');
      if(!fs.existsSync(bin))throw new Error('Install RTK or use raw commands');run(bin,args);break;
    case 'benchmark':run(process.execPath,[path.join(__dirname,'benchmark.cjs'),bin]);break;
    case 'design':await installDesign();break;
    case 'design-search':designSearch(args);break;
    default:throw new Error('Commands: start | finish | bootstrap | setup | doctor | check | context | impact [base] | review <base-ref> | install-rtk | rtk <command> | benchmark | design | design-search <query> | brain-search <query> | brain-sync | gstack-check | gstack-verify | playwright <cli arguments> | skill gstack|pstack <name> | pstack-log <phase> <decision> <why> <evidence> <result> | browser smoke|<localhost URL> | architecture-audit [--base <ref>] [--inventory] | architecture-replay | verify-tools | formal-smoke | statechart <spec> | bombadil-smoke | bombadil <loopback URL> <specification> | maintain');
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
