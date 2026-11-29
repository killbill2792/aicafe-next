const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {check} = require('./check.cjs');

test('architecture gate permits declared public connections and rejects private, excluded, dev and unmapped imports', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'cafe-boundary-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const write = (p,s) => {fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true});fs.writeFileSync(path.join(root,p),s);};
  write('app.ts','import { x } from "./api"; export const y=x;');
  write('api.ts','export const x=1;');
  write('old.ts','export const old=1;');
  write('dev/verification/helper.ts','export const h=1;');
  const tracked=['app.ts','api.ts','old.ts','dev/verification/helper.ts'];
  const map={schema:1,features:[
    {id:'a',block:'application',status:'active',paths:['app.ts'],evidence:'fixture'},
    {id:'b',block:'business',status:'active',paths:['api.ts'],evidence:'fixture'},
    ],excludedPaths:['old.ts'],
    publicInterfaces:['api.ts'],connections:[{from:'application',to:'api.ts',reason:'fixture public contract',inputs:'none',outputs:'number',identity:'fixture only',errors:'none',replacementImpact:'adapt caller'}]};
  assert.deepEqual(check(root,tracked,map).errors,[]);
  assert.match(check(root,tracked,{...map,connections:map.connections.map(c=>({...c,identity:''}))}).errors.join('\n'),/Invalid cross-block contract/);
  assert.match(check(root,tracked,{...map,connections:[]}).errors.join('\n'),/Cross-block/);
  write('app.ts','export {old} from "./old"; import("./dev/verification/helper");');
  const errors=check(root,tracked,map).errors.join('\n');
  assert.match(errors,/Excluded source used/);
  assert.match(errors,/Runtime imports verification/);
  write('unknown.ts','export const z=1;');
  assert.match(check(root,[...tracked,'unknown.ts'],map).errors.join('\n'),/Unmapped source/);
});

test('greenfield does not require any transferred module or future feature', t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cafe-greenfield-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const map={schema:1,features:[{id:'future',block:'application',status:'not-implemented',paths:[],evidence:'future slice'}],excludedPaths:['old.ts'],publicInterfaces:[],connections:[]};
  assert.deepEqual(check(root,[],map).errors,[]);
  fs.writeFileSync(path.join(root,'old.ts'),'import "./missing";');
  assert.deepEqual(check(root,['old.ts'],map).errors,[]);
  fs.writeFileSync(path.join(root,'app.ts'),'import "./old";');
  const adopted={...map,features:[{...map.features[0],status:'active',paths:['app.ts']}]};
  assert.match(check(root,['app.ts','old.ts'],adopted).errors.join('\n'),/Excluded source used/);
  fs.unlinkSync(path.join(root,'old.ts'));
  fs.writeFileSync(path.join(root,'app.ts'),'export const x=1;');
  assert.deepEqual(check(root,['app.ts'],adopted).errors,[]);
});

test('directory ownership automatically covers new source and rejects overlapping owners', t => {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cafe-roots-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'app'));
  fs.writeFileSync(path.join(root,'app','new.ts'),'export const x=1;');
  const f={id:'app',block:'application',status:'active',paths:[],roots:['app/'],evidence:'fixture'};
  const map={schema:1,features:[f],publicInterfaces:[],connections:[]};
  assert.deepEqual(check(root,['app/new.ts'],map).errors,[]);
  assert.match(check(root,['app/new.ts'],{...map,features:[f,{...f,id:'other'}]}).errors.join('\n'),/Duplicate owner/);
});

test('compiler paths resolve aliases and one public contract covers an entire consumer block',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'cafe-alias-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.mkdirSync(path.join(root,'app'));fs.mkdirSync(path.join(root,'data'));
  fs.writeFileSync(path.join(root,'tsconfig.json'),JSON.stringify({compilerOptions:{baseUrl:'.',paths:{'@data/*':['data/*']}}}));
  fs.writeFileSync(path.join(root,'app','one.ts'),'import {x} from "@data/api";');
  fs.writeFileSync(path.join(root,'app','two.ts'),'export {x} from "@data/api";');
  fs.writeFileSync(path.join(root,'data','api.ts'),'export const x=1;');
  const tracked=['app/one.ts','app/two.ts','data/api.ts'];
  const map={schema:1,features:[{id:'app',block:'application',status:'active',paths:[],roots:['app/'],evidence:'fixture'},{id:'data',block:'business',status:'active',paths:[],roots:['data/'],evidence:'fixture'}],publicInterfaces:['data/api.ts'],connections:[{from:'application',to:'data/api.ts',reason:'public data contract',inputs:'none',outputs:'number',identity:'fixture only',errors:'none',replacementImpact:'adapt caller'}]};
  assert.deepEqual(check(root,tracked,map).errors,[]);
  assert.equal(check(root,tracked,{...map,connections:[]}).errors.filter(x=>x.includes('Cross-block')).length,2);
});

test('empty directory claims cannot overlap before application files exist',()=>{
  const map={schema:1,features:[{id:'one',block:'application',status:'not-implemented',paths:[],roots:['src/application/'],evidence:'future'},{id:'two',block:'business',status:'not-implemented',paths:[],roots:['src/application/private/'],evidence:'future'}],publicInterfaces:[],connections:[]};
  assert.match(check(process.cwd(),[],map).errors.join('\n'),/Overlapping ownership directories/);
});

test('production cannot import code from exempt test or fixture paths',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'fixture-boundary-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'app'),{recursive:true});fs.mkdirSync(path.join(root,'tests'),{recursive:true});fs.writeFileSync(path.join(root,'app','main.ts'),'import {x} from "../tests/worker";');fs.writeFileSync(path.join(root,'tests','worker.ts'),'export const x=1;');
 const map={schema:1,features:[{id:'app',block:'application',status:'active',paths:[],roots:['app/'],evidence:'fixture'}],publicInterfaces:[],connections:[],excludedPaths:[]};
 assert.match(check(root,['app/main.ts','tests/worker.ts'],map).errors.join('\n'),/Runtime imports verification\/test code/);
});

test('framework entries in product directories named fixtures or tests still require block ownership',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'entry-owner-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const tracked=['app/fixtures/route.ts','app/tests/page.tsx','pages/sample.test.tsx'];
 for(const p of tracked){fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true});fs.writeFileSync(path.join(root,p),'export default function Entry(){}');}
 const map={schema:1,features:[],publicInterfaces:[],connections:[],excludedPaths:[]};
 for(const p of tracked)assert.ok(check(root,tracked,map).errors.includes('Unmapped source: '+p),p);
});

test('runtime package declarations override misleading test paths and require block ownership',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'runtime-declared-owner-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const files={'package.json':JSON.stringify({scripts:{start:'node server.test.js',build:'npm run test:serve','test:serve':'tsx tests/server.ts',test:'node --test tests/unit.test.js'}}),'server.test.js':'export const x=1','tests/server.ts':'export const x=1','tests/unit.test.js':'export const x=1'};
 for(const [p,body] of Object.entries(files)){fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true});fs.writeFileSync(path.join(root,p),body);}
 const map={schema:1,features:[],publicInterfaces:[],connections:[],excludedPaths:[]};
 const errors=check(root,Object.keys(files),map).errors;
 assert.ok(errors.includes('Unmapped source: server.test.js'));assert.ok(errors.includes('Unmapped source: tests/server.ts'));assert.ok(!errors.includes('Unmapped source: tests/unit.test.js'));
});

test('workspace names and browser maps promote real runtime source into the ownership check',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'workspace-owner-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const files={'package.json':JSON.stringify({workspaces:['tests/*'],scripts:{start:'npm run serve --workspace worker'},browser:{'./client.js':'./tests/client.test.js'}}),'tests/worker/package.json':JSON.stringify({name:'worker',scripts:{serve:'node server.test.js'}}),'tests/worker/server.test.js':'export const x=1','tests/worker/lib.ts':'export const x=1','tests/client.test.js':'export const x=1','tests/unused.test.js':'export const x=1'};
 for(const [p,body] of Object.entries(files)){fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true});fs.writeFileSync(path.join(root,p),body);}
 const errors=check(root,Object.keys(files),{schema:1,features:[],publicInterfaces:[],connections:[],excludedPaths:[]}).errors;
 for(const p of ['tests/worker/server.test.js','tests/worker/lib.ts','tests/client.test.js'])assert.ok(errors.includes('Unmapped source: '+p),p);
 assert.ok(!errors.includes('Unmapped source: tests/unused.test.js'));
});
