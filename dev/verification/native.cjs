const fs=require('node:fs');
const cp=require('node:child_process');
const path=require('node:path');
const root=path.resolve(__dirname,'../..');
const manifest=path.join(root,'package.json');
if(!fs.existsSync(manifest)){console.log('NOT IMPLEMENTED: no root application manifest; no invented app tests');process.exit(0);}
const p=JSON.parse(fs.readFileSync(manifest,'utf8'));
if(!fs.existsSync(path.join(root,'package-lock.json'))){
  console.log('Review and wire the actual locked package manager in CI (not assumed npm). No native checks claimed.');
  process.exit(1);
}
// Known development kit package and reviewed tool package names only; other dependency choices require semantic review.
const forbidden=new Set(['aicafe-development-kit','ui-ux-pro-max-cli','playwright','playwright-core','@playwright/test','@antithesishq/bombadil']);
for(const name of Object.keys({...p.dependencies,...p.optionalDependencies})){
  if(forbidden.has(name))throw new Error('Development toolkit in runtime dependencies: '+name);
}
function npm(args){
  const env={...process.env,CI:'true'};
  delete env.NODE_PATH;
  const result=cp.spawnSync(process.platform==='win32'?'npm.cmd':'npm',args,{cwd:root,stdio:'inherit',shell:process.platform==='win32',env});
  if(result.error)throw result.error;
  if(result.status!==0)throw new Error('Native command failed: npm '+args.join(' ')+' (exit='+String(result.status)+', signal='+String(result.signal)+')');
}
npm(['ci','--ignore-scripts','--no-audit','--no-fund']);
// Capture test identities directly from the same native run. Never consume a
// previous workspace report, PR attachment or checklist as a test result.
const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'aicafe-results-'));
const results=path.join(tmp,'vitest.json');
try {
for(const script of ['typecheck','lint','test','build','verify:local']){
  if(p.scripts?.[script])npm(script==='test' ? ['run',script,'--','--reporter=default','--reporter=json','--outputFile.json='+results] : ['run',script]);
  else console.log('NOT IMPLEMENTED: native '+script+' script');
}
const outcome=cp.spawnSync(process.execPath,[path.join(__dirname,'outcomes.cjs'),'check',process.env.AICAFE_ARCH_BASE||'origin/main',results],{cwd:root,stdio:'inherit'});
if (outcome.status!==0) throw outcome.error || new Error('Verify the business outcome against kit impact');
} finally {
  fs.rmSync(tmp,{recursive:true,force:true});
}
