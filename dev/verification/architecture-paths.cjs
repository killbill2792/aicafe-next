// Shared scope for both repository-owned architecture checks. A directory name is not proof of a test.
const source=/\.(?:[cm]?[jt]s|[jt]sx)$/;
const pageExtension=/\.(?:[cm]?[jt]s|[jt]sx|mdx)$/;
function frameworkEntrypoint(p){
  if(!pageExtension.test(p))return null;
  if(/^(?:src\/)?pages\//.test(p))return 'pages-router';
  const app=/^(?:src\/)?app\/(?:.*\/)?([^/]+)\.[^.]+$/.exec(p);
  if(app&&/^(?:page|route|layout|template|default|error|global-error|loading|not-found|forbidden|unauthorized|robots|sitemap|manifest|icon|apple-icon|opengraph-image|twitter-image)$/.test(app[1]))return 'app-router:'+app[1];
  if(/^(?:src\/)?(?:middleware|proxy|instrumentation|instrumentation-client)\.[^.]+$/.test(p))return 'framework-hook';
  return null;
}
const development=p=>/^(?:dev\/verification\/|\.codex\/|\.agents\/|\.claude\/|\.cursor\/|\.historical\/)/.test(p)||['AGENTS.md','CLAUDE.md','DEVELOPMENT.md','.github/pull_request_template.md','.github/workflows/development-verification.yml'].includes(p);
// Explicit root-only test/fixture locations or named test source; never hide a framework-discovered entrypoint.
const testArtifact=p=>!frameworkEntrypoint(p)&&(/^(?:test|tests|__tests__|fixtures)\//.test(p)||/\.(?:test|spec)\.[^.]+$/.test(p));
const path=require('node:path').posix;
const developmentScript=name=>/^(?:(?:pre|post)?test(?::.*)?|(?:pre|post)?lint(?::.*)?|typecheck|verify(?::.*)?|format(?::.*)?)$/.test(name);
const packageManifest=p=>/(?:^|\/)package\.json$/.test(p);
const serviceDeclaration=p=>/(?:^|\/)(?:Dockerfile(?:\.[^/]+)?|Containerfile(?:\.[^/]+)?|Procfile(?:\.[^/]+)?|(?:docker-)?compose\.ya?ml|vercel\.json|fly\.toml|render\.ya?ml|app\.yaml|serverless\.ya?ml)$|(?:^|\/)(?:deploy|deployment|infra|infrastructure|k8s|kubernetes|ops)\/.*\.(?:ya?ml|json|toml|hcl|tf|service)$|\.(?:service|socket|timer|container)$/i.test(p);
const plain=v=>typeof v==='string'?v:typeof v?.content==='string'?v.content:null;
function words(text){
  // Static inspection only. Preserve adjoining quoted fragments (e.g. -w="worker").
  return (text.match(/(?:[^\s;&|()[\]{},'"]+|"[^"]*"|'[^']*')+/g)||[]).map(t=>t.replace(/"([^"]*)"|'([^']*)'/g,(_,d,s)=>d??s).replace(/\\/g,'/'));
}
function tokens(text){return words(text).flatMap(t=>[t,...(t.includes('=')?[t.slice(t.indexOf('=')+1)]:[])]);}
const workspaceValueFlags=new Set(['workspace','--workspace','-w','--filter','-F']);
const workspaceAllFlags=new Set(['workspaces','--workspaces','-ws']);
function workspaceSelection(args){
  const values=[];let all=false,present=false,disabled=false;
  for(let n=0;n<args.length;n++){
    const arg=args[n],eq=arg.indexOf('=');
    let flag=eq<0?arg:arg.slice(0,eq),value=eq<0?undefined:arg.slice(eq+1);
    // Normalize all supported option/value spellings at the parser boundary.
    if(!workspaceValueFlags.has(flag)&&!workspaceAllFlags.has(flag)&&/^-(?:w|F).+/.test(flag)){
      value=flag.slice(2);flag=flag.slice(0,2);
    }
    if(workspaceAllFlags.has(flag)){present=true;if(value==='false'){disabled=true;continue;}all=true;continue;}
    if(workspaceValueFlags.has(flag)){present=true;values.push(value??args[++n]??'');}
  }
  return {present,all,values,disabled:disabled&&!all&&!values.length};
}
function selectedWorkspace(selector,pkg,relative){
  if(!selector)return false;
  if(selector===pkg?.name)return true;
  const normalized=path.normalize(selector).replace(/\/$/,'');
  if(normalized===relative||relative.startsWith(normalized+'/'))return true;
  return /[*?]/.test(selector)&&(path.matchesGlob(relative,normalized)||typeof pkg?.name==='string'&&path.matchesGlob(pkg.name,selector));
}
function strings(v){return typeof v==='string'?[v]:v&&typeof v==='object'?Object.values(v).flatMap(strings):[];}
function referenceMatches(candidate,dir,token,allowDirectory){
  if(!token||token.startsWith('-')||/^[a-z]+:\/\//i.test(token))return false;
  // Resolve literal paths and directory/glob prefixes against the declaration and repo roots.
  const wild=token.search(/[*?]/),raw=(wild<0?token:token.slice(0,wild));
  if(!raw)return false;
  const roots=[path.normalize(path.join(dir,raw)),path.normalize(raw)];
  for(const p of roots){
    if(p==='.'||p==='..'||p.startsWith('../')||p.startsWith('/'))continue;
    if(candidate===p||(allowDirectory||token.includes('/')||wild>=0)&&candidate.startsWith(p.replace(/\/$/,'')+'/'))return true;
    if(wild>=0&&candidate.startsWith(p))return true;
    if(source.test(candidate)&&candidate.replace(/\.[^.]+$/,'')===p)return true;
  }
  return false;
}
// Package metadata is classified by role, not a single framework's preferred entry field.
const entryFields=new Set(['main','module','browser','exports','bin','imports','react-native','types','typings','typesVersions','unpkg','jsdelivr','source','svelte','style']);
const knownConfig=new Set([...entryFields,'name','workspaces','overrides','resolutions','packageManager','type','engines','os','cpu','libc','sideEffects','files','publishConfig','peerDependenciesMeta']);
const metadata=new Set(['version','description','private','license','author','contributors','keywords','repository','homepage','bugs','funding','scripts','dependencies','optionalDependencies','peerDependencies','devDependencies']);
function packageConfigEntries(m){return Object.entries(m).filter(([key])=>!metadata.has(key)).map(([key,value])=>({key,value,known:knownConfig.has(key)}));}
function workspaceMembers(parent,manifest,index){
  const patterns=Array.isArray(manifest.workspaces)?manifest.workspaces:manifest.workspaces?.packages;
  if(!Array.isArray(patterns))return [];
  const dir=path.dirname(parent),out=[];
  for(const p of index.keys()){
    if(p===parent)continue;
    const relative=path.relative(dir,path.dirname(p));
    if(!relative||relative==='..'||relative.startsWith('../'))continue;
    let match=false;
    for(const pattern of patterns){
      if(typeof pattern!=='string'||!pattern)continue;
      const negative=pattern.startsWith('!'),glob=path.normalize(negative?pattern.slice(1):pattern).replace(/\/$/,'');
      if(glob&&path.matchesGlob(relative,glob))match=!negative;
    }
    if(match)out.push(p);
  }
  return out;
}
// Names are merely test hints. Read the real package index first, then resolve runtime
// declarations and named workspaces. No command execution, provider rules or new dependencies.
function runtimeScope(names,read,explicit=[]){
  const all=[...new Set(names)],promoted=new Set(explicit.filter(p=>all.includes(p))),activeScripts=new Map(),manifests=new Map(),packageIndex=new Map(),seenDeclarations=new Set();
  const hints=all.filter(p=>testArtifact(p)||development(p));
  const excluded=p=>(testArtifact(p)||development(p))&&!promoted.has(p);
  function promoteReferences(text,dir,allowDirectory=false){
    const words=tokens(text);
    for(const [index,token] of words.entries()){
      const directory=allowDirectory||['cd','--prefix','--cwd','--dir','--directory','-C'].includes(words[index-1])||/^(?:--prefix|--cwd|--dir|--directory)=/.test(words[index-1]||'');
      for(const p of hints)if(referenceMatches(p,dir,token,directory))promoted.add(p);
    }
  }
  function readManifest(p){
    if(!packageIndex.has(p)){
      const text=plain(read(p));if(text!==null)packageIndex.set(p,JSON.parse(text));
    }
    return packageIndex.get(p);
  }
  // Discover even test-named workspace manifests before classifying their runtime role.
  for(const p of all)if(packageManifest(p)&&!development(p))readManifest(p);
  function activate(p){
    const m=readManifest(p);if(!m||manifests.has(p))return;
    if(testArtifact(p)||development(p))promoted.add(p);
    manifests.set(p,m);activeScripts.set(p,new Set(Object.keys(m.scripts||{}).filter(n=>!developmentScript(n))));
    // A selected runtime package is its own scope. Its ordinary local source is not a
    // fixture merely because the package directory is under a repository test root.
    if(testArtifact(p)){
      const dir=path.dirname(p);
      for(const candidate of hints){
        const local=path.relative(dir,candidate);
        if(local&&local!=='..'&&!local.startsWith('../')&&!testArtifact(local)&&!development(candidate))promoted.add(candidate);
      }
    }
  }
  function membersFor(p){
    const members=new Set(workspaceMembers(p,manifests.get(p),packageIndex));
    // A command inside one member can select a sibling in the same declared workspace.
    for(const [parent,m] of manifests){
      const siblings=workspaceMembers(parent,m,packageIndex);
      if(siblings.includes(p))for(const member of siblings)members.add(member);
    }
    return [...members];
  }
  let previous=-1,previousScripts=-1,previousPackages=-1;
  while(previous!==promoted.size||previousPackages!==manifests.size||previousScripts!==[...activeScripts.values()].reduce((n,x)=>n+x.size,0)){
    previous=promoted.size;previousPackages=manifests.size;previousScripts=[...activeScripts.values()].reduce((n,x)=>n+x.size,0);
    for(const p of all){
      if(excluded(p)||seenDeclarations.has(p)||(!packageManifest(p)&&!serviceDeclaration(p)))continue;
      seenDeclarations.add(p);
      if(packageManifest(p)){activate(p);continue;}
      const text=plain(read(p));if(text!==null)promoteReferences(text,path.dirname(p),true);
    }
    for(const [p,m] of manifests){
      const dir=path.dirname(p),active=activeScripts.get(p),members=membersFor(p);
      for(const {key,value} of packageConfigEntries(m)){
        if(key==='name'||key==='workspaces')continue;
        // Known and unfamiliar package configuration may name actual source paths;
        // dependency metadata and test scripts are handled separately.
        for(const entry of strings(value))promoteReferences(entry,dir,entryFields.has(key));
      }
      const deps={...m.dependencies,...m.optionalDependencies,...m.peerDependencies};
      for(const member of members)if(Object.hasOwn(deps,packageIndex.get(member)?.name||''))activate(member);
      for(const version of Object.values(deps))if(typeof version==='string'&&/^(?:file|link):/.test(version))promoteReferences(version.replace(/^(?:file|link):/,''),dir,true);
      for(const name of [...active]){
        for(const hook of ['pre'+name,'post'+name])if(Object.hasOwn(m.scripts||{},hook))active.add(hook);
        const command=m.scripts?.[name];if(typeof command!=='string')continue;
        promoteReferences(command,dir);
        for(const invocation of command.matchAll(/\b(?:npm|pnpm|yarn|bun)\b[^;&|\n]*/g)){
          const args=words(invocation[0]).slice(1),selection=workspaceSelection(args);
          if(selection.present&&!selection.disabled){
            // A package manager can declare workspaces outside package.json (e.g. pnpm).
            // Prefer declared membership; if it cannot resolve a literal selector, inspect
            // matching package names in the repository instead of silently excluding them.
            const indexed=[...packageIndex.keys()].filter(q=>q!==p);
            const pool=members.length?members:indexed;
            const matches=qs=>qs.filter(q=>selection.values.some(v=>selectedWorkspace(v,packageIndex.get(q),path.relative(dir,path.dirname(q)))));
            let chosen=selection.all?pool:matches(pool);
            if(!selection.all&&!chosen.length)chosen=matches(indexed);
            // An unresolved/dynamic selection is not evidence that a workspace is test-only.
            // Conservatively retain plausible delegated-script targets, or the whole pool if
            // even the delegated script is dynamic. Independent review decides materiality.
            if(!chosen.length&&pool.length){const plausible=pool.filter(q=>Object.keys(packageIndex.get(q)?.scripts||{}).some(alias=>args.includes(alias)));chosen=plausible.length?plausible:pool;}
            for(const member of chosen)activate(member);
          }
          // Follow named scripts of active packages, including newly selected workspaces.
          for(const [other,manifest] of manifests)for(const alias of Object.keys(manifest.scripts||{}))
            if(args.includes(alias))activeScripts.get(other).add(alias);
        }
      }
    }
  }
  return {promoted,activeScripts,excluded};
}
module.exports={source,development,testArtifact,frameworkEntrypoint,developmentScript,runtimeScope,packageConfigEntries};

