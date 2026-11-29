const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const cp=require('node:child_process');
async function main(){
  const [binary,chrome,output]=process.argv.slice(2);fs.mkdirSync(output,{recursive:true});assert.ok(fs.existsSync(chrome),'Pinned Playwright Chromium missing: '+chrome);
  const spec=path.join(output,'invariant.ts');fs.writeFileSync(spec,'import { always } from "@antithesishq/bombadil";\nimport { extract, actions, registerCustomAction } from "@antithesishq/bombadil/browser";\nconst value = extract(s => s.document.querySelector("h1")?.textContent ?? "");\nexport const visibleTitle = always(() => value.current !== "BROKEN");\nconst clickButton = registerCustomAction("clickButton", async (document) => { document.querySelector("button")?.click(); });\nexport const drive = actions(() => [clickButton()]);\n');
  let broken=true;
  const server=http.createServer((req,res)=>{res.setHeader('content-type','text/html');res.end('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Development fixture</title><h1>'+(broken?'BROKEN':'Corrected')+'</h1><button onclick="this.textContent=\'Clicked\'">Test action</button></html>');});
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  const url='http://127.0.0.1:'+server.address().port;
  const env={PATH:process.env.PATH,HOME:output,CHROME:chrome,TMPDIR:process.env.TMPDIR||require('node:os').tmpdir(),NO_COLOR:'1'};
  const drive=label=>new Promise((resolve,reject)=>{
    const trace=path.join(output,label+'.trace');
    const child=cp.spawn(binary,['browser','test','--headless','--time-limit','8s','--exit-on-violation','--output-path',trace,url,spec],{env,stdio:['ignore','pipe','pipe']});
    let log='';child.stdout.on('data',b=>{log+=b;});child.stderr.on('data',b=>{log+=b;});child.once('error',reject);child.once('close',code=>{process.stdout.write(log);resolve({code,log,trace});});
  });
  try{
    const fail=await drive('broken');assert.equal(fail.code,2,'Broken fixture must exit with actual property violation (2)');assert.match(fail.log,/visibleTitle|visible_title/,'Must be a real property violation, not launch failure');assert.ok(fs.existsSync(fail.trace));
    broken=false;
    const pass=await drive('corrected');assert.equal(pass.code,0,'Corrected fixture must pass');assert.ok(fs.existsSync(pass.trace));
    console.log('Bombadil real browser invariant: defect detected, repaired fixture passes; traces retained at '+output);
  }finally{await new Promise(resolve=>server.close(resolve));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
