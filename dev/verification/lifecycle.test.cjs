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
  for(const event of Object.values(h.hooks)){
    assert.match(event[0].hooks[0].command,/\.codex\/lifecycle\.cjs/);
    assert.match(event[0].hooks[0].commandWindows,/Join-Path \(git rev-parse --show-toplevel\) '\.codex\/lifecycle\.cjs'/);
  }
  const toml=fs.readFileSync(path.join(root,'.codex/environments/environment.toml'),'utf8').replace(/\r\n/g,'\n');assert.match(toml,/\[setup\]\nscript = "node dev\/verification\/kit\.cjs bootstrap"/);
});

test('host adapters point to the canonical portable skills without independent policy',()=>{
  const root=path.resolve(__dirname,'../..');
  for(const name of ['aicafe-development','aicafe-correction']){
    const canonical=path.join(root,'.agents','skills',name,'SKILL.md');
    const adapter=path.join(root,'.claude','skills',name,'SKILL.md');
    const content=fs.readFileSync(adapter,'utf8');
    assert.ok(fs.statSync(canonical).isFile());
    assert.ok(fs.lstatSync(adapter).isFile(),'Skill adapter must be a real file, not a symlink');
    assert.match(content.replace(/\r\n/g,'\n'),new RegExp('^---\\nname: '+name+'\\ndescription: .+\\n---\\n'));
    assert.ok(content.includes('.agents/skills/'+name+'/SKILL.md'),'Adapter must reference canonical skill');
    assert.match(content,/single source of truth/);
  }
  assert.match(fs.readFileSync(path.join(root,'.cursor/rules/aicafe.mdc'),'utf8'),/AGENTS\.md and DEVELOPMENT\.md/);
  assert.match(fs.readFileSync(path.join(root,'dev/verification/HOSTS.md'),'utf8'),/GitHub-connector-only|GitHub connector only/);
});
