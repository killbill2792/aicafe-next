const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {canReuse}=require('./gate-policy.cjs');
test('only successful exact-tree verification can be reused',()=>{
  assert.equal(canReuse({fingerprint:'old',passed:true},'new'),false);
  assert.equal(canReuse({fingerprint:'new',passed:false},'new'),false);
  assert.equal(canReuse(null,'new'),false);
  assert.equal(canReuse({fingerprint:'new',passed:true},'new'),true);
});
test('native lifecycle uses project-scoped hooks and actual setup command',()=>{
  const root=path.resolve(__dirname,'../..'),h=JSON.parse(fs.readFileSync(path.join(root,'.codex/hooks.json'),'utf8'));
  assert.deepEqual(Object.keys(h.hooks),['SessionStart','Stop']);
  for(const event of Object.values(h.hooks))assert.match(event[0].hooks[0].command,/\.codex\/lifecycle\.cjs/);
  const toml=fs.readFileSync(path.join(root,'.codex/environments/environment.toml'),'utf8');assert.match(toml,/\[setup\]\nscript = "node dev\/verification\/kit\.cjs bootstrap"/);
});
