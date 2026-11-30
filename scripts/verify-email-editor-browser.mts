// Isolated admin Vite server at 3944; API requests intercepted, no mail sent.
import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
import {EMAIL_TEMPLATES,SAMPLE_VALUES,plainTemplateHtml,renderEmailTemplate} from '../apps/api/src/services/email-notifications/templates.ts';
const browser=await chromium.launch({headless:true});
const def=EMAIL_TEMPLATES.auth_recovery!;
const original={type:'auth_recovery',...def,htmlBody:plainTemplateHtml(def.body),version:0,custom:false};let row={...original};let saved=false;
try{
 const context=await browser.newContext({viewport:{width:1280,height:900}});const jwt=`e30.${Buffer.from(JSON.stringify({sub:'test',realm:'admin',role:'super_admin'})).toString('base64url')}.test`;
 await context.addInitScript(token=>localStorage.setItem('ruostack_admin_session',JSON.stringify({access:token,refresh:'test',generation:'test'})),jwt);
 await context.route('http://127.0.0.1:3901/**',async route=>{const req=route.request(),path=new URL(req.url()).pathname;
  if(path.endsWith('/preview')){const data=req.postDataJSON();const rendered=renderEmailTemplate(row.type,SAMPLE_VALUES,data);return route.fulfill({json:{...rendered,html:rendered.html+'<script>window.previewExecuted=true;parent.document.body.innerHTML="compromised"</script><img src="bad:" onerror="window.previewExecuted=true">'}});}
  if(path.endsWith('/save')){const data=req.postDataJSON();assert.ok(data.htmlBody.includes('Preview headline'));saved=true;row={...row,...data,version:row.version+1,custom:true};return route.fulfill({json:row});}
  if(path.endsWith('/reset')){assert.equal(req.postDataJSON().version,row.version);row={...original,version:row.version+1};return route.fulfill({json:{ok:true}});}
  if(path.endsWith('/email/templates'))return route.fulfill({json:{variables:['name','action_url'],templates:[row]}});
  return route.fulfill({json:{rows:[],total:0,unread:0}});
 });
 const page=await context.newPage();await page.goto('http://127.0.0.1:3944/notifications');await page.getByRole('button',{name:'Templates',exact:true}).click();await page.getByLabel('HTML body').fill('<table width="100%"><tr><td><h1 style="color:#123456">Preview headline {{name}}</h1><a href="{{action_url}}">Reset password</a></td></tr></table>');await page.getByRole('button',{name:'Preview',exact:true}).click();const frame=page.frameLocator('iframe[title="Email preview"]');await frame.getByRole('heading',{name:'Preview headline Sample user'}).waitFor();assert.equal(await page.locator('iframe').getAttribute('sandbox'),'');assert.equal(await frame.getByText('Reset password',{exact:true}).getAttribute('href'),null);const iframe=page.frames().find(f=>f.url()==='about:srcdoc')!;assert.equal(await iframe.evaluate(()=>Boolean((window as any).previewExecuted)),false);assert.equal(await iframe.evaluate(()=>{try{return parent.document.body.textContent}catch{return 'blocked'}}),'blocked');
 await page.getByRole('button',{name:'Mobile',exact:true}).click();assert.ok((await page.locator('iframe').boundingBox())!.width<=360);await page.getByRole('button',{name:'Plain text',exact:true}).click();await page.getByText('Preview headline Sample user',{exact:false}).last().waitFor();await page.getByLabel('Subject').fill('Edited subject');assert.equal(await page.locator('iframe').count(),0);await page.getByRole('button',{name:'Save template',exact:true}).click();await page.getByText(/Template saved/).waitFor();assert.ok(saved);await page.getByRole('button',{name:'Restore original',exact:true}).click();await page.getByText('Original template restored.').waitFor();assert.equal(await page.getByLabel('HTML body').inputValue(),original.htmlBody);
 await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));console.log('PASS: rendered sample HTML, sandbox/script isolation, mobile width, stale preview invalidation, save and restore.');await context.close();
}finally{await browser.close();}
