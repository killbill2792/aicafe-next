const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {chromium,devices}=require('playwright');
function loopback(value){
  const u=new URL(value);
  if(!['http:','https:'].includes(u.protocol)||!['127.0.0.1','localhost','[::1]'].includes(u.hostname)||u.username||u.password)throw Error('Browser verification accepts only local loopback app URLs');
  return u.href;
}
async function inspect(url,out,fixture){
  url=loopback(url);fs.mkdirSync(out,{recursive:true,mode:0o700});
  const browser=await chromium.launch({headless:true});
  try{
    for(const [label,options] of [['desktop',{viewport:{width:1280,height:900}}],['mobile',devices['iPhone 13']]]){
      const ctx=await browser.newContext({...options,reducedMotion:'reduce',serviceWorkers:'block'});
      try{
        await ctx.route('**/*',async route=>{try{loopback(route.request().url());await route.continue();}catch{await route.abort();}});
        const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
        await ctx.tracing.start({screenshots:true,snapshots:true,sources:false});
        try{
          const response=await page.goto(url,{waitUntil:'domcontentloaded'});assert.ok(response?.ok(),'HTTP '+response?.status());loopback(page.url());
          if(fixture){
            await page.keyboard.press('Tab');
            assert.equal(await page.getByRole('button',{name:'Verify outcome'}).evaluate(el=>el===document.activeElement),true,'button keyboard focus');
            await page.keyboard.press('Enter');
            await page.getByRole('status').getByText('Verified outcome').waitFor();
          }
          const metrics=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,title:document.title,headings:[...document.querySelectorAll('h1')].length,buttons:document.querySelectorAll('button').length,reducedMotion:matchMedia('(prefers-reduced-motion: reduce)').matches}));
          await page.screenshot({path:path.join(out,label+'.png'),fullPage:true});
          fs.writeFileSync(path.join(out,label+'.json'),JSON.stringify({url:page.url(),metrics,errors},null,2));
          assert.deepEqual(errors,[]);assert.ok(metrics.scrollWidth<=metrics.width+1,'horizontal overflow');assert.equal(metrics.reducedMotion,true);
          if(fixture){const size=await page.getByRole('button',{name:'Verify outcome'}).boundingBox();assert.ok(size.width>=44&&size.height>=44,'fixture control target');}
          console.log(label+' real Chromium screenshot and trace captured; '+JSON.stringify(metrics));
        }finally{await ctx.tracing.stop({path:path.join(out,label+'.zip')});}
      }finally{await ctx.close();}
    }
  }finally{await browser.close();}
}
async function main(){
  const [mode,out,url]=process.argv.slice(2);
  if(mode==='inspect')return inspect(url,out,false);
  if(mode!=='smoke')throw Error('browser smoke or inspect <loopback URL>');
  // A development-only browser harness fixture; not application or product acceptance evidence.
  const server=http.createServer((req,res)=>{res.setHeader('content-type','text/html');res.end('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kit smoke</title><style>body{font:1rem system-ui;margin:1rem;color:#111;background:#fff}button{min-height:44px;padding:8px 16px;background:#fff;color:#111;border:2px solid #333}button:focus-visible{outline:3px solid #005fcc}</style><main><h1>Browser verification fixture</h1><button onclick="document.querySelector(\'[role=status]\').textContent=\'Verified outcome\'">Verify outcome</button><p role="status">Pending</p></main></html>');});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  try{await inspect('http://127.0.0.1:'+server.address().port,out,true);}finally{await new Promise(resolve=>server.close(resolve));}
}
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});
module.exports={loopback,inspect};
