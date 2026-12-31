// Development-only diff gate. No product runtime policy or provider-specific deny list.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process');
const MAP='dev/verification/feature-map.json',POLICY='dev/verification/architecture-authorities.json',DECISIONS='dev/verification/architecture-decisions.json';
const blocks=new Set(['presentation','application','ai','integration','business']);
const {source,frameworkEntrypoint,packageConfigEntries,scopeRoles,SCOPE,kitCompiler}=require('./architecture-paths.cjs');
const ts=require(kitCompiler());
const hash=v=>crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');
const stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
const canonical=v=>JSON.stringify(stable(v));
const json=(files,p,fallback)=>files.has(p)?JSON.parse(files.get(p)):fallback;
const rawValue=v=>Buffer.isBuffer(v)?{binarySha256:crypto.createHash('sha256').update(v).digest('hex')}:v?.kind==='executable'?{kind:v.kind,content:rawValue(v.content)}:v?.kind==='symlink'?{kind:v.kind,target:rawValue(v.target)}:v;
const contentValue=v=>Buffer.isBuffer(v)?{binarySha256:crypto.createHash('sha256').update(v).digest('hex')}:typeof v==='string'?v.replace(/\r\n/g,'\n'):v?.kind==='executable'?{kind:v.kind,content:contentValue(v.content)}:v;
// Treat configuration as a candidate outside explicit development/test paths. This includes
// declarative IaC and service definitions, not only the currently selected platforms.
const configuration=p=>/\.(?:jsonc?|ya?ml|toml|tf(?:vars)?|hcl|bicep|cue|nomad|ini|conf|cfg|properties|xml|sql|service|socket|timer|container|network|volume|nix)$/i.test(p)||/(?:^|\/)(?:Dockerfile(?:\.[^/]+)?|Containerfile(?:\.[^/]+)?|Procfile(?:\.[^/]+)?|Makefile|Caddyfile|\.env(?:\.[^/]+)?|\.terraform\.lock\.hcl)$/i.test(p);
// Named families improve diagnostics only: lack of a recognized extension is not an exemption.
const runtimeManifest=p=>/(?:^|\/)(?:requirements(?:[-_.][^/]*)?\.txt|Pipfile(?:\.lock)?|poetry\.lock|uv\.lock|pdm\.lock|pyproject\.toml|setup\.(?:py|cfg)|go\.(?:mod|sum|work|work\.sum)|Cargo\.(?:toml|lock)|Gemfile(?:\.lock)?|composer\.(?:json|lock)|pom\.xml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|mix\.(?:exs|lock)|Package\.(?:swift|resolved)|[^/]+\.(?:csproj|fsproj|vbproj))$/i.test(p);
const otherSource=p=>/\.(?:pyw?|go|rs|rb|php|java|kt|kts|scala|swift|cs|fs|exs?|erl|hrl|clj[cs]?|sh|bash|zsh|ps1|bat|cmd|c|cc|cpp|h|hpp|lua|pl|r|dart|wasm)$/i.test(p);
function git(root,args,encoding='utf8'){return cp.execFileSync('git',args,{cwd:root,encoding,maxBuffer:64*1024*1024});}
// Preserve binary bytes and Git entry kinds. Never follow a worktree symlink or execute candidate files.
function fileValue(bytes){const decoded=bytes.toString('utf8');return Buffer.from(decoded,'utf8').equals(bytes)?decoded:bytes;}
function gitList(root,args){const value=fileValue(git(root,args,null));if(typeof value!=='string')throw Error('Git contains a non-UTF-8 path; cannot safely inventory portable repository names');return value.split('\0').filter(Boolean);}
function filesAt(root,ref){
  const files=new Map(),entries=new Map(),cache=new Map();
  let names,unstaged=new Set(),filemode=false;
  if(ref){
    for(const entry of gitList(root,['ls-tree','-r','-z',ref])){
      const tab=entry.indexOf('\t'),p=entry.slice(tab+1),[mode,type,oid]=entry.slice(0,tab).split(' ');
      entries.set(p,{mode,type,oid});
    }
    names=[...entries.keys()];
  }else{
    for(const entry of gitList(root,['ls-files','--stage','-z'])){
      const tab=entry.indexOf('\t'),[mode,oid,stage]=entry.slice(0,tab).split(' ');
      if(stage==='0')entries.set(entry.slice(tab+1),{mode,oid});
    }
    names=[...new Set(gitList(root,['ls-files','--cached','--others','--exclude-standard','-z']))];
    unstaged=new Set(gitList(root,['diff','--no-ext-diff','--ignore-submodules=none','--name-only','-z','--']));
    try{filemode=git(root,['config','--bool','core.filemode']).trim()==='true';}catch{}
  }
  function read(p){
    if(cache.has(p))return cache.get(p);
    const entry=entries.get(p);let value;
    if(ref||(entry&&!unstaged.has(p))){
      if(!entry)return undefined;
      if(entry.type==='commit'||entry.mode==='160000')value={kind:'gitlink',oid:entry.oid};
      else{
        const data=git(root,['cat-file','blob',entry.oid],null);
        value=entry.mode==='120000'?{kind:'symlink',target:fileValue(data)}:entry.mode==='100755'?{kind:'executable',content:fileValue(data)}:fileValue(data);
      }
    }else{
      const abs=path.join(root,p);let stat;
      try{stat=fs.lstatSync(abs);}catch(e){if(e.code!=='ENOENT')throw e;if(entry?.mode==='160000')value={kind:'gitlink',oid:entry.oid};cache.set(p,value);return value;}
      if(stat.isSymbolicLink())value={kind:'symlink',target:fileValue(fs.readlinkSync(abs,{encoding:'buffer'}))};
      else if(entry?.mode==='160000'){
        const oid=fs.existsSync(path.join(abs,'.git'))?git(abs,['rev-parse','HEAD']).trim():entry.oid;
        value={kind:'gitlink',oid};
      }else if(stat.isFile()){
        const content=fileValue(fs.readFileSync(abs));
        const executable=filemode?Boolean(stat.mode&0o111):entry?.mode==='100755';
        value=executable?{kind:'executable',content}:content;
      }else value={kind:'non-regular'};
    }
    cache.set(p,value);return value;
  }
  // Complete Git inventory. No filenames, extensions, roles or launcher syntax exclude artifacts.
  for(const p of names){const value=read(p);if(value!==undefined)files.set(p,value);}
  return files;
}

function owner(map,p){const matches=(map.features||[]).filter(f=>(f.paths||[]).includes(p)||(f.roots||[]).some(r=>p.startsWith(r)));return matches.length===1?matches[0].block:'unowned';}
const printer=ts.createPrinter({removeComments:true});
function print(n,ast){return printer.printNode(ts.EmitHint.Unspecified,n,ast).trim();}
function moduleName(s){if(s.startsWith('.')||s.startsWith('/')||s.startsWith('@/'))return null;return s;}
function inventory(files,roles=scopeRoles(json(files,SCOPE,{schema:1,nonRuntime:[]}),files.keys()).roles,authorityFallback={capabilities:[]}){
  const rows=new Map(), map=json(files,MAP,{features:[],connections:[],publicInterfaces:[],excludedPaths:[]}), excluded=new Set(map.excludedPaths||[]);
  const options=files.has('tsconfig.json')?ts.parseConfigFileTextToJson('tsconfig.json',files.get('tsconfig.json')).config?.compilerOptions||{}:{};
  const virtualRoot=path.resolve('/__aicafe_architecture_snapshot__');
  const converted=ts.convertCompilerOptionsFromJson(options,virtualRoot).options;
  const rel=p=>path.relative(virtualRoot,p).split(path.sep).join('/');
  const resolver={fileExists:p=>files.has(rel(p)),readFile:p=>files.get(rel(p)),directoryExists:p=>{const prefix=rel(p);return !prefix||[...files.keys()].some(x=>x.startsWith(prefix+'/'));},getCurrentDirectory:()=>virtualRoot,realpath:p=>p};
  function add(id,location,value){const prior=rows.get(id)||{locations:new Set(),occurrences:[]};prior.locations.add(location);prior.occurrences.push(canonical([location,value]));rows.set(id,prior);}
  for(const f of map.features||[]){add('ownership:'+f.id,MAP,{block:f.block,roots:[...(f.roots||[])].sort(),paths:[...(f.paths||[])].sort()});}
  add('excluded-source',MAP,[...excluded].sort());
  for(const c of map.connections||[])add('contract:'+c.from+'->'+c.to,MAP,c);
  for(const p of map.publicInterfaces||[])add('public-interface:'+p,p,{owner:owner(map,p),source:files.has(p)?contentValue(files.get(p)):null});
  // Native authority declarations are development metadata; a new authority must itself be reviewed.
  const authorities=json(files,POLICY,authorityFallback);
  for(const a of authorities.capabilities||[])add('authority:'+a.id,POLICY,a);
  for(const [p,value] of files){
    // The ledger validates its own append-only schema and exact coverage; hashing itself would be circular.
    if(p===DECISIONS)continue;
    add('artifact:'+p,p,rawValue(value));
    // Explicit scope claims affect only semantic diagnostics, never artifact coverage.
    if(roles.has(p)||[MAP,POLICY,SCOPE].includes(p))continue;
    // Excluded legacy code cannot silently change, even when its inventory status is unchanged.
    if(excluded.has(p)){add('excluded-artifact:'+p,p,contentValue(value));continue;}
    if(typeof value!=='string'){
      add('runtime-artifact:'+p,p,contentValue(value));
      // Executable JavaScript still needs AST inspection; nonregular and binary artifacts have no AST.
      if(value?.kind!=='executable'||typeof value.content!=='string')continue;
    }
    const text=typeof value==='string'?value:value.content;
    const entrypoint=frameworkEntrypoint(p);if(entrypoint)add('framework-entrypoint:'+p,p,{entrypoint,owner:owner(map,p)});
    if(/(?:^|\/)package\.json$/.test(p)){
      const m=JSON.parse(text);for(const section of ['dependencies','optionalDependencies','peerDependencies'])for(const [name,version] of Object.entries(m[section]||{}))add('runtime-dependency:'+p+':'+name,p,{section,version});
      for(const [name,command] of Object.entries(m.scripts||{}))add('package-command:'+p+':'+name,p,command);
      for(const {key,value,known} of packageConfigEntries(m))add((known?'package-runtime-config:':'package-config-candidate:')+p+':'+key,p,value);
      continue;
    }
    if(/(?:^|\/)package-lock\.json$/.test(p)){
      const m=JSON.parse(text);const runtime=Object.entries(m.packages||{}).filter(([k,v])=>k&&!v.dev).map(([k,v])=>[k,{version:v.version,resolved:v.resolved,integrity:v.integrity,dependencies:v.dependencies,optionalDependencies:v.optionalDependencies,peerDependencies:v.peerDependencies,link:v.link}]);
      if(runtime.length)add('runtime-lock:'+p,p,runtime.sort(([a],[b])=>a.localeCompare(b)));
      continue;
    }
    if(/(?:^|\/)(?:pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/.test(p)){add('lock-review:'+p,p,text);continue;}
    if(runtimeManifest(p)){add('runtime-manifest:'+p,p,contentValue(text));continue;}
    if(configuration(p)){add('service-or-data-config:'+p,p,contentValue(text));continue;}
    if(p==='ARCHITECTURE.md'||(/^(?:README\.md|docs\/.*\.md)$/.test(p)&&/\b(?:protocol|wire|contract|service|origin|transport|adapter|provider|session|scheduling|delegation|ownership|source of truth|infrastructure|boundary|capabilit(?:y|ies))\b/i.test(text))){
      add('architecture-proposal:'+p,p,text.replace(/\r\n/g,'\n'));continue;
    }
    if(!source.test(p)){
      // Unknown product artifacts receive a conservative review candidate, regardless of language, name or extension.
      // No arbitrary deny list of technology choices and no execution or interpretation of foreign code.
      add((otherSource(p)?'runtime-source:':'unclassified-artifact:')+p,p,{owner:owner(map,p),content:contentValue(text)});continue;
    }
    const block=owner(map,p),ast=ts.createSourceFile(p,text,ts.ScriptTarget.Latest,true);
    if(/(?:^|\/)route\.[cm]?[jt]sx?$/.test(p))add('endpoint:'+p,p,ast.statements.filter(n=>ts.isExportDeclaration(n)||n.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword)).map(n=>print(n,ast)));
    if(block!=='presentation'&&ast.statements.some(n=>ts.isExpressionStatement(n)&&ts.isStringLiteral(n.expression)&&n.expression.text==='use client'))add('client-surface:'+p,p,block);
    function inspect(spec){
      if(!spec||!ts.isStringLiteralLike(spec)){add('computed-import:'+p,p,spec?print(spec,ast):'missing');return;}
      const s=spec.text,resolved=ts.resolveModuleName(s,path.join(virtualRoot,p),{moduleResolution:ts.ModuleResolutionKind.Node10,allowJs:true,...converted},resolver).resolvedModule?.resolvedFileName;
      const target=resolved?rel(resolved):null;
      if(target&&files.has(target)){
        const targetBlock=owner(map,target);
        if(targetBlock!==block)add('cross-block-use:'+block+'->'+target,p,{targetBlock,target,contractUse:print(spec.parent||spec,ast)});
      }else{const mod=moduleName(s);if(mod)add('external-interface:'+block+':'+mod,p,mod);}
    }
    function walk(n){
      if(ts.isImportDeclaration(n)||ts.isExportDeclaration(n)){if(n.moduleSpecifier)inspect(n.moduleSpecifier);}
      else if(ts.isImportEqualsDeclaration(n)&&ts.isExternalModuleReference(n.moduleReference))inspect(n.moduleReference.expression);
      else if(ts.isImportTypeNode(n)&&ts.isLiteralTypeNode(n.argument))inspect(n.argument.literal);
      if(ts.isPropertyAccessExpression(n)||ts.isElementAccessExpression(n)){
        const target=print(n.expression,ast);
        if(target==='process.env'||target==='import.meta.env'){
          const key=ts.isPropertyAccessExpression(n)?n.name.text:ts.isStringLiteralLike(n.argumentExpression)?n.argumentExpression.text:'computed:'+print(n.argumentExpression,ast);
          add('runtime-env:'+block+':'+key,p,key);
        }else if(print(n,ast)==='process.env'||print(n,ast)==='import.meta.env'){
          if(!n.parent||!((ts.isPropertyAccessExpression(n.parent)||ts.isElementAccessExpression(n.parent))&&n.parent.expression===n))add('runtime-env:'+block+':object',p,n.parent?print(n.parent,ast):'object');
        }
      }
      if(ts.isCallExpression(n)||ts.isNewExpression(n)){
        const callee=print(n.expression,ast),name=callee.split('.').pop();
        if(ts.isCallExpression(n)&&(n.expression.kind===ts.SyntaxKind.ImportKeyword||callee==='require'))inspect(n.arguments[0]);
        // Candidate detection is deliberately protocol-agnostic. Review determines actual ownership and necessity.
        if(/^(?:fetch|authorizedFetch|request|connect|listen|WebSocket|EventSource|URL|Request|createClient|createServer|createTransport)$/i.test(name)||/^(?:fetch|request|connect|listen|subscribe|publish|send|query|execute|rpc)$/i.test(name)&&callee.includes('.'))add('transport:'+p,p,print(n,ast));
        if(/^(?:create|save|persist|store|upsert|insert|delete|update|schedule|enqueue|dispatch|delegate|resume|cancel|recover|sync|write|set|register|start|stop).*(?:session|turn|message|schedule|job|queue|memory|delegat|auth|credential|transcript|agent|run|task|workflow)/i.test(name)||/^(?:insert|upsert|update|delete|setItem|schedule|enqueue|delegate)$/i.test(name))add('native-capability-candidate:'+p,p,print(n,ast));
      }
      if(ts.isStringLiteralLike(n)&&(/^(?:application|text|multipart)\/[a-z0-9.+-]+(?:;.*)?$/i.test(n.text)||/^wss?:\/\//i.test(n.text)))add('wire-format:'+p,p,n.text);
      ts.forEachChild(n,walk);
    }walk(ast);
  }
  return new Map([...rows].map(([id,v])=>[id,{digest:hash(v.occurrences.sort()),locations:[...v.locations].sort()}]));
}
function diff(before,after){
  // The initial policy is a projection of the already-approved architecture, not a new product authority.
  const current=scopeRoles(json(after,SCOPE,{schema:1,nonRuntime:[]}),after.keys()).roles;
  // Initial migration only: classify the existing baseline with the exact reviewed declarations.
  // Never inject scope bytes into the baseline; the added scope file and all edits still have raw coverage.
  const prior=before.has(SCOPE)?scopeRoles(json(before,SCOPE,{}),before.keys()).roles:new Map([...current].filter(([p])=>before.has(p)));
  const a=inventory(before,prior,json(after,POLICY,{capabilities:[]})),b=inventory(after,current),changes=[];
  for(const id of [...new Set([...a.keys(),...b.keys()])].sort()){
    const x=a.get(id),y=b.get(id);if(x?.digest===y?.digest)continue;
    changes.push({id,before:x?.digest??null,after:y?.digest??null,locations:[...new Set([...(x?.locations||[]),...(y?.locations||[])])].sort(),nonMaterialEligible:mayBeNonMaterial(id)});
  }return changes;
}
function checkAuthorities(files){
  const errors=[], policy=json(files,POLICY,{capabilities:[]}),seen=new Set();
  if(policy.schema!==1||!Array.isArray(policy.capabilities)||!policy.capabilities.length)return ['Invalid or missing architecture authority inventory'];
  for(const a of policy.capabilities){
    if(typeof a.id!=='string'||!a.id.trim()||!blocks.has(a.owner)||typeof a.authority!=='string'||!a.authority.trim()||typeof a.reference!=='string'||!a.reference.startsWith('ARCHITECTURE.md'))errors.push('Invalid native capability authority: '+a.id);
    const id=String(a.id).trim().toLowerCase();if(seen.has(id))errors.push('Duplicate native capability authority: '+a.id);seen.add(id);
  }return errors;
}
// A coarse artifact signal is a request for classification, not a finding of material change.
const conservativeKinds=new Set(['artifact','unclassified-artifact','runtime-artifact','runtime-source','service-or-data-config','framework-entrypoint','architecture-proposal','package-command','lock-review','package-config-candidate']);
const mayBeNonMaterial=id=>conservativeKinds.has(id.split(':',1)[0]);
function verify(before,after,exists=()=>true){
  const changes=diff(before,after),scope=scopeRoles(json(after,SCOPE,null),after.keys()),errors=[...checkAuthorities(after),...scope.errors],current=json(after,DECISIONS,{schema:1,decisions:[]}),previous=json(before,DECISIONS,{schema:1,decisions:[]});
  if(!after.has(DECISIONS)||current?.schema!==1||previous?.schema!==1||!Array.isArray(current.decisions)||!Array.isArray(previous.decisions)||Object.keys(current).some(k=>!['schema','decisions'].includes(k)))return {changes,errors:[...errors,'Invalid architecture decision schema']};
  const old=new Map(previous.decisions.map(d=>[d.id,d])),seen=new Set(),covered=new Set(),actual=new Map(changes.map(c=>[c.id,c])),authorities=new Set(json(after,POLICY,{capabilities:[]}).capabilities.map(c=>c.id));
  const nonempty=x=>typeof x==='string'&&x.trim().length>0;
  for(const d of current.decisions){
    if(!nonempty(d.id)||seen.has(d.id)){errors.push('Duplicate or missing architectural decision ID');continue;}seen.add(d.id);
    if(old.has(d.id)){if(canonical(old.get(d.id))!==canonical(d))errors.push('Historical architecture decision is immutable: '+d.id);continue;}
    let valid=true;const fail=msg=>{valid=false;errors.push(d.id+': '+msg);};
    const disposition=d.disposition??'material';
    if(!['material','non-material'].includes(disposition))fail('Unknown architecture disposition');
    if(!nonempty(d.title))fail('Missing title');
    if(!blocks.has(d.owner)&&!(disposition==='non-material'&&d.owner==='development'))fail('Unknown owning block');
    if(disposition==='non-material'){
      if(!nonempty(d.rationale))fail('Missing rationale: explain why no runtime dependency, authority, service, protocol or public contract changes');
    }else{
      for(const k of ['necessity','ownership','replacementImpact','authorization'])if(!nonempty(d[k]))fail('Missing '+k);
      if(!Array.isArray(d.capabilities)||!d.capabilities.length||d.capabilities.some(id=>!authorities.has(id)))fail('Identify affected native capability authorities');
      if(!Array.isArray(d.nativeAlternatives)||!d.nativeAlternatives.length||d.nativeAlternatives.some(a=>!nonempty(a.name)||!nonempty(a.result)||!/^https:\/\//.test(a.reference||'')))fail('Provide native alternatives with primary HTTPS references and observed comparison');
    }
    if(!Array.isArray(d.evidence)||!d.evidence.length||d.evidence.some(e=>!nonempty(e.path)||e.path.startsWith('/')||e.path.split('/').includes('..')||e.path===DECISIONS||!exists(e.path)||!nonempty(e.observation)))fail('Provide existing repository evidence paths and specific observations');
    if(!Array.isArray(d.changes)||!d.changes.length){fail('No exact change inventory');continue;}
    for(const c of d.changes){const a=actual.get(c.id);if(!a||a.before!==c.before||a.after!==c.after)fail('Stale or unrelated change: '+c.id);if(covered.has(c.id))fail('Change already assigned: '+c.id);if(disposition==='non-material'&&typeof c.id==='string'&&!mayBeNonMaterial(c.id))fail('Material architecture evidence required for '+c.id);}
    if(new Set(d.changes.map(c=>c.id)).size!==d.changes.length)fail('Duplicate change within decision');
    if(valid)for(const c of d.changes)covered.add(c.id);
  }
  for(const id of old.keys())if(!seen.has(id))errors.push('Historical architecture decision removed: '+id);
  for(const c of changes)if(!covered.has(c.id))errors.push('Unreviewed architectural change '+c.id+' ['+c.locations.join(', ')+']; record exact '+(c.nonMaterialEligible?'material or non-material disposition':'material decision')+' in '+DECISIONS);
  return {changes,errors};
}
function baseRef(root,explicit){
  const ref=explicit||process.env.AICAFE_ARCH_BASE||'origin/main';
  if(ref.startsWith('-'))throw Error('Invalid architecture base');
  try{return git(root,['merge-base','HEAD',ref]).trim();}catch{throw Error('Cannot resolve architecture baseline '+ref+'; fetch main or use --base <trusted ref>');}
}
function main(){
  const root=git(process.cwd(),['rev-parse','--show-toplevel']).trim(),args=process.argv.slice(2);
  const opt=k=>{const i=args.indexOf(k);return i<0?undefined:args[i+1];};
  const base=baseRef(root,opt('--base')),before=filesAt(root,base),after=filesAt(root);
  const available=new Set(git(root,['ls-files','--cached','--others','--exclude-standard','-z']).split('\0').filter(Boolean));
  const result=verify(before,after,p=>available.has(p)&&fs.existsSync(path.join(root,p))&&fs.lstatSync(path.join(root,p)).isFile());
  console.log('Architecture baseline '+base+'; '+result.changes.length+' architecture review candidate(s)');
  if(args.includes('--inventory')){console.log(JSON.stringify(result.changes,null,2));return;}
  for(const error of result.errors)console.error(error);
  if(result.errors.length)process.exitCode=1;else console.log('Architecture evidence gate PASS; apply the risk-proportional review rule in AGENTS.md.');
}
if(require.main===module){try{main();}catch(e){console.error(e.message);process.exitCode=1;}}
module.exports={filesAt,inventory,diff,verify,checkAuthorities,baseRef};
