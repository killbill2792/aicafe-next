const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {check} = require('./check.cjs');

test('architecture gate permits declared public connections and rejects private, quarantined, dev and unmapped imports', t => {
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
    {id:'q',block:'application',status:'quarantined',paths:['old.ts'],evidence:'fixture'}],
    publicInterfaces:['api.ts'],connections:[{from:'app.ts',to:'api.ts',reason:'fixture public contract'}]};
  assert.deepEqual(check(root,tracked,map).errors,[]);
  assert.match(check(root,tracked,{...map,connections:[]}).errors.join('\n'),/Cross-block/);
  write('app.ts','export {old} from "./old"; import("./dev/verification/helper");');
  const errors=check(root,tracked,map).errors.join('\n');
  assert.match(errors,/Quarantined source used/);
  assert.match(errors,/Runtime imports verification/);
  write('unknown.ts','export const z=1;');
  assert.match(check(root,[...tracked,'unknown.ts'],map).errors.join('\n'),/Unmapped source/);
});
