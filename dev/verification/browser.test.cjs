const test=require('node:test');
const assert=require('node:assert/strict');
const {loopback}=require('./browser.cjs');
test('browser harness accepts loopback only',()=>{
  for(const u of ['http://localhost:3000','http://127.0.0.1:3000','http://[::1]:3000'])assert.doesNotThrow(()=>loopback(u));
  for(const u of ['https://example.com','http://localhost.example.com','file:///tmp/x','http://user:pass@localhost','http://192.168.1.1'])assert.throws(()=>loopback(u));
});

test('Linux sandbox probe terminates descendants holding its output pipes',{skip:process.platform!=='linux',timeout:10000},async()=>{
  const {probeProcess}=require('./bombadil-smoke.cjs');
  // The child outlives its parent and inherits the output pipes, just as browser
  // descendants can. The probe deadline must kill the whole isolated group.
  const script=`const cp=require('node:child_process');cp.spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'inherit'});console.log('DevTools listening');`;
  const result=await probeProcess(process.execPath,['-e',script],process.env,1000);
  assert.match(result,/DevTools listening/);
});
