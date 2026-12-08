const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const cp=require('node:child_process');
// The Linux CI probe owns an isolated process group. A timeout must stop
// Chromium descendants as well as the parent before deleting the profile.
function probeProcess(command,args,env,timeout=20000,readyMarker=null){
  return new Promise((resolve,reject)=>{
    const child=cp.spawn(command,args,{env,detached:true,stdio:['ignore','pipe','pipe']});
    let diagnostic='',ready=false;
    const collect=chunk=>{
      diagnostic=(diagnostic+chunk.toString()).slice(-65536);
      if(readyMarker&&!ready&&diagnostic.includes(readyMarker)){
        ready=true;
        try{killGroup();}catch(error){reject(error);}
      }
    };
    const killGroup=()=>{
      if(!child.pid)return;
      try{process.kill(-child.pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}
    };
    child.stdout.on('data',collect);child.stderr.on('data',collect);
    const timer=setTimeout(()=>{
      try{killGroup();}catch(error){reject(error);}
    },timeout);
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('close',()=>{
      clearTimeout(timer);
      try{killGroup();resolve({diagnostic,ready});}catch(error){reject(error);}
    });
  });
}
async function main(){
  const [binary,chrome,output]=process.argv.slice(2);fs.mkdirSync(output,{recursive:true});assert.ok(fs.existsSync(chrome),'Pinned Playwright Chromium missing: '+chrome);
  const spec=path.join(output,'invariant.ts');fs.writeFileSync(spec,'import { always } from "@antithesishq/bombadil";\nimport { extract, actions, registerCustomAction } from "@antithesishq/bombadil/browser";\nconst value = extract(s => s.document.querySelector("h1")?.textContent ?? "");\nexport const visibleTitle = always(() => value.current !== "BROKEN");\nconst clickButton = registerCustomAction("clickButton", async (document) => { document.querySelector("button")?.click(); });\nexport const drive = actions(() => [clickButton()]);\n');
  let broken=true,clicks=0;
  const server=http.createServer((req,res)=>{if(req.method==='POST'&&req.url==='/action'){clicks++;res.writeHead(204);res.end();return;}res.setHeader('content-type','text/html');res.end('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Development fixture</title><h1>'+(broken?'BROKEN':'Corrected')+'</h1><button onclick="fetch(\'/action\',{method:\'POST\'}).then(()=>this.textContent=\'Clicked\')">Test action</button></html>');});
  const env={PATH:process.env.PATH,HOME:output,CHROME:chrome,TMPDIR:process.env.TMPDIR||require('node:os').tmpdir(),NO_COLOR:'1'};
  // GitHub's ephemeral Ubuntu runner can deny Chromium namespace sandboxing.
  // Diagnose with the exact pinned browser; only the synthetic loopback fixture may use the runner exception.
  const launchArgs=[];
  if(process.platform==='linux'&&process.env.GITHUB_ACTIONS==='true'){
    const profile=fs.mkdtempSync(path.join(output,'chrome-probe-'));
    try{
      // Shared CI hosts may need longer than three seconds to start Chromium.
      // Stop immediately on real readiness; a deadline without readiness is not success.
      const {diagnostic,ready}=await probeProcess(chrome,['--headless','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],env,20000,'DevTools listening on ws://');
      if(!ready){
        console.log('Pinned Chromium sandbox probe: '+diagnostic.slice(-2000));
        if(!/sandbox|namespace|operation not permitted|permission denied/i.test(diagnostic))throw Error('Pinned Chromium did not reach DevTools within the 20s startup window or exited early; not an authorized sandbox exception');
        launchArgs.push('--no-sandbox');console.log('CI-only Chromium sandbox exception for synthetic loopback fixture; no secrets or production traffic');
      }
    }finally{await fs.promises.rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:100});}
  }
  // Do not start a listening server until the probe and its cleanup succeed.
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  const url='http://127.0.0.1:'+server.address().port;
  const drive=label=>new Promise((resolve,reject)=>{
    const trace=path.join(output,label+'.trace');
    const child=cp.spawn(binary,['browser','test','--headless',...launchArgs,'--time-limit','30s','--exit-on-violation','--output-path',trace,url,spec],{env,stdio:['ignore','pipe','pipe']});
    let log='';child.stdout.on('data',b=>{log+=b;});child.stderr.on('data',b=>{log+=b;});child.once('error',reject);child.once('close',code=>{process.stdout.write(log);resolve({code,log,trace});});
  });
  try{
    const fail=await drive('broken');assert.equal(fail.code,2,'Broken fixture must exit with actual property violation (2)');assert.match(fail.log,/visibleTitle|visible_title/,'Must be a real property violation, not launch failure');assert.ok(fs.existsSync(fail.trace));
    broken=false;clicks=0;
    const pass=await drive('corrected');assert.equal(pass.code,0,'Corrected fixture must pass');assert.ok(fs.existsSync(pass.trace));assert.ok(clicks>0,'Custom action must produce an independent local server receipt');console.log('Bombadil action receipts: '+clicks);
    console.log('Bombadil real browser invariant: defect detected, repaired fixture passes; traces retained at '+output);
  }finally{await new Promise(resolve=>server.close(resolve));}
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
module.exports={probeProcess};
