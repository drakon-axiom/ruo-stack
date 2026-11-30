import {Webhook} from 'standardwebhooks';
import {z} from 'zod';
import type {TemplateValues} from './templates.ts';
export function verifyAuthEmail(body:string,headers:Record<string,string>,secret:string):unknown{return new Webhook(secret.replace(/^v1,whsec_/, '')).verify(body,headers);}
const shape=z.object({user:z.object({email:z.string().email(),new_email:z.string().optional(),user_metadata:z.record(z.unknown()).optional()}),email_data:z.object({email_action_type:z.string(),old_email:z.string().email().optional(),token:z.string().optional(),token_new:z.string().optional(),token_hash:z.string().optional(),token_hash_new:z.string().optional(),redirect_to:z.string().optional()})});
const types:Record<string,string>={signup:'auth_confirmation',invite:'auth_invitation',magiclink:'auth_magic_link',email:'auth_magic_link',recovery:'auth_recovery',email_change:'auth_email_change',reauthentication:'auth_reauthentication',password_changed_notification:'auth_password_changed',email_changed_notification:'auth_email_changed',phone_changed_notification:'auth_phone_changed',identity_linked_notification:'auth_identity_linked',identity_unlinked_notification:'auth_identity_unlinked',mfa_factor_enrolled_notification:'auth_mfa_enrolled',mfa_factor_unenrolled_notification:'auth_mfa_removed'};
export function authEmailMessages(raw:unknown,supabaseUrl:string,portalUrl:string):{type:string;to:string;values:TemplateValues}[]{
 const {user,email_data:e}=shape.parse(raw);const type=types[e.email_action_type];if(!type)throw Error('Unsupported auth email action');
 let redirect=new URL(e.redirect_to||portalUrl);if(redirect.origin!==new URL(portalUrl).origin||redirect.username||redirect.password)throw Error('Unexpected auth redirect');
 if(e.email_action_type==='invite')redirect=new URL('/create-password',portalUrl);
 if(e.email_action_type==='recovery')redirect=new URL('/reset',portalUrl);
 if(['signup','magiclink','email'].includes(e.email_action_type))redirect=new URL('/login',portalUrl);
 const make=(to:string,hash?:string,code?:string)=>{
  z.string().email().parse(to);let action_url=portalUrl;
  if(e.email_action_type==='reauthentication'){if(!code)throw Error('Missing verification code');}
  else if(!e.email_action_type.endsWith('_notification')){if(!hash)throw Error('Missing token hash');const url=new URL('/auth/v1/verify',supabaseUrl);url.searchParams.set('token',hash);url.searchParams.set('type',e.email_action_type==='email'?'magiclink':e.email_action_type);url.searchParams.set('redirect_to',redirect.toString());action_url=url.toString();}
  return {type,to,values:{name:String(user.user_metadata?.full_name??'there'),account:'RUOStack',email:to,details:e.email_action_type.endsWith('_notification')?'An account security setting changed. If this was not you, contact support immediately.':'Use the secure link or code below. If you did not request this, ignore this message.',action_url,code:code??''}};
 };
 if(e.email_action_type==='email_change'){
  if(!user.new_email)throw Error('Missing new email');
  if(e.token_hash_new&&e.token_hash)return [make(user.email,e.token_hash_new,e.token),make(user.new_email,e.token_hash,e.token_new)];
  return [make(user.new_email,e.token_hash,e.token_new||e.token)];
 }
 if(e.email_action_type==='email_changed_notification'){if(!e.old_email)throw Error('Missing previous email');return [make(e.old_email)];}
 return [make(user.email,e.token_hash,e.token)];
}
