const test=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {download,extractLeanArchive}=require('./formal.cjs');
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

test('Linux Lean extraction streams native Zstandard into tar without the zstd executable',{skip:process.platform!=='linux'||typeof require('node:zlib').zstdCompressSync!=='function'},async t=>{
 const cp=require('node:child_process'),zlib=require('node:zlib');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'aicafe-lean-archive-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const src=path.join(root,'source'),dest=path.join(root,'extracted');fs.mkdirSync(src);fs.mkdirSync(dest);
 fs.writeFileSync(path.join(src,'proof.txt'),'pinned Lean fixture');
 const archive=path.join(root,'fixture.tar.zst'),tar=cp.execFileSync('tar',['-cf','-','-C',src,'proof.txt']);
 fs.writeFileSync(archive,zlib.zstdCompressSync(tar));
 // Limit the child's PATH to the tar executable: no external zstd is available.
 const tarPath=cp.execFileSync('sh',['-c','command -v tar'],{encoding:'utf8'}).trim(),bin=path.join(root,'bin');fs.mkdirSync(bin);fs.symlinkSync(tarPath,path.join(bin,'tar'));
 const previous=process.env.PATH;process.env.PATH=bin;
 try{
   await extractLeanArchive(archive,dest);
   assert.equal(fs.readFileSync(path.join(dest,'proof.txt'),'utf8'),'pinned Lean fixture');
   fs.writeFileSync(archive,Buffer.from('invalid zstandard frame'));
   await assert.rejects(extractLeanArchive(archive,dest));
 }finally{process.env.PATH=previous;}
});
