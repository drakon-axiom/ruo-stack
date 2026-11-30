// Run against an isolated brand-web Vite server configured with
// VITE_SUPABASE_URL=https://account-test.supabase.co VITE_SUPABASE_ANON_KEY=test-anon.
// All Auth requests are intercepted; no real account or email is created.
import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';
const base=process.env.ACCOUNT_TEST_BASE_URL||'http://127.0.0.1:3943';
const browser=await chromium.launch({headless:true});
const user=id=>({id,aud:'authenticated',role:'authenticated',email:`${id}@example.test`,app_metadata:{provider:'email',providers:['email']},user_metadata:{},identities:[],created_at:new Date().toISOString()});
const issuedAt=Math.floor(Date.now()/1000);
const jwt=id=>`${Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url')}.${Buffer.from(JSON.stringify({sub:id,aud:'authenticated',role:'authenticated',exp:issuedAt+3600,iat:issuedAt,session_id:'session-test'})).toString('base64url')}.signature`;
const session=id=>({access_token:jwt(id),refresh_token:'test-refresh-token',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user:user(id)});
async function pageWithAuth({oldSession=false,failCallback=false}={}){
 const context=await browser.newContext();if(oldSession)await context.addInitScript(s=>localStorage.setItem('sb-account-test-auth-token',JSON.stringify(s)),session('existing-a'));
 const counts={verify:0,update:0};await context.route('https://account-test.supabase.co/auth/v1/**',async route=>{
  const req=route.request();if(req.url().endsWith('/verify')){counts.verify++;assert.equal(req.method(),'POST');return route.fulfill({json:session('invited-b')});}
  if(req.url().endsWith('/user')&&req.method()==='PUT'){counts.update++;return route.fulfill({json:user('invited-b')});}
  if(req.url().endsWith('/user')){if(failCallback&&req.headers().authorization===`Bearer ${jwt('invited-b')}`)return route.fulfill({status:401,json:{msg:'Invalid token'}});return route.fulfill({json:user(req.headers().authorization===`Bearer ${jwt('existing-a')}`?'existing-a':'invited-b')});}
  return route.fulfill({json:{}});
 });return {context,page:await context.newPage(),counts};
}
try{
 const first=await pageWithAuth();await first.page.goto(`${base}/email-link#type=invite&token_hash=test-hash`);await first.page.getByRole('heading',{name:'Accept your invitation'}).waitFor();assert.equal(first.counts.verify,0);await first.page.getByRole('button',{name:'Continue',exact:true}).click();await first.page.getByRole('button',{name:'Create password',exact:true}).waitFor();assert.equal(first.counts.verify,1);
 const other=await first.context.newPage();await other.goto(base+'/login');await other.evaluate(s=>{const c=new BroadcastChannel('sb-account-test-auth-token');c.postMessage({event:'SIGNED_IN',session:s});setTimeout(()=>c.close(),100);},session('existing-a'));await first.page.getByRole('link',{name:'Request a new password link'}).waitFor();assert.equal(await first.page.getByRole('button',{name:'Create password',exact:true}).count(),0);await first.context.close();
 const bad=await pageWithAuth({oldSession:true,failCallback:true});await bad.page.goto(`${base}/create-password#access_token=${jwt('invited-b')}&refresh_token=test-refresh&expires_in=3600&token_type=bearer&type=invite`);await bad.page.getByRole('link',{name:'Request a new password link'}).waitFor();assert.equal(await bad.page.getByRole('button',{name:'Create password',exact:true}).count(),0);assert.equal(bad.counts.update,0);await bad.context.close();
 const legacy=await pageWithAuth();await legacy.page.goto(`${base}/#access_token=${jwt('invited-b')}&refresh_token=test-refresh&expires_in=3600&token_type=bearer&type=invite`);await legacy.page.getByRole('button',{name:'Create password',exact:true}).waitFor();await legacy.page.getByLabel('New password',{exact:true}).fill('Test-password-123!');await legacy.page.getByLabel('Confirm password',{exact:true}).fill('Test-password-123!');await legacy.page.getByRole('button',{name:'Create password',exact:true}).click();await legacy.page.waitForURL('**/app/account');assert.equal(legacy.counts.update,1);await legacy.context.close();
 console.log('PASS: explicit verification, account-switch rejection, failed callback isolation, legacy invite password completion.');
}finally{await browser.close();}
