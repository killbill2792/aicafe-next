const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {diff,verify,filesAt}=require('./architecture-audit.cjs'),{check}=require('./check.cjs');
const POLICY='dev/verification/architecture-authorities.json',DECISIONS='dev/verification/architecture-decisions.json',MAP='dev/verification/feature-map.json';
const baseline=()=>new Map([[POLICY,fs.readFileSync(path.join(__dirname,'architecture-authorities.json'),'utf8')],[DECISIONS,'{"schema":1,"decisions":[]}'],[MAP,JSON.stringify({schema:1,features:[{id:'app',block:'application',status:'active',roots:['app/'],paths:[],evidence:'fixture'}],connections:[],publicInterfaces:[],excludedPaths:[]})]]);
const ids=(a,b)=>diff(a,b).map(c=>c.id);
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
test('ordinary same-block code, dev-only dependencies and test files do not require architectural decision',()=>{
 const a=baseline(),b=new Map(a);b.set('app/math.ts','export const sum=(a:number,b:number)=>a+b');b.set('package.json',JSON.stringify({devDependencies:{vitest:'1.0.0'}}));b.set('app/math.test.ts','import {x} from "another-test-tool"');assert.deepEqual(verify(a,b).errors,[]);
});

test('actual cross-block use and alias resolution are independently inventoried',()=>{
 const a=baseline(),b=new Map(a),m=JSON.parse(b.get(MAP));m.features.push({id:'ai',block:'ai',status:'active',roots:['src/ai/'],paths:[],evidence:'fixture'});m.publicInterfaces=['src/ai/api.ts'];m.connections=[{from:'application',to:'src/ai/api.ts',inputs:'id',outputs:'events',identity:'tenant',errors:'error',reason:'composition',replacementImpact:'adapt caller'}];a.set(MAP,JSON.stringify(m));a.set('src/ai/api.ts','export type Run={id:string};');a.set('tsconfig.json','{"compilerOptions":{"baseUrl":".","paths":{"@ai/*":["src/ai/*"]}}}');const c=new Map(a);c.set('app/use.ts','import type {Run} from "@ai/api";');assert.deepEqual(ids(a,c),['cross-block-use:application->src/ai/api.ts']);
});
test('a previously approved decision cannot be altered or reused to cover a different delta',()=>{
 const a=baseline(),b=new Map(a);b.set('package.json','{"dependencies":{"x":"1"}}');const d={id:'first',title:'Dependency decision',owner:'application',necessity:'Missing native feature',ownership:'App only',replacementImpact:'Replace adapter',authorization:'Approved scope',capabilities:['identity-and-session-mapping'],nativeAlternatives:[{name:'Native',reference:'https://example.com',result:'Observed missing feature'}],evidence:[{path:'test/fixture.ts',observation:'Test failure and comparison'}],changes:diff(a,b)};b.set(DECISIONS,JSON.stringify({schema:1,decisions:[d]}));assert.deepEqual(verify(a,b).errors,[]);const c=new Map(b);c.set('package.json','{"dependencies":{"x":"2"}}');assert.match(verify(b,c).errors.join('\n'),/Unreviewed architectural change/);d.necessity='Changed after review';c.set(DECISIONS,JSON.stringify({schema:1,decisions:[d]}));assert.match(verify(b,c).errors.join('\n'),/immutable/);
});

test('routine client components inside the presentation owner do not require material architecture approval',()=>{
 const a=baseline(),b=new Map(a),map=JSON.parse(a.get(MAP));map.features.push({id:'presentation',block:'presentation',status:'active',roots:['src/presentation/'],paths:[],evidence:'fixture'});a.set(MAP,JSON.stringify(map));b.set(MAP,a.get(MAP));b.set('src/presentation/component.tsx','"use client"; export function Label(){return <span>Hello</span>}');assert.deepEqual(verify(a,b).errors,[]);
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
test('review regression: real Git snapshot inventories Terraform, Kubernetes and other service manifests, without dev/test configs',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'infra-audit-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const {execFileSync}=require('node:child_process');const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'});
 git('init','-q');git('-c','user.name=fixture','-c','user.email=fixture@example.com','commit','--allow-empty','-qm','baseline');
 const base=git('rev-parse','HEAD').trim();
 const manifests={'infra/main.tf':'resource "example_service" "api" {}','deploy/deployment.yaml':'apiVersion: apps/v1\nkind: Deployment','ops/service.hcl':'service { name = "api" }','deploy/main.bicep':'resource svc "Example/service@1" = {}','infra/service.json':'{"kind":"service"}','supabase/config.toml':'[api]\nenabled=true','ops/Containerfile':'FROM scratch','ops/worker.service':'[Service]\nExecStart=/app/worker'};
 for(const [p,body] of Object.entries({...manifests,'dev/verification/fixture.yaml':'kind: Deployment','tests/fixture.tf':'resource "test" "x" {}','app/math.test.ts':'export const x=1'})){fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true});fs.writeFileSync(path.join(root,p),body);}
 const a=baseline(),b=new Map([...a,...filesAt(root)]);assert.deepEqual(filesAt(root,base),new Map());
 for(const p of Object.keys(manifests)){assert.ok(b.has(p),p);assert.ok(ids(a,b).includes('service-or-data-config:'+p),p);}
 assert.ok(!b.has('dev/verification/fixture.yaml'));assert.ok(!b.has('tests/fixture.tf'));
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
 assert.ok(!b.has('dev/verification/fixture.py'));assert.ok(!b.has('tests/fixture.py'));
 git('add','.');git('-c','user.name=fixture','-c','user.email=fixture@example.com','commit','-qm','foreign sources');
 const c=new Map([...a,...filesAt(root,'HEAD')]);assert.deepEqual(diff(b,c),[]);
 fs.writeFileSync(path.join(root,'opaque.bin'),Buffer.from([0xfe,0x80,0x00]));const d=new Map([...a,...filesAt(root)]);assert.ok(ids(c,d).includes('runtime-artifact:opaque.bin'),'different invalid UTF-8 bytes must not collide');
});
test('package startup commands, overrides and unfamiliar files are review candidates; ordinary test command is not',()=>{
 const a=baseline(),b=new Map(a);b.set('package.json',JSON.stringify({scripts:{start:'python service.py',test:'node --test'},overrides:{some:'2'}}));b.set('.github/workflows/deploy-new.yml','name: deployment');b.set('new-service.custom','a configuration of an unknown format');
 assert.deepEqual(ids(a,b),['package-command:package.json:start','package-runtime-config:package.json:overrides','service-or-data-config:.github/workflows/deploy-new.yml','unclassified-artifact:new-service.custom']);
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
 assert.ok(ids(a,b).includes('endpoint:app/fixtures/route.ts'));assert.ok(!b.has('tests/route.ts'));assert.ok(!b.has('app/real.test.ts'));
});
test('review regression: benign unknown artifact can have concise exact-fingerprint nonmaterial evidence, but real structural changes cannot use it',()=>{
 const a=baseline(),b=new Map(a);b.set('public/logo.svg','<svg>logo</svg>');
 const changes=diff(a,b);assert.equal(changes.length,1);assert.equal(changes[0].nonMaterialEligible,true);assert.match(verify(a,b).errors.join('\n'),/Unreviewed architectural change/);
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

test('review regression: existing runtime command, delegated script and package entry field override misleading test names',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'runtime-entry-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const {execFileSync}=require('node:child_process');const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'});
 git('init','-q');
 const initial={'package.json':JSON.stringify({scripts:{start:'node server.test.js',build:'npm run test:serve', 'test:serve':'tsx "./tests/server.ts"',test:'node --test tests/unit.test.js'},main:'./tests/library.js'}),'server.test.js':'export const x=1;','tests/server.ts':'export const x=1;','tests/library.js':'export const x=1;','tests/unit.test.js':'import "test-only";','Dockerfile':'FROM node:22\nCMD ["node", "fixtures/daemon.js"]','fixtures/daemon.js':'export const x=1;'};
 for(const [p,body] of Object.entries(initial)){fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true});fs.writeFileSync(path.join(root,p),body);}
 git('add','.');git('-c','user.name=fixture','-c','user.email=fixture@example.com','commit','-qm','baseline');
 const base=git('rev-parse','HEAD').trim(),a=new Map([...baseline(),...filesAt(root,base)]);
 for(const p of ['server.test.js','tests/server.ts','tests/library.js','fixtures/daemon.js'])assert.ok(a.has(p),p);
 assert.ok(!a.has('tests/unit.test.js'));
 for(const p of ['server.test.js','tests/server.ts','tests/library.js','fixtures/daemon.js'])fs.writeFileSync(path.join(root,p),'import "new-wire"; fetch(process.env.SERVICE_URL);');
 fs.writeFileSync(path.join(root,'tests/unit.test.js'),'import "test-only-new";');
 const b=new Map([...baseline(),...filesAt(root)]),changes=diff(a,b);
 for(const p of ['server.test.js','tests/server.ts','tests/library.js','fixtures/daemon.js'])assert.ok(changes.some(c=>c.id==='transport:'+p),p);
 assert.ok(changes.some(c=>c.id.startsWith('external-interface:')&&c.id.endsWith(':new-wire')));
 assert.ok(changes.some(c=>c.id.startsWith('runtime-env:')&&c.id.endsWith(':SERVICE_URL')));
 assert.ok(!changes.some(c=>c.locations.includes('tests/unit.test.js')));
 assert.ok(!changes.some(c=>c.id.startsWith('package-command:')),'runtime command itself did not change');
 const c=new Map(b);c.set('package.json',JSON.stringify({scripts:{start:'node server.test.js',build:'npm run test:serve','test:serve':'tsx tests/new-service.ts',test:'node --test tests/unit.test.js'},main:'./tests/library.js'}));
 assert.ok(ids(b,c).includes('package-command:package.json:test:serve'),'delegated script change is material inventory');
});
test('workspace-local runtime declarations and explicit owned paths are not test exemptions',()=>{
 const a=baseline(),b=new Map(a),m=JSON.parse(b.get(MAP));m.features[0].paths=['tests/owned.ts'];b.set(MAP,JSON.stringify(m));
 b.set('services/worker/package.json',JSON.stringify({scripts:{start:'node worker.test.js'}}));b.set('services/worker/worker.test.js','import "new-wire";');b.set('tests/owned.ts','fetch(process.env.SERVICE_URL);');b.set('tests/unused.ts','import "test-only";');
 const changes=diff(a,b);assert.ok(changes.some(c=>c.id==='declared-runtime-entry:services/worker/worker.test.js'));assert.ok(changes.some(c=>c.id==='declared-runtime-entry:tests/owned.ts'));assert.ok(!changes.some(c=>c.locations.includes('tests/unused.ts')));
});

test('framework subcommand names do not turn the development directory into a runtime entrypoint',()=>{
 const a=baseline(),b=new Map(a);b.set('package.json',JSON.stringify({scripts:{dev:'next dev',build:'next build',start:'next start',test:'vitest run --exclude "dev/verification/**"'}}));b.set('dev/verification/helper.cjs','import "dev-only";');b.set('dev/verification/package.json','{"scripts":{"start":"node helper.cjs"}}');b.set('tests/unit.ts','import "test-only";');
 const changes=diff(a,b);assert.ok(!changes.some(c=>c.locations.some(p=>p.startsWith('dev/verification/')&&p!==MAP||p==='tests/unit.ts')));
 const c=new Map(b);c.set('package.json',JSON.stringify({scripts:{start:'cd tests && node unit.ts'}}));assert.ok(ids(b,c).includes('declared-runtime-entry:tests/unit.ts'));
});

test('review regression: workspace name delegation finds actual test-root package and unchanged runtime targets',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'workspace-runtime-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const {execFileSync}=require('node:child_process');const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'});
 git('init','-q');
 const files={'package.json':JSON.stringify({workspaces:['tests/*'],scripts:{start:'npm run serve --workspace worker',test:'npm run test --workspace test-only'}}),'tests/worker/package.json':JSON.stringify({name:'worker',scripts:{serve:'node server.test.js',test:'node --test unit.test.js'}}),'tests/worker/server.test.js':'export const x=1;','tests/worker/lib.ts':'export const x=1;','tests/worker/unit.test.js':'import "test-only";','tests/test-only/package.json':JSON.stringify({name:'test-only',scripts:{test:'node --test unit.test.js'}}),'tests/test-only/unit.test.js':'import "test-only";'};
 for(const [p,body] of Object.entries(files)){fs.mkdirSync(path.dirname(path.join(root,p)),{recursive:true});fs.writeFileSync(path.join(root,p),body);}
 git('add','.');git('-c','user.name=fixture','-c','user.email=fixture@example.com','commit','-qm','workspace baseline');
 const base=git('rev-parse','HEAD').trim(),a=new Map([...baseline(),...filesAt(root,base)]);
 for(const p of ['tests/worker/package.json','tests/worker/server.test.js','tests/worker/lib.ts'])assert.ok(a.has(p),p);
 for(const p of ['tests/worker/unit.test.js','tests/test-only/package.json','tests/test-only/unit.test.js'])assert.ok(!a.has(p),p);
 fs.writeFileSync(path.join(root,'tests/worker/server.test.js'),'import "new-wire"; fetch(process.env.SERVICE_URL);');
 fs.writeFileSync(path.join(root,'tests/worker/lib.ts'),'fetch(process.env.ANOTHER_URL);');
 const b=new Map([...baseline(),...filesAt(root)]),changes=diff(a,b);
 for(const p of ['tests/worker/server.test.js','tests/worker/lib.ts'])assert.ok(changes.some(c=>c.id==='transport:'+p),p);
 assert.ok(!changes.some(c=>c.id.startsWith('package-command:')),'delegated commands did not change');
 assert.ok(!changes.some(c=>c.locations.some(p=>p.includes('test-only')||p.endsWith('unit.test.js'))));
});
test('review regression: browser entry and mapping, other package entry fields and unfamiliar config are inventoried',()=>{
 const a=baseline(),b=new Map(a);b.set('package.json',JSON.stringify({browser:'./tests/client.test.js', 'react-native':'./tests/native.ts',customRuntime:{entry:'./tests/unknown.ts'}}));
 for(const p of ['tests/client.test.js','tests/native.ts','tests/unknown.ts'])b.set(p,'export const x=1;');
 const changes=diff(a,b);for(const id of ['package-runtime-config:package.json:browser','package-runtime-config:package.json:react-native','package-config-candidate:package.json:customRuntime','declared-runtime-entry:tests/client.test.js','declared-runtime-entry:tests/native.ts','declared-runtime-entry:tests/unknown.ts'])assert.ok(changes.some(c=>c.id===id),id);
 const c=new Map(b);c.set('tests/client.test.js','import "new-wire"; fetch(process.env.SERVICE_URL);');assert.ok(ids(b,c).includes('transport:tests/client.test.js'));
 const d=new Map(a);d.set('package.json',JSON.stringify({browser:{'./src/client.js':'./tests/client.test.js'}}));d.set('tests/client.test.js','import "new-wire";');assert.ok(ids(a,d).includes('declared-runtime-entry:tests/client.test.js'));
});

test('review regression: equivalent workspace option/value spellings select the same actual runtime scope',()=>{
 const a=baseline(),forms=['npm run serve -w=worker','npm run serve --workspace=worker','npm run serve -w worker','npm run serve --workspace worker','npm run serve -w="worker"','npm -w=worker run serve','pnpm -F=worker run serve','pnpm --filter=worker run serve','yarn workspace worker serve','npm run serve -w=tests/worker'];
 for(const start of forms){
   const b=new Map(a);
   b.set('package.json',JSON.stringify({workspaces:['tests/*'],scripts:{start}}));
   b.set('tests/worker/package.json',JSON.stringify({name:'worker',scripts:{serve:'node server.test.js'}}));
   b.set('tests/worker/server.test.js','export const x=1;');
   b.set('tests/other/package.json',JSON.stringify({name:'other',scripts:{serve:'node server.test.js'}}));
   b.set('tests/other/server.test.js','export const x=1;');
   const c=new Map(b);c.set('tests/worker/server.test.js','import "new-wire"; fetch(process.env.SERVICE_URL);');c.set('tests/other/server.test.js','fetch(process.env.UNRELATED);');
   const changes=diff(b,c);
   assert.ok(changes.some(x=>x.id==='transport:tests/worker/server.test.js'),start);
   assert.ok(!changes.some(x=>x.locations.includes('tests/other/server.test.js')),start);
   assert.ok(!changes.some(x=>x.id.startsWith('package-command:')),start);
 }
});
test('unresolved workspace selection conservatively retains plausible runtime targets without activating ordinary test scripts',()=>{
 const a=baseline(),b=new Map(a);
 b.set('package.json',JSON.stringify({workspaces:['tests/*'],scripts:{start:'npm run serve --workspace="$TARGET"',test:'npm run test --workspace test-only'}}));
 b.set('tests/worker/package.json',JSON.stringify({name:'worker',scripts:{serve:'node server.test.js'}}));b.set('tests/worker/server.test.js','export const x=1;');
 b.set('tests/test-only/package.json',JSON.stringify({name:'test-only',scripts:{test:'node --test unit.test.js'}}));b.set('tests/test-only/unit.test.js','export const x=1;');
 const c=new Map(b);c.set('tests/worker/server.test.js','fetch(process.env.SERVICE_URL);');c.set('tests/test-only/unit.test.js','import "test-only";');
 assert.ok(ids(b,c).includes('transport:tests/worker/server.test.js'));assert.ok(!diff(b,c).some(x=>x.locations.includes('tests/test-only/unit.test.js')));
 const d=new Map(b);d.set('package.json',JSON.stringify({scripts:{start:'pnpm --filter=worker run serve'}}));const e=new Map(d);e.set('tests/worker/server.test.js','fetch(process.env.SERVICE_URL);');
 assert.ok(ids(d,e).includes('transport:tests/worker/server.test.js'),'repository package name fallback for separate workspace config');
 const disabled=new Map(b);disabled.set('package.json',JSON.stringify({workspaces:['tests/*'],scripts:{start:'npm run serve --workspaces=false'}}));const changed=new Map(disabled);changed.set('tests/worker/server.test.js','fetch(process.env.SERVICE_URL);');
 assert.ok(!ids(disabled,changed).includes('transport:tests/worker/server.test.js'));
});
