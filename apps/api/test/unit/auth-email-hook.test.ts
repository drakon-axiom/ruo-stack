import {expect,it} from 'vitest';
import {Webhook} from 'standardwebhooks';
import {authEmailMessages,verifyAuthEmail} from '../../src/services/email-notifications/auth-hook.ts';
const base={user:{email:'old@test.local',new_email:'new@test.local'},email_data:{email_action_type:'email_change',token:'111111',token_new:'222222',token_hash:'new-email-hash',token_hash_new:'old-email-hash',redirect_to:'https://app.test/reset'}};
it('validates signatures and rejects payload tampering',()=>{const secret=Buffer.alloc(32,5).toString('base64');const body=JSON.stringify(base);const timestamp=new Date();const headers={'webhook-id':'event','webhook-timestamp':String(Math.floor(timestamp.getTime()/1000)),'webhook-signature':new Webhook(secret).sign('event',timestamp,body)};expect(verifyAuthEmail(body,headers,secret)).toBeTruthy();expect(()=>verifyAuthEmail(body+' ',headers,secret)).toThrow();});
it('uses the correct reversed hash mapping for secure email changes',()=>{const out=authEmailMessages(base,'https://project.supabase.co','https://app.test');expect(out.map(m=>m.to)).toEqual(['old@test.local','new@test.local']);expect(out[0]!.values.action_url).toContain('token_hash=old-email-hash');expect(out[1]!.values.action_url).toContain('token_hash=new-email-hash');expect(out[0]!.values.code).toBe('111111');});
it('denies unsafe redirects and missing security material',()=>{expect(()=>authEmailMessages({...base,email_data:{...base.email_data,redirect_to:'https://evil.test'}},'https://project.supabase.co','https://app.test')).toThrow();expect(()=>authEmailMessages({...base,email_data:{email_action_type:'recovery'}},'https://project.supabase.co','https://app.test')).toThrow();});

it('sends email change security warnings to the previous address',()=>{expect(authEmailMessages({user:{email:'new@test.local'},email_data:{email_action_type:'email_changed_notification',old_email:'old@test.local'}},'https://project.supabase.co','https://app.test')[0]?.to).toBe('old@test.local');});
it('forces invitation and recovery links to password screens even when the provider supplied the portal root',()=>{
 for(const [type,path] of [['invite','/create-password'],['recovery','/reset']]){const out=authEmailMessages({user:{email:'person@test.local'},email_data:{email_action_type:type,token_hash:'hash',redirect_to:'https://app.test/'}},'https://project.supabase.co','https://app.test');expect(new URL(out[0]!.values.action_url!).pathname).toBe('/email-link');expect(new URLSearchParams(new URL(out[0]!.values.action_url!).hash.slice(1)).get('type')).toBe(type);}
});
it('keeps credentials in a first-party fragment so mail scanners cannot consume them',()=>{const out=authEmailMessages({user:{email:'person@test.local'},email_data:{email_action_type:'invite',token_hash:'one-use-hash',redirect_to:'https://app.test/'}},'https://project.supabase.co','https://app.test');const url=new URL(out[0]!.values.action_url!);expect(url.origin+url.pathname).toBe('https://app.test/email-link');expect(url.search).toBe('');expect(new URLSearchParams(url.hash.slice(1)).get('token_hash')).toBe('one-use-hash');});

it('accepts a recovery payload with empty unused fields from Supabase',()=>{
 const out=authEmailMessages({user:{email:'person@test.local',new_email:'',user_metadata:{}},email_data:{email_action_type:'recovery',token:'123456',token_hash:'recovery-hash',redirect_to:'https://app.test/reset',site_url:'https://app.test',token_new:'',token_hash_new:'',old_email:'',old_phone:'',provider:'',factor_type:''}},'https://project.supabase.co','https://app.test');
 expect(out).toHaveLength(1);
 expect(out[0]).toMatchObject({type:'auth_recovery',to:'person@test.local',values:{action_url:'https://app.test/email-link#type=recovery&token_hash=recovery-hash',code:'123456'}});
});

it.each(['', 'not-an-email'])('rejects an email change warning with invalid previous address %j',(old_email)=>{
 expect(()=>authEmailMessages({user:{email:'new@test.local'},email_data:{email_action_type:'email_changed_notification',old_email}},'https://project.supabase.co','https://app.test')).toThrow();
});
