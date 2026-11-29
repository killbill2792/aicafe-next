const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {diff,verify,filesAt}=require('./architecture-audit.cjs'),{check}=require('./check.cjs');
const {SCOPE}=require('./architecture-paths.cjs');
const POLICY='dev/verification/architecture-authorities.json',DECISIONS='dev/verification/architecture-decisions.json',MAP='dev/verification/feature-map.json';
const baseline=()=>new Map([[SCOPE,'{"schema":1,"nonRuntime":[]}'],[POLICY,fs.readFileSync(path.join(__dirname,'architecture-authorities.json'),'utf8')],[DECISIONS,'{"schema":1,"decisions":[]}'],[MAP,JSON.stringify({schema:1,features:[{id:'app',block:'application',status:'active',roots:['app/'],paths:[],evidence:'fixture'}],connections:[],publicInterfaces:[],excludedPaths:[]})]]);
const ids=(a,b)=>diff(a,b).filter(c=>!c.id.startsWith('artifact:')).map(c=>c.id);
const claim=(files,...paths)=>{files.set(SCOPE,JSON.stringify({schema:1,nonRuntime:paths.map(path=>({path,role:'test',reason:'Explicit fixture-only test, independent review checks the role.'}))}));};
const nonMaterial=(a,b,evidencePath)=>{const changes=diff(a,b);assert.ok(changes.every(c=>c.nonMaterialEligible),JSON.stringify(changes));b.set(DECISIONS,JSON.stringify({schema:1,decisions:[{id:'routine',title:'Routine changes',owner:'development',disposition:'non-material',rationale:'No new product authority, service, protocol or public contract; inspected actual files.',evidence:[{path:evidencePath,observation:'Inspected changed content and execution role.'}],changes}]}));};
test('PR #6 omission: same-block source with AG-UI, service origin and bearer proxy passed old import-only checker',t=>{
  const a=baseline(),b=new Map(a),root=fs.mkdtempSync(path.join(os.tmpdir(),'drift-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  // Reduced from PR #6 1ed1b58 package.json, conversation.tsx and route.ts; no provider calls.
  b.set('package.json',JSON.stringify({dependencies:{'@ag-ui/client':'1.0.5','@assistant-ui/react-ag-ui':'0.1.13'}}));
  b.set('app/conversation.tsx','"use client"; import { HttpAgent } from "@ag-ui/client"; import { useAgUiRuntime } from "@assistant-ui/react-ag-ui";');
  b.set('app/api/conversations/route.ts','export async function POST(request: Request) { const origin = process.env.INTELLIGENCE_ORIGIN; const target = new URL("/conversations", origin); return fetch(target, {headers:{Authorization:request.headers.get("authorization") ?? "", Accept:"text/event-stream"}}); }');
  const source=[...b.keys()].filter(p=>p.startsWith('app/'));for(const p of source){fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true});fs.writeFileSync(path.join(root,p),b.get(p));}
  assert.deepEqual(check(root,source,JSON.parse(b.get(MAP))).errors,[]);
  const r=verify(a,b);for(const id of ['runtime-dependency:package.json:@ag-ui/client','runtime-env:application:INTELLIGENCE_ORIGIN','transport:app/api/conversations/route.ts','wire-format:app/api/conversations/route.ts','client-surface:app/conversation.tsx'])assert.ok(r.changes.some(c=>c.id===id),id);
  assert.ok(r.errors.length);assert.match(r.errors.join('\n'),/Unreviewed architectural change/);
});
test('PR #9 omission: design-only inherited wire contract still requires evidence before implementation',()=>{
  const a=baseline(),b=new Map(a);
  b.set('docs/managed-workforce.md','The conversation adapter translates managed history and events into PR #6\'s AG-UI contract. The managed session keeps running if the browser disconnects.');
  assert.deepEqual(ids(a,b),['architecture-proposal:docs/managed-workforce.md']);assert.match(verify(a,b).errors.join('\n'),/architecture-proposal/);
});
test('generic protocol/dependency and service additions are allowed with exact evidence, not a product deny list',()=>{
  const a=baseline(),b=new Map(a);b.set('package.json',JSON.stringify({dependencies:{'another-wire-protocol':'1.0.0'},devDependencies:{testlib:'1.0.0'}}));b.set('app/api/route.ts','export function GET(){return fetch(process.env.SERVICE_URL)}');
  const changes=diff(a,b).map(({id,before,after})=>({id,before,after}));
  const d={id:'decision-fixture',title:'Protocol comparison',owner:'application',necessity:'Native interface did not expose the required fixture result',ownership:'Application owns translation; provider owns execution',replacementImpact:'Replace only application adapter and its boundary test',authorization:'Within approved scope; independent review required',capabilities:['managed-execution'],nativeAlternatives:[{name:'Native provider',reference:'https://example.com/native',result:'Fixture demonstrated a missing event'}],evidence:[{path:'test/fixture.ts',observation:'Observed the missing event and successful replacement'}],changes};
  b.set(DECISIONS,JSON.stringify({schema:1,decisions:[d]}));assert.deepEqual(verify(a,b,p=>p==='test/fixture.ts').errors,[]);
  b.set('app/api/route.ts','export function GET(){return fetch(process.env.DIFFERENT_SERVICE_URL)}');assert.match(verify(a,b).errors.join('\n'),/Stale or unrelated change/);
  d.nativeAlternatives=[];b.set(DECISIONS,JSON.stringify({schema:1,decisions:[d]}));assert.match(verify(a,b).errors.join('\n'),/native alternatives/);
});
test('cross-block declarations and public implementation changes cannot silently expand a contract',()=>{
  const a=baseline(),b=new Map(a),m=JSON.parse(b.get(MAP));m.features.push({id:'ai',block:'ai',status:'active',roots:['src/ai/'],paths:[],evidence:'fixture'});m.publicInterfaces=['src/ai/api.ts'];m.connections=[{from:'application',to:'src/ai/api.ts',inputs:'id',outputs:'events',identity:'tenant',errors:'error',reason:'composition',replacementImpact:'adapt caller'}];b.set(MAP,JSON.stringify(m));b.set('src/ai/api.ts','export type Run={id:string};');assert.ok(ids(a,b).includes('contract:application->src/ai/api.ts'));assert.ok(ids(a,b).includes('public-interface:src/ai/api.ts'));
  const c=new Map(b);c.set('src/ai/api.ts','export type Run={id:string; protocol:string};');assert.deepEqual(ids(b,c),['public-interface:src/ai/api.ts']);assert.match(verify(b,c).errors.join('\n'),/public-interface/);
});
test('duplicate declared native authority and new persistence/scheduling candidate are detected',()=>{
  const a=baseline(),b=new Map(a),p=JSON.parse(b.get(POLICY));p.capabilities.push({...p.capabilities.find(x=>x.id==='managed-sessions-and-history'),owner:'application',authority:'Another session store'});b.set(POLICY,JSON.stringify(p));b.set('app/jobs.ts','export function run(){store.saveSession(); worker.scheduleJob();}');b.set('supabase/migrations/one.sql','CREATE TABLE sessions(id text);');const r=verify(a,b);assert.match(r.errors.join('\n'),/Duplicate native capability authority/);assert.ok(r.changes.some(c=>c.id==='native-capability-candidate:app/jobs.ts'));assert.ok(r.changes.some(c=>c.id==='service-or-data-config:supabase/migrations/one.sql'));
});
test('ordinary same-block code, dev-only dependencies and explicitly declared tests need only grouped nonmaterial evidence',()=>{
 const a=baseline(),b=new Map(a);b.set('app/math.ts','export const sum=(a:number,b:number)=>a+b');b.set('package.json',JSON.stringify({devDependencies:{vitest:'1.0.0'}}));b.set('app/math.test.ts','import {x} from "another-test-tool"');claim(b,'app/math.test.ts');assert.deepEqual(ids(a,b),[]);nonMaterial(a,b,'app/math.ts');assert.deepEqual(verify(a,b).errors,[]);
});

test('actual cross-block use and alias resolution are independently inventoried',()=>{
 const a=baseline(),b=new Map(a),m=JSON.parse(b.get(MAP));m.features.push({id:'ai',block:'ai',status:'active',roots:['src/ai/'],paths:[],evidence:'fixture'});m.publicInterfaces=['src/ai/api.ts'];m.connections=[{from:'application',to:'src/ai/api.ts',inputs:'id',outputs:'events',identity:'tenant',errors:'error',reason:'composition',replacementImpact:'adapt caller'}];a.set(MAP,JSON.stringify(m));a.set('src/ai/api.ts','export type Run={id:string};');a.set('tsconfig.json','{"compilerOptions":{"baseUrl":".","paths":{"@ai/*":["src/ai/*"]}}}');const c=new Map(a);c.set('app/use.ts','import type {Run} from "@ai/api";');assert.deepEqual(ids(a,c),['cross-block-use:application->src/ai/api.ts']);
});
test('a previously approved decision cannot be altered or reused to cover a different delta',()=>{
 const a=baseline(),b=new Map(a);b.set('package.json','{"dependencies":{"x":"1"}}');const d={id:'first',title:'Dependency decision',owner:'application',necessity:'Missing native feature',ownership:'App only',replacementImpact:'Replace adapter',authorization:'Approved scope',capabilities:['identity-and-session-mapping'],nativeAlternatives:[{name:'Native',reference:'https://example.com',result:'Observed missing feature'}],evidence:[{path:'test/fixture.ts',observation:'Test failure and comparison'}],changes:diff(a,b)};b.set(DECISIONS,JSON.stringify({schema:1,decisions:[d]}));assert.deepEqual(verify(a,b).errors,[]);const c=new Map(b);c.set('package.json','{"dependencies":{"x":"2"}}');assert.match(verify(b,c).errors.join('\n'),/Unreviewed architectural change/);d.necessity='Changed after review';c.set(DECISIONS,JSON.stringify({schema:1,decisions:[d]}));assert.match(verify(b,c).errors.join('\n'),/immutable/);
});

test('routine client components inside the presentation owner do not require material architecture approval',()=>{
 const a=baseline(),b=new Map(a),map=JSON.parse(a.get(MAP));map.features.push({id:'presentation',block:'presentation',status:'active',roots:['src/presentation/'],paths:[],evidence:'fixture'});a.set(MAP,JSON.stringify(map));b.set(MAP,a.get(MAP));b.set('src/presentation/component.tsx','"use client"; export function Label(){return <span>Hello</span>}');assert.deepEqual(ids(a,b),[]);nonMaterial(a,b,'src/presentation/component.tsx');assert.deepEqual(verify(a,b).errors,[]);
});

test('review regression: protocol, environment and cross-block uses propagated to another file or repeated in one file invalidate evidence',()=>{
 const a=baseline(),m=JSON.parse(a.get(MAP));m.features.push({id:'ai',block:'ai',status:'active',roots:['src/ai/'],paths:[],evidence:'fixture'});m.publicInterfaces=['src/ai/api.ts'];m.connections=[{from:'application',to:'src/ai/api.ts',inputs:'id',outputs:'events',identity:'tenant',errors:'error',reason:'composition',replacementImpact:'adapt caller'}];a.set(MAP,JSON.stringify(m));a.set('src/ai/api.ts','export type Run={id:string};');
 const code='import {Client} from "another-wire"; import type {Run} from "../src/ai/api"; fetch(process.env.SERVICE_URL);';
 a.set('app/one.ts',code);
 const b=new Map(a);b.set('app/two.ts',code);
 const expected=['external-interface:application:another-wire','runtime-env:application:SERVICE_URL','cross-block-use:application->src/ai/api.ts','transport:app/two.ts'];
 for(const id of expected){const c=diff(a,b).find(c=>c.id===id);assert.ok(c,id);assert.notEqual(c.before,c.after,id);assert.ok(verify(a,b).errors.some(e=>e.includes('Unreviewed architectural change '+id+' ')),id);}
 const c=new Map(a);c.set('app/one.ts',code+'\nfetch(process.env.SERVICE_URL);');assert.ok(ids(a,c).includes('runtime-env:application:SERVICE_URL'));assert.ok(ids(a,c).includes('transport:app/one.ts'));
 const d=new Map(a);d.delete('app/one.ts');d.set('app/two.ts',code);assert.ok(ids(a,d).includes('external-interface:application:another-wire'));
 const e=new Map([...a].reverse());assert.deepEqual(diff(a,e),[],'snapshot iteration order must not change fingerprints');
});
test('review regression: real Git snapshot inventories Terraform, Kubernetes and other service manifests, including explicitly classified dev/test configs',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'infra-audit-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const {execFileSync}=require('node:child_process');const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'});
 git('init','-q');git('-c','user.name=fixture','-c','user.email=fixture@example.com','commit','--allow-empty','-qm','baseline');
 const base=git('rev-parse','HEAD').trim();
 const manifests={'infra/main.tf':'resource "example_service" "api" {}','deploy/deployment.yaml':'apiVersion: apps/v1\nkind: Deployment','ops/service.hcl':'service { name = "api" }','deploy/main.bicep':'resource svc "Example/service@1" = {}','infra/service.json':'{"kind":"service"}','supabase/config.toml':'[api]\nenabled=true','ops/Containerfile':'FROM scratch','ops/worker.service':'[Service]\nExecStart=/app/worker'};
 for(const [p,body] of Object.entries({...manifests,'dev/verification/fixture.yaml':'kind: Deployment','tests/fixture.tf':'resource "test" "x" {}','app/math.test.ts':'export const x=1'})){fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true});fs.writeFileSync(path.join(root,p),body);}
 const a=baseline(),b=new Map([...a,...filesAt(root)]);assert.deepEqual(filesAt(root,base),new Map());
 for(const p of Object.keys(manifests)){assert.ok(b.has(p),p);assert.ok(ids(a,b).includes('service-or-data-config:'+p),p);}
 assert.ok(b.has('dev/verification/fixture.yaml'));assert.ok(b.has('tests/fixture.tf'));assert.ok(diff(a,b).some(c=>c.id==='artifact:tests/fixture.tf'));
 git('add','.');git('-c','user.name=fixture','-c','user.email=fixture@example.com','commit','-qm','add manifests');
 const committed=new Map([...a,...filesAt(root,'HEAD')]);assert.deepEqual(diff(b,committed),[]);
 assert.match(verify(a,committed).errors.join('\n'),/Unreviewed architectural change service-or-data-config:infra\/main.tf/);
});

test('review regression: foreign-language service and dependency manifest plus unknown artifacts cannot silently land',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'foreign-runtime-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const {execFileSync}=require('node:child_process');const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'});
 git('init','-q');git('-c','user.name=fixture','-c','user.email=fixture@example.com','commit','--allow-empty','-qm','baseline');
 const base=git('rev-parse','HEAD').trim();
 const foreign={'services/mcp/service.py':'import fastmcp\n','services/mcp/requirements.txt':'fastmcp==1.0\n','services/worker/go.mod':'module worker\n','services/worker/main.go':'package main\n','agent/Cargo.toml':'[package]\nname="agent"','agent/src/main.rs':'fn main() {}','tools/launcher':'#!/bin/sh\nexec service','dev/extra-runtime/custom.transport':'unrecognized configuration','infra/odd.provider-v2':'some infrastructure'};
 for(const [p,body] of Object.entries({...foreign,'dev/verification/fixture.py':'fixture only','tests/fixture.py':'fixture only'})){fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true});fs.writeFileSync(path.join(root,p),body);}
 fs.writeFileSync(path.join(root,'opaque.bin'),Buffer.from([0xff,0x80,0x00]));
 const a=baseline(),b=new Map([...a,...filesAt(root)]);assert.deepEqual(filesAt(root,base),new Map());
 for(const p of Object.keys(foreign))assert.ok(diff(a,b).some(c=>c.locations.includes(p)),p);
 for(const id of ['runtime-source:services/mcp/service.py','runtime-manifest:services/mcp/requirements.txt','runtime-manifest:services/worker/go.mod','runtime-source:services/worker/main.go','unclassified-artifact:tools/launcher','unclassified-artifact:dev/extra-runtime/custom.transport','runtime-artifact:opaque.bin'])assert.ok(verify(a,b).errors.some(e=>e.includes('Unreviewed architectural change '+id+' ')),id);
 assert.ok(b.has('dev/verification/fixture.py'));assert.ok(b.has('tests/fixture.py'));assert.ok(diff(a,b).some(c=>c.id==='artifact:tests/fixture.py'));
 git('add','.');git('-c','user.name=fixture','-c','user.email=fixture@example.com','commit','-qm','foreign sources');
 const c=new Map([...a,...filesAt(root,'HEAD')]);assert.deepEqual(diff(b,c),[]);
 fs.writeFileSync(path.join(root,'opaque.bin'),Buffer.from([0xfe,0x80,0x00]));const d=new Map([...a,...filesAt(root)]);assert.ok(ids(c,d).includes('runtime-artifact:opaque.bin'),'different invalid UTF-8 bytes must not collide');
});
test('package startup commands, overrides and unfamiliar files are review candidates; including a test command that may actually execute product code',()=>{
 const a=baseline(),b=new Map(a);b.set('package.json',JSON.stringify({scripts:{start:'python service.py',test:'node --test'},overrides:{some:'2'}}));b.set('.github/workflows/deploy-new.yml','name: deployment');b.set('new-service.custom','a configuration of an unknown format');
 assert.deepEqual(ids(a,b),['package-command:package.json:start','package-command:package.json:test','package-runtime-config:package.json:overrides','service-or-data-config:.github/workflows/deploy-new.yml','unclassified-artifact:new-service.custom']);
});
test('excluded legacy artifact modifications require evidence instead of disappearing from inventory',()=>{
 const a=baseline(),m=JSON.parse(a.get(MAP));m.excludedPaths=['legacy.ts'];a.set(MAP,JSON.stringify(m));a.set('legacy.ts','export const v=1');const b=new Map(a);b.set('legacy.ts','export const v=2');assert.deepEqual(ids(a,b),['excluded-artifact:legacy.ts']);
});

test('review regression: framework-discovered entrypoints cannot hide in test-named product directories',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'entry-audit-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const {execFileSync}=require('node:child_process');execFileSync('git',['init','-q'],{cwd:root});
 const entries={'app/fixtures/route.ts':'export async function GET(){return new Response("service")}', 'app/tests/page.tsx':'export default function Page(){return null}', 'src/app/__tests__/page.tsx':'export default function Page(){return null}', 'pages/example.test.tsx':'export default function Page(){return null}', 'src/middleware.ts':'export function middleware(){}'};
 for(const [p,body] of Object.entries({...entries,'tests/route.ts':'fixture only','app/real.test.ts':'test only'})){fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true});fs.writeFileSync(path.join(root,p),body);}
 const a=baseline(),b=new Map([...a,...filesAt(root)]);
 for(const p of Object.keys(entries)){assert.ok(b.has(p),p);assert.ok(ids(a,b).includes('framework-entrypoint:'+p),p);}
 assert.ok(ids(a,b).includes('endpoint:app/fixtures/route.ts'));assert.ok(b.has('tests/route.ts'));assert.ok(b.has('app/real.test.ts'));
});
test('review regression: benign unknown artifact can have concise exact-fingerprint nonmaterial evidence, but real structural changes cannot use it',()=>{
 const a=baseline(),b=new Map(a);b.set('public/logo.svg','<svg>logo</svg>');
 const changes=diff(a,b);assert.equal(changes.length,2);assert.ok(changes.every(c=>c.nonMaterialEligible));assert.match(verify(a,b).errors.join('\n'),/Unreviewed architectural change/);
 const record={id:'logo-only',title:'Replace logo artwork',owner:'presentation',disposition:'non-material',rationale:'Static artwork only; no new runtime, provider, service, protocol, data or public interface.',evidence:[{path:'public/logo.svg',observation:'Inspected static SVG: no scripts or external references.'}],changes};
 b.set(DECISIONS,JSON.stringify({schema:1,decisions:[record]}));assert.deepEqual(verify(a,b,p=>p==='public/logo.svg').errors,[]);
 const c=new Map(b);c.set('public/logo.svg','<svg>changed</svg>');assert.match(verify(a,c).errors.join('\n'),/Stale or unrelated change/);
 const noReason={...record,rationale:''};b.set(DECISIONS,JSON.stringify({schema:1,decisions:[noReason]}));assert.match(verify(a,b).errors.join('\n'),/Missing rationale/);
 b.set('package.json','{"dependencies":{"new-protocol":"1"}}');b.set('app/proxy.ts','export function run(){return fetch(process.env.SERVICE_URL)}');
 b.set(DECISIONS,JSON.stringify({schema:1,decisions:[{...record,changes:diff(a,b)}]}));
 const errors=verify(a,b).errors.join('\n');assert.match(errors,/Material architecture evidence required for runtime-dependency/);assert.match(errors,/Material architecture evidence required for runtime-env/);assert.match(errors,/Material architecture evidence required for transport/);
});
test('native runtime module imports also expose aliased server boundaries',()=>{
 const a=baseline(),b=new Map(a);b.set('app/server.ts','import { createServer as launch } from "node:http"; launch(()=>{});');
 assert.ok(ids(a,b).includes('external-interface:application:node:http'));
});


test('invariant: every Git artifact add, change and deletion is covered regardless of name, role, language or unchanged launcher',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'all-artifacts-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const {execFileSync}=require('node:child_process');const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'});
 git('init','-q');
 const names=['server.test.js','tests/worker/server.ts','tests/worker/package.json','fixtures/daemon.js','app/fixtures/route.ts','services/mcp/requirements.txt','services/mcp/service.py','dev/verification/fixture.py','dev/extra-runtime/new.service','tests/foreign/unknown.protocol','tests/test-only/unit.test.ts','public/logo.svg','unusual','opaque.bin','package.json','pnpm-workspace.yaml'];
 const write=(p,v)=>{fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true});fs.writeFileSync(path.join(root,p),v);};
 for(const p of names)write(p,p.endsWith('package.json')?'{}':p==='opaque.bin'?Buffer.from([255,0,128]):'initial');
 write('package.json',JSON.stringify({scripts:{start:'pnpm -r run serve'},workspaces:['tests/*'],browser:'./server.test.js'}));write('tests/worker/package.json',JSON.stringify({name:'worker',scripts:{serve:'node server.ts'}}));
 const role={schema:1,nonRuntime:[{path:'tests/test-only/unit.test.ts',role:'test',reason:'Test fixture only.'},{path:'dev/verification/fixture.py',role:'development',reason:'Development fixture only.'}]};write(SCOPE,JSON.stringify(role));
 git('add','.');git('-c','user.name=fixture','-c','user.email=fixture@example.com','commit','-qm','base');
 const a=new Map([...baseline(),...filesAt(root,'HEAD')]);
 for(const p of names.filter(p=>!p.endsWith('package.json')&&p!=='pnpm-workspace.yaml'))write(p,p==='opaque.bin'?Buffer.from([254,0,128]):sourceText(p));
 function sourceText(p){return /\.[jt]sx?$/.test(p)?'import "new-wire"; fetch(process.env.SERVICE_URL);':'changed';}
 const b=new Map([...baseline(),...filesAt(root)]),delta=diff(a,b);
 const changed=names.filter(p=>!p.endsWith('package.json')&&p!=='pnpm-workspace.yaml');
 for(const p of changed){assert.ok(delta.some(c=>c.id==='artifact:'+p),p);assert.ok(verify(a,b).errors.some(e=>e.includes('Unreviewed architectural change artifact:'+p+' ')),p);}
 for(const p of ['server.test.js','tests/worker/server.ts','fixtures/daemon.js','app/fixtures/route.ts'])assert.ok(delta.some(c=>c.id==='transport:'+p),p);
 assert.ok(!delta.some(c=>c.id==='transport:tests/test-only/unit.test.ts'),'explicit test role changes semantic diagnostics, not coverage');
 assert.ok(!delta.some(c=>c.id.startsWith('package-command:')),'launcher did not change');
 write('added.odd','new');fs.unlinkSync(path.join(root,'unusual'));const c=new Map([...baseline(),...filesAt(root)]);
 assert.ok(diff(b,c).some(x=>x.id==='artifact:added.odd'&&x.before===null));assert.ok(diff(b,c).some(x=>x.id==='artifact:unusual'&&x.after===null));
 git('add','.');git('-c','user.name=fixture','-c','user.email=fixture@example.com','commit','-qm','changes');
 assert.deepEqual(diff(c,new Map([...baseline(),...filesAt(root,'HEAD')])),[]);
});
test('invariant: runtime declaration syntax cannot affect coverage of an unchanged entrypoint',()=>{
 const forms=['npm run serve -w=worker','npm run serve --workspace worker','pnpm -r run serve','pnpm --recursive run serve','pnpm --filter=worker run serve','yarn workspace worker serve','python launch.py','custom-shell $UNKNOWN_ENTRY','node server.test.js','npm run test:serve','some-future-launcher --magic'];
 for(const start of forms){
  const a=baseline();a.set('package.json',JSON.stringify({scripts:{start},workspaces:['tests/*'],browser:{'./src/client.js':'./tests/client.test.js'}}));a.set('tests/worker/package.json','{"name":"worker","scripts":{"serve":"node server.test.js"}}');a.set('tests/worker/server.test.js','export const x=1;');
  const b=new Map(a);b.set('tests/worker/server.test.js','import "new-wire"; fetch(process.env.SERVICE_URL);');
  const d=diff(a,b);assert.ok(d.some(c=>c.id==='artifact:tests/worker/server.test.js'),start);assert.ok(d.some(c=>c.id==='transport:tests/worker/server.test.js'),start);assert.ok(!d.some(c=>c.id.startsWith('package-command:')),start);
 }
});
test('explicit non-runtime scope is exact, cannot hide changes, and requires fresh evidence for role/content changes',()=>{
 const a=baseline();a.set('tests/unit.ts','import "test-library";');claim(a,'tests/unit.ts');
 const b=new Map(a);b.set('tests/unit.ts','import "new-test-library";');
 assert.deepEqual(ids(a,b),[]);assert.deepEqual(diff(a,b).map(c=>c.id),['artifact:tests/unit.ts']);assert.ok(verify(a,b).errors.length);
 nonMaterial(a,b,'tests/unit.ts');assert.deepEqual(verify(a,b).errors,[]);
 const c=new Map(b);c.set('tests/unit.ts','import "another-library";');assert.match(verify(a,c).errors.join('\n'),/Stale or unrelated change/);
 const d=new Map(a);claim(d,'tests/*');assert.match(verify(a,d).errors.join('\n'),/Invalid exact-path/);
 const e=new Map(a);e.set('app/fixtures/route.ts','export function GET(){}');claim(e,'tests/unit.ts','app/fixtures/route.ts');assert.match(verify(a,e).errors.join('\n'),/Framework entrypoint cannot be declared/);
 const g=new Map(a);g.set('dev/verification/new-service.ts','fetch(process.env.SERVICE_URL);');assert.ok(ids(a,g).includes('transport:dev/verification/new-service.ts'),'no inherited development-directory exemption');
 const h=new Map(a);h.set('tests/unit.ts','import "test-library";');claim(h);assert.ok(diff(a,h).some(c=>c.id==='artifact:'+SCOPE),'role removal is itself reviewed');
});
test('bootstrap scope and authority declarations retain exact raw coverage of new control artifacts',()=>{
 const b=baseline();b.set('dev/verification/tool.cjs','require("tooling");');claim(b,'dev/verification/tool.cjs');
 const a=new Map(b);a.delete(SCOPE);a.delete(POLICY);a.delete(DECISIONS);
 const changes=diff(a,b);assert.ok(changes.some(c=>c.id==='artifact:'+SCOPE));assert.ok(changes.some(c=>c.id==='artifact:'+POLICY));assert.ok(!changes.some(c=>c.id.startsWith('external-interface:')));
});
test('all package scripts and browser metadata remain visible without parsing commands',()=>{
 const a=baseline(),b=new Map(a);b.set('package.json',JSON.stringify({scripts:{test:'pnpm -r run serve'},browser:'./tests/client.test.js',customRuntime:{entry:'./tests/custom.ts'}}));b.set('tests/client.test.js','import "new-wire";');b.set('tests/custom.ts','fetch(process.env.SERVICE_URL);');
 for(const id of ['package-command:package.json:test','package-runtime-config:package.json:browser','package-config-candidate:package.json:customRuntime','transport:tests/custom.ts'])assert.ok(ids(a,b).includes(id),id);
});

test('exact committed coverage preserves Git mode, symlink bytes and text byte changes on every host',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'artifact-bytes-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const {execFileSync}=require('node:child_process');const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'});
 git('init','-q');git('config','core.autocrlf','false');
 fs.writeFileSync(path.join(root,'tool'),'same bytes\n');fs.writeFileSync(path.join(root,'text'),'one\n');
 git('add','.');const blob=bytes=>execFileSync('git',['hash-object','-w','--stdin'],{cwd:root,input:bytes,encoding:'utf8'}).trim();
 const link=bytes=>git('update-index','--add','--cacheinfo','120000,'+blob(bytes)+',link');
 link(Buffer.from([255,65]));git('-c','user.name=fixture','-c','user.email=fixture@example.com','commit','-qm','baseline');
 const before=new Map([...baseline(),...filesAt(root,'HEAD')]);
 git('update-index','--chmod=+x','tool');fs.writeFileSync(path.join(root,'text'),'one\r\n');git('add','text');link(Buffer.from([254,65]));
 git('-c','user.name=fixture','-c','user.email=fixture@example.com','commit','-qm','change entry kinds and bytes');
 const after=new Map([...baseline(),...filesAt(root,'HEAD')]);const changed=diff(before,after);
 for(const p of ['tool','text','link']){const c=changed.find(x=>x.id==='artifact:'+p);assert.ok(c,p);assert.notEqual(c.before,c.after,p);}
});
test('the self-referential decision ledger must exist and validate even when no artifact changed',()=>{
 const a=baseline(),b=new Map(a);b.delete(DECISIONS);assert.match(verify(a,b).errors.join('\n'),/Invalid architecture decision schema/);
 b.set(DECISIONS,'{"schema":1,"decisions":[],"unvalidated":"value"}');assert.match(verify(a,b).errors.join('\n'),/Invalid architecture decision schema/);
});
