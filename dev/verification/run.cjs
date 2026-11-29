const path = require('node:path');
const {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname,'../..');
for (const args of [['dev/verification/check.cjs'],['--test','dev/verification/check.test.cjs','dev/verification/browser.test.cjs']]) {
  const r=spawnSync(process.execPath,args,{cwd:root,stdio:'inherit'});
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error('Verification command failed: '+args[0]+' ('+r.status+')');
}
