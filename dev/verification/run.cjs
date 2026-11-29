const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname,'../..');
const out = fs.mkdtempSync(path.join(os.tmpdir(),'cafe-owned-'));
function run(args,extra={}) {
  const r=spawnSync(process.execPath,args,{cwd:root,stdio:'inherit',env:{...process.env,...extra}});
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error('Verification command failed: '+args[0]+' ('+r.status+')');
}
try {
  run(['dev/verification/check.cjs']);
  run(['--test','dev/verification/check.test.cjs']);
  run([require.resolve('typescript/bin/tsc'),'--strict','--target','ES2022','--module','commonjs','--rootDir','lib','--outDir',out,
    'lib/calc/money.ts','lib/calc/alexPricingMath.ts','lib/calc/statementReconciliation.ts','lib/externalData/pages.ts']);
  run(['--test','dev/verification/owned.test.cjs'],{OWNED_BUILD:out});
} finally {
  fs.rmSync(out,{recursive:true,force:true});
}
