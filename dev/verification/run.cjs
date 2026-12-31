const path = require('node:path');
const {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname,'../..');
const tsc=require('./architecture-paths.cjs').kitCompiler('bin/tsc');
for (const args of [[tsc,'--allowJs','--checkJs','--strict','--noEmit','--target','ES2022','--module','commonjs','dev/verification/gate-policy.cjs'],['dev/verification/check.cjs'],['--test','dev/verification/check.test.cjs','dev/verification/browser.test.cjs','dev/verification/lifecycle.test.cjs','dev/verification/architecture-audit.test.cjs','dev/verification/download.test.cjs']]) {
  const r=spawnSync(process.execPath,args,{cwd:root,stdio:'inherit'});
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error('Verification command failed: '+args[0]+' ('+r.status+')');
}
