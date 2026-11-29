const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {download}=require('./formal.cjs');
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
test('pinned development download retries transient upstream failure, then verifies bytes; no retry on corrupt bytes',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'aicafe-download-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let attempts=0;const server=http.createServer((req,res)=>{attempts++;if(attempts===1){res.writeHead(503);res.end('temporary');return;}res.end('artifact');});
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});t.after(()=>new Promise(resolve=>server.close(resolve)));
 const url='http://127.0.0.1:'+server.address().port+'/pinned',dest=path.join(root,'artifact');
 await download(url,dest,sha('artifact'));assert.equal(attempts,2);assert.equal(fs.readFileSync(dest,'utf8'),'artifact');
 await download(url,dest,sha('artifact'));assert.equal(attempts,2,'valid cached file reused');
 const invalid=path.join(root,'invalid');await assert.rejects(download(url,invalid,sha('different')),/Integrity mismatch/);assert.equal(attempts,3,'checksum mismatch not retried');assert.equal(fs.existsSync(invalid),false);assert.deepEqual(fs.readdirSync(root),['artifact']);
});
