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
  assert.match(result.diagnostic,/DevTools listening/);
  assert.equal(result.ready,false);
});

test('Linux probe waits for delayed readiness and stops on the actual marker',{skip:process.platform!=='linux',timeout:12000},async()=>{
  const {probeProcess}=require('./bombadil-smoke.cjs');
  const script=`setTimeout(()=>console.log('DevTools listening on ws://127.0.0.1:1234'),3200);setInterval(()=>{},1000);`;
  const result=await probeProcess(process.execPath,['-e',script],process.env,8000,'DevTools listening on ws://');
  assert.equal(result.ready,true);
  assert.match(result.diagnostic,/DevTools listening on ws:\/\//);
});
test('Linux probe does not mistake DBus diagnostics for readiness',{skip:process.platform!=='linux',timeout:10000},async()=>{
  const {probeProcess}=require('./bombadil-smoke.cjs');
  const result=await probeProcess(process.execPath,['-e',"console.error('Failed to connect to the bus');setInterval(()=>{},1000)"],process.env,1000,'DevTools listening on ws://');
  assert.equal(result.ready,false);
  assert.match(result.diagnostic,/Failed to connect to the bus/);
});
