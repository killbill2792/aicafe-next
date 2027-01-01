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
// Role is an explicit reviewed assertion about one exact path. It never removes raw coverage.
const SCOPE='dev/verification/architecture-scope.json';
const entryFields=new Set(['main','module','browser','exports','bin','imports','react-native','types','typings','typesVersions','unpkg','jsdelivr','source','svelte','style']);
const knownConfig=new Set([...entryFields,'name','workspaces','overrides','resolutions','packageManager','type','engines','os','cpu','libc','sideEffects','files','publishConfig','peerDependenciesMeta']);
const metadata=new Set(['version','description','private','license','author','contributors','keywords','repository','homepage','bugs','funding','scripts','dependencies','optionalDependencies','peerDependencies','devDependencies']);
function packageConfigEntries(m){return Object.entries(m).filter(([key])=>!metadata.has(key)).map(([key,value])=>({key,value,known:knownConfig.has(key)}));}
function scopeRoles(scope,paths){
  const errors=[],roles=new Map(),names=new Set(paths);
  if(!scope||scope.schema!==1||!Array.isArray(scope.nonRuntime))return {roles,errors:['Invalid architecture scope schema']};
  if(Object.keys(scope).some(k=>!['schema','nonRuntime'].includes(k)))errors.push('Unknown architecture scope field');
  for(const entry of scope.nonRuntime){
    if(!entry||typeof entry.path!=='string'||!entry.path||entry.path.startsWith('/')||entry.path.includes('\\')||entry.path.split('/').some(s=>!s||s==='.'||s==='..')||/[*?]/.test(entry.path)||!['development','test'].includes(entry.role)||typeof entry.reason!=='string'||!entry.reason.trim()){
      errors.push('Invalid exact-path non-runtime declaration: '+JSON.stringify(entry));continue;
    }
    if([SCOPE,'dev/verification/architecture-decisions.json','dev/verification/architecture-authorities.json','dev/verification/feature-map.json','ARCHITECTURE.md'].includes(entry.path))errors.push('Architecture control artifact cannot be declared non-runtime: '+entry.path);
    if(frameworkEntrypoint(entry.path))errors.push('Framework entrypoint cannot be declared non-runtime: '+entry.path);
    if(roles.has(entry.path))errors.push('Duplicate non-runtime declaration: '+entry.path);
    if(!names.has(entry.path))errors.push('Non-runtime declaration path absent: '+entry.path);
    roles.set(entry.path,entry);
  }
  return {roles,errors};
}
// The compiler this kit pins, by its own path (kit.cjs puts its directory in NODE_PATH). By name alone, Node takes the
// app's compiler first once the app is installed, and that is another version with another interface.
function kitCompiler(file=''){
  const fs=require('node:fs'),path=require('node:path');
  const own=(process.env.NODE_PATH||'').split(path.delimiter).filter(Boolean).map(directory=>path.join(directory,'typescript')).find(p=>fs.existsSync(p));
  return own?path.join(own,file):require.resolve(['typescript',file].filter(Boolean).join('/'));
}
module.exports={kitCompiler,source,frameworkEntrypoint,packageConfigEntries,scopeRoles,SCOPE};
