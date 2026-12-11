// Real UI-driven smoke test; uses only synthetic images, a fresh browser context,
// and the installed Playwright/pngjs dependencies. No production auth bypass.
// Run from the repository root: node scripts/rc3-browser-smoke.mjs --url http://localhost:8080 --mobile
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
const args=process.argv.slice(2);const value=(k,d)=>args.includes(k)?args[args.indexOf(k)+1]:d;
const url=value('--url','http://localhost:8080/'),origin=new URL(url);const mobile=args.includes('--mobile'),multi=args.includes('--partition'),opfs=args.includes('--require-opfs');
if(!['http:','https:'].includes(origin.protocol)||!['localhost','127.0.0.1','[::1]','ttos-scriptorium.grok.me'].includes(origin.hostname)||origin.username||origin.password)throw Error('Use the local Scriptorium preview or its approved published URL.');
const dir=resolve(value('--out',`../scriptorium-release-evidence/browser-${mobile?'mobile':'desktop'}-${multi?'partition':'single'}`));mkdirSync(dir,{recursive:true});
const truth=[];const paths=[];
// Two strongly defined planar objects at different positions. 2:3 outer ratio.
for(let i=0;i<(multi?2:1);i++){
  const png=new PNG({width:360,height:460});const x=60+i*14,y=64+i*9,w=220,h=330;
  for(let py=0;py<png.height;py++)for(let px=0;px<png.width;px++){
    const o=(py*png.width+px)*4;const inside=px>=x&&px<x+w&&py>=y&&py<y+h;const inner=multi&&px>=x+24&&px<x+w-24&&py>=y+32&&py<y+h-32;
    const color=inner?[33,64,82]:inside?[242,241,238]:[23,25,27];png.data.set([...color,255],o);
  }
  const name=`rc3-synthetic-${i+1}.png`,path=join(dir,name),bytes=PNG.sync.write(png);writeFileSync(path,bytes);paths.push(path);
  truth.push({filename:name,sha256:createHash('sha256').update(bytes).digest('hex'),corners:[{x,y},{x:x+w-1,y},{x:x+w-1,y:y+h-1},{x,y:y+h-1}]});
}
writeFileSync(join(dir,'fixture-truth.json'),JSON.stringify(truth,null,2));
const result={schema:'scriptorium-browser-smoke/1',url:origin.origin+origin.pathname,mode:mobile?'mobile-emulation':'desktop',scenario:multi?'two-source-partition':'single-source-strict',utc:new Date().toISOString(),steps:[],status:'fail',notes:['Synthetic fixtures, not camera-resolution or physical Android testing.','Uses real UI and browser download. Does not bypass auth.']};
const browser=await chromium.launch({headless:!args.includes('--headed')});let page,context;
const record=(name)=>result.steps.push({name,status:'pass'});
try{
  context=await browser.newContext({acceptDownloads:true,...(mobile?{viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true}:{viewport:{width:1440,height:900}}),...(value('--storage-state',null)?{storageState:value('--storage-state',null)}:{})});
  page=await context.newPage();page.setDefaultTimeout(60000);const errors=[];page.on('pageerror',e=>errors.push(String(e.message).slice(0,300)));
  const stage=async name=>page.getByRole('navigation',{name:'Stages'}).getByRole('button',{name,exact:true}).click();
  const button=name=>page.getByRole('button',{name,exact:true});const idle=async()=>page.waitForFunction(()=>document.querySelectorAll('[role="progressbar"]').length===0,{},{timeout:120000});
  await page.goto(url,{waitUntil:'domcontentloaded'});
  const hydrated=()=>page.waitForFunction(()=>{
    const el=document.querySelector('nav[aria-label="Stages"] button');
    return !!el && Object.keys(el).some((key)=>key.startsWith('__reactProps$'));
  });
  await page.getByRole('navigation',{name:'Stages'}).waitFor({timeout:args.includes('--headed')?180000:30000});
  await hydrated();
  record('Application workbench reached (authorized host access)');
  const capabilities=await page.evaluate(async()=>({secureContext:isSecureContext,worker:typeof Worker!=='undefined',compression:typeof CompressionStream!=='undefined',decompression:typeof DecompressionStream!=='undefined',opfsAPI:typeof navigator.storage?.getDirectory==='function'}));result.capabilities=capabilities;
  await stage('Import');const consent=page.getByLabel('Allow Grok to receive a reduced thumbnail for geometric proposals (optional)');await consent.uncheck();
  await page.getByLabel('Import images').setInputFiles(paths);
  await page.getByRole('heading',{name:'Calibrate',exact:true}).waitFor();await idle();record('Originals imported and automatic detection completed with Vision disabled');
  if(multi){await page.getByLabel('Expected boundary count').fill('2');await button('Auto calibrate all').click();await idle();}
  await page.getByText('Advanced calibration',{exact:true}).click();
  await page.getByLabel('Ratio width').fill('2');await page.getByLabel('Ratio height').fill('3');await button('Use ratio').click();await idle();
  // Do not manually fabricate coordinates or lower thresholds. Strict output must be demonstrably correct.
  await stage('Analyze');const passes=page.locator('input[type=range]').first();await passes.focus();await passes.press('Home');if(multi){await passes.press('ArrowRight');await passes.press('ArrowRight');}await button('Run analysis').click();
  await page.getByRole('heading',{name:'Review',exact:true}).waitFor({timeout:180000});await idle();record('Requested numerical analysis passes completed');
  await stage('Finalize');if(multi)await button('Add frame and interior masks').click();
  await button('Freeze plan').click();
  // Freeze moves to Export. Refusal must fail this scenario, not auto-select best effort.
  await page.getByRole('heading',{name:'Export',exact:true}).waitFor({timeout:60000});record('Strict freeze succeeded');
  await page.getByLabel('Include the original files in the archive').check();
  const downloadPromise=page.waitForEvent('download',{timeout:180000});await button('Execute and download').click();const download=await downloadPromise;
  const archive=join(dir,'export.zip');await download.saveAs(archive);assert.equal(await download.failure(),null);record('Complete browser ZIP download saved');
  const verification=spawnSync('python3',['scripts/rc3_verify_archive.py',archive,'--expect-sources',String(paths.length),'--require-originals','--fixture-truth',join(dir,'fixture-truth.json'),...(multi?['--require-partition']:[]),...(opfs?['--require-opfs']:[])],{encoding:'utf8',timeout:120000});
  writeFileSync(join(dir,'archive-verification.json'),verification.stdout||'{}');assert.equal(verification.status,0,verification.stdout||verification.stderr);record('Independent archive, mask, original SHA-256 and ground-truth corner verification');
  const release=button('Release staging file after download');if(await release.isVisible())await release.click();
  await page.reload({waitUntil:'domcontentloaded'});await page.getByRole('navigation',{name:'Stages'}).waitFor();await hydrated();await stage('Import');for(const t of truth)await page.getByText(t.filename,{exact:true}).waitFor();record('Session restoration');
  await button('Start over').click();await button('Clear workspace').click();await page.getByRole('heading',{name:'Originals',exact:true}).waitFor();await idle();
  await page.reload({waitUntil:'domcontentloaded'});await hydrated();await page.getByRole('heading',{name:'Originals',exact:true}).waitFor();for(const t of truth)assert.equal(await page.getByText(t.filename,{exact:true}).count(),0);record('Full workspace reset and reload');
  assert.deepEqual(errors,[],'Unexpected uncaught browser errors');result.status='pass';
}catch(e){result.reason=String(e.message).slice(0,1000);process.exitCode=1;}
finally{if(page)await page.screenshot({path:join(dir,'final-screen.png'),fullPage:false}).catch(()=>{});await browser.close();writeFileSync(join(dir,'browser-smoke.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));}
