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
function tokens(text){
  // Inspection only: never expand variables, execute commands, or interpret shell code.
  return (text.match(/"[^"]*"|'[^']*'|[^\s;&|()[\]{},]+/g)||[]).flatMap(t=>{
    t=t.replace(/^["']|["']$/g,'').replace(/\\/g,'/');
    return [t,...(t.includes('=')?[t.slice(t.indexOf('=')+1)]:[])];
  });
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
// Names are merely a test hint. Literal runtime declarations take precedence, including
// scripts reached from start/build commands, package entry fields and deployment commands.
// This shared classifier operates over real Git names for both historical and working snapshots.
function runtimeScope(names,read,explicit=[]){
  const all=[...new Set(names)],promoted=new Set(explicit.filter(p=>all.includes(p))),activeScripts=new Map(),manifests=new Map(),seenDeclarations=new Set();
  const hints=all.filter(p=>testArtifact(p)||development(p));
  const excluded=p=>(testArtifact(p)||development(p))&&!promoted.has(p);
  function promoteReferences(text,dir,allowDirectory=false){
    const words=tokens(text);
    for(const [index,token] of words.entries()){
      const directory=allowDirectory||['cd','--prefix','--cwd','--dir','--directory','-C'].includes(words[index-1])||/^(?:--prefix|--cwd|--dir|--directory)=/.test(words[index-1]||'');
      for(const p of hints)if(referenceMatches(p,dir,token,directory))promoted.add(p);
    }
  }
  // Parse only product manifests; a genuinely test-only manifest remains excluded.
  // If a runtime command references that directory, the next pass includes its manifests.
  let previous=-1,previousScripts=-1;
  while(previous!==promoted.size||previousScripts!==[...activeScripts.values()].reduce((n,s)=>n+s.size,0)){
    previous=promoted.size;previousScripts=[...activeScripts.values()].reduce((n,s)=>n+s.size,0);
    for(const p of all){
      if(excluded(p)||seenDeclarations.has(p)||(!packageManifest(p)&&!serviceDeclaration(p)))continue;
      seenDeclarations.add(p);
      const text=plain(read(p));if(text===null)continue;
      const dir=path.dirname(p);
      if(!packageManifest(p)){promoteReferences(text,dir,true);continue;}
      const m=JSON.parse(text),scripts=m.scripts||{};
      manifests.set(p,m);activeScripts.set(p,new Set(Object.keys(scripts).filter(n=>!developmentScript(n))));
      for(const key of ['main','module','exports','bin','imports'])for(const entry of strings(m[key]))promoteReferences(entry,dir,true);
    }
    for(const [p,m] of manifests){
      const dir=path.dirname(p),active=activeScripts.get(p);
      for(const name of [...active]){
        for(const hook of ['pre'+name,'post'+name])if(Object.hasOwn(m.scripts||{},hook))active.add(hook);
        const command=m.scripts?.[name];if(typeof command!=='string')continue;
        promoteReferences(command,dir);
        // Package managers can invoke scripts with a misleading development name.
        // Conservatively follow literal script names after a package-runner token.
        for(const invocation of command.matchAll(/\b(?:npm|pnpm|yarn|bun)\b[^;&|\n]*/g)){
          const args=tokens(invocation[0]).slice(1);
          for(const [other,manifest] of manifests)for(const alias of Object.keys(manifest.scripts||{}))
            if(args.includes(alias))activeScripts.get(other).add(alias);
        }
      }
    }
  }
  return {promoted,activeScripts,excluded};
}
module.exports={source,development,testArtifact,frameworkEntrypoint,developmentScript,runtimeScope};

