// Read exact historical source snapshots without executing candidate product code or installing dependencies.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {filesAt,verify}=require('./architecture-audit.cjs');
const {SCOPE}=require('./architecture-paths.cjs');
const root=path.resolve(__dirname,'../..'),policy='dev/verification/architecture-authorities.json',decisions='dev/verification/architecture-decisions.json';
const base='6e5506223c79b66b5450ca6129e65a842d9505c9';
const cases=[
 {pr:6,head:'1ed1b5821b8b4275bf053f82361944aedb7a4a90',required:['runtime-dependency:package.json:@ag-ui/client','runtime-dependency:package.json:@assistant-ui/react-ag-ui','runtime-env:application:INTELLIGENCE_ORIGIN','transport:app/api/conversations/[[...path]]/route.ts','wire-format:app/api/conversations/[[...path]]/route.ts','client-surface:app/conversation.tsx','architecture-proposal:README.md']},
 {pr:9,head:'1f322d753110527cf7aadfcc49a3a0688f214761',required:['architecture-proposal:docs/managed-workforce.md']}
];
for(const c of cases){
 const snapshot=path.resolve(process.argv[2]||path.join(root,'.historical'),'pr'+c.pr);
 const {execFileSync}=require('node:child_process');
 assert.equal(execFileSync('git',['rev-parse','HEAD'],{cwd:snapshot,encoding:'utf8'}).trim(),c.head);
 const before=filesAt(root,base),after=filesAt(snapshot,c.head);
 const tree=(cwd,ref)=>new Map(execFileSync('git',['ls-tree','-r','-z',ref],{cwd,encoding:'utf8'}).split('\0').filter(Boolean).map(entry=>{const tab=entry.indexOf('\t');return [entry.slice(tab+1),entry.slice(0,tab)];}));
 const baseTree=tree(root,base),headTree=tree(snapshot,c.head);
 assert.deepEqual([...before.keys()].sort(),[...baseTree.keys()].sort(),'Baseline snapshot must contain every Git artifact');
 assert.deepEqual([...after.keys()].sort(),[...headTree.keys()].sort(),'Candidate snapshot must contain every Git artifact');
 for(const files of [before,after]){files.set(policy,fs.readFileSync(path.join(root,policy),'utf8'));files.set(decisions,'{"schema":1,"decisions":[]}');const scope=JSON.parse(fs.readFileSync(path.join(root,SCOPE),'utf8'));scope.nonRuntime=scope.nonRuntime.filter(e=>files.has(e.path));files.set(SCOPE,JSON.stringify(scope));}
 const result=verify(before,after);
 for(const id of c.required){assert.ok(result.changes.some(x=>x.id===id),'Missing historical signal '+id);assert.ok(result.errors.some(x=>x.startsWith('Unreviewed architectural change '+id+' ')),'Historical change not rejected '+id);}
 let covered=0;for(const p of new Set([...baseTree.keys(),...headTree.keys()])){if(p===decisions)continue;if(baseTree.get(p)!==headTree.get(p)){assert.ok(result.changes.some(x=>x.id==='artifact:'+p),'Uncovered historical Git tree artifact '+p);covered++;}}
 console.log('Historical PR #'+c.pr+' Git tree coverage: '+covered+' changed artifact(s), no missing paths.');
 console.log('Historical PR #'+c.pr+' '+c.head+' rejected: '+result.changes.length+' review candidates, '+c.required.length+' exact drift signals confirmed.');
 for(const id of c.required)console.log('  '+id);
}
