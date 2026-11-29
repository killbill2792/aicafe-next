const test=require('node:test');
const assert=require('node:assert/strict');
const {loopback}=require('./browser.cjs');
test('browser harness accepts loopback only',()=>{
  for(const u of ['http://localhost:3000','http://127.0.0.1:3000','http://[::1]:3000'])assert.doesNotThrow(()=>loopback(u));
  for(const u of ['https://example.com','http://localhost.example.com','file:///tmp/x','http://user:pass@localhost','http://192.168.1.1'])assert.throws(()=>loopback(u));
});
