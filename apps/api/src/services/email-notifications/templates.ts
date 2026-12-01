import {sanitizeEmailHtml,htmlToPlainText,hasUsableActionLink} from './html.ts';
export type TemplateAudience='customer'|'admin'|'both';
export interface TemplateDefinition {audience:TemplateAudience;recipients:string;label:string;subject:string;body:string;sensitive:boolean;required:string[]}
const definitions: Record<string,[string,string?]> = {
 inventory_attention_ops:['Inventory needs attention'],inventory_recovered_ops:['Inventory synchronization recovered'],inventory_order_waiting:['Your order is awaiting inventory'],
 customer_signup_ops:['New customer signup'],customer_welcome:['Welcome to RUOStack'],
 admin_created_ops:['New backend admin account'],admin_onboarded_ops:['Backend admin onboarding completed'],admin_invitation:['Your RUOStack admin invitation','action_url'],
 customer_staff_invitation:['Your RUOStack team invitation','action_url'],customer_staff_invited_owner:['A team member was invited'],
 admin_role_changed:['Your backend role changed'],admin_suspended:['Your backend access was suspended'],admin_reactivated:['Your backend access was restored'],
 customer_role_changed:['Your account role changed'],customer_access_removed:['Your account access was removed'],customer_access_restored:['Your account access was restored'],
 payment_failed:['Membership payment needs attention'],membership_expired:['Your membership has expired'],membership_recovered:['Your membership payment recovered'],
 wallet_deposit:['Wallet deposit recorded'],wallet_adjusted:['Wallet adjustment recorded'],
 order_action_required:['An order needs attention'],order_shipped:['Your order has shipped'],order_cancelled:['Your order was cancelled'],
 claim_opened:['A claim was opened'],claim_resolved:['Your claim was resolved'],
 store_delivery_failed:['Store synchronization needs attention'],store_connection_failed:['Store connection needs attention'],shipment_traceability_exception:['Shipment lot evidence needs attention'],
 auth_password_changed:['Your password changed'],auth_email_changed:['Your email address changed'],auth_phone_changed:['Your phone number changed'],auth_identity_linked:['A sign-in method was linked'],auth_identity_unlinked:['A sign-in method was removed'],auth_mfa_enrolled:['An MFA factor was enrolled'],auth_mfa_removed:['An MFA factor was removed'],
 auth_recovery:['Reset your RUOStack password','action_url'],auth_confirmation:['Confirm your RUOStack email','action_url'],auth_email_change:['Confirm your email change','action_url'],auth_invitation:['Your RUOStack invitation','action_url'],auth_magic_link:['Sign in to RUOStack','action_url'],auth_reauthentication:['Your RUOStack verification code','code'],
};
const sharedTemplates=new Set(['inventory_order_waiting','customer_access_removed','customer_access_restored','order_action_required','claim_opened','claim_resolved','store_delivery_failed','store_connection_failed','shipment_traceability_exception']);
function audienceFor(id:string):{audience:TemplateAudience;recipients:string}{
 if(id.endsWith('_ops'))return {audience:'admin',recipients:'Operations team.'};
 if(id==='admin_invitation')return {audience:'admin',recipients:'Invited backend administrator.'};
 if(id.startsWith('admin_'))return {audience:'admin',recipients:'Affected backend administrator and operations team.'};
 if(['customer_access_removed','customer_access_restored'].includes(id))return {audience:'both',recipients:'Affected customer or team member and account owner. Operations also receives account-wide access changes.'};
 if(sharedTemplates.has(id))return {audience:'both',recipients:'Operations team and the customer account owner, when an affected account is identifiable.'};
 if(id==='customer_staff_invitation')return {audience:'customer',recipients:'Invited customer team member.'};
 if(id==='customer_role_changed')return {audience:'customer',recipients:'Affected customer team member and account owner.'};
 if(id.startsWith('auth_'))return {audience:'customer',recipients:'Customer account holder (customer portal authentication).'};
 return {audience:'customer',recipients:'Customer account owner.'};
}
export const EMAIL_TEMPLATES:Record<string,TemplateDefinition>=Object.fromEntries(Object.entries(definitions).map(([id,[label,required]])=>[id,{...audienceFor(id),label,subject:`RUOStack — ${label}`,body:`Hello {{name}},\n\n${label}.\n\nAccount: {{account}}\n{{details}}\n\n${required==='code'?'Verification code: {{code}}':'{{action_url}}'}\n\nRUOStack`,sensitive:id.startsWith('auth_')||id.endsWith('_invitation'),required:required?[required]:[]} ]));
export const TEMPLATE_VARIABLES=['name','account','email','role','details','action_url','code'] as const;
export type TemplateValues=Partial<Record<typeof TEMPLATE_VARIABLES[number],string>>;
export function validateEmailTemplate(type:string,subject:string,body:string,htmlBody?:string|null){
 const def=EMAIL_TEMPLATES[type];if(!def)throw new Error('Unknown email type');
 if(!subject.trim()||subject.length>200||/[\r\n]/.test(subject)||!body.trim()||body.length>20000)throw new Error('Subject/body length or format is invalid');
 if(/{{\s*(details|code|action_url)\s*}}/.test(subject))throw new Error('Sensitive placeholders are allowed only in the body');
 const cleanHtml=htmlBody==null?null:sanitizeEmailHtml(htmlBody);
 for(const field of [subject,body,...(cleanHtml==null?[]:[cleanHtml])]){
  const rest=field.replace(/{{\s*([a-z_]+)\s*}}/g,(_,key:string)=>{if(!TEMPLATE_VARIABLES.includes(key as typeof TEMPLATE_VARIABLES[number]))throw new Error(`Unknown placeholder: ${key}`);return '';});
  if(rest.includes('{{')||rest.includes('}}'))throw new Error('Invalid placeholder');
 }
 const requiredContent=cleanHtml==null?body:htmlToPlainText(cleanHtml);
 if(cleanHtml!=null&&requiredContent.length>20000)throw Error('Plain-text message must be at most 20,000 characters');
 if(cleanHtml!=null&&!requiredContent.trim())throw Error('HTML must contain readable message text');
 for(const required of def.required)if(!new RegExp(`{{\\s*${required}\\s*}}`).test(requiredContent))throw new Error(`Required placeholder: ${required}`);
 if(cleanHtml!=null&&def.required.includes('action_url')&&!hasUsableActionLink(cleanHtml))throw Error('Authentication email requires a link with href="{{action_url}}"');
}
const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export function renderEmailTemplate(type:string,values:TemplateValues,override?:{subject:string;body:string;htmlBody?:string|null}){
 const def=EMAIL_TEMPLATES[type];if(!def)throw new Error('Unknown email type');const template=override??def;validateEmailTemplate(type,template.subject,template.body,override?.htmlBody);
 const replace=(s:string)=>s.replace(/{{\s*([a-z_]+)\s*}}/g,(_,key:string)=>values[key as keyof TemplateValues]??'');
 const subject=replace(template.subject).replace(/[\r\n]+/g,' ').slice(0,200);const text=replace(template.body);
 if(override?.htmlBody!=null){
  const source=sanitizeEmailHtml(override.htmlBody);
  const rendered=source.replace(/{{\s*([a-z_]+)\s*}}/g,(_,key:string)=>{
   const value=values[key as keyof TemplateValues]??'';
   if(key==='action_url'&&value){const url=new URL(value);if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw Error('Unsafe action URL');}
   return escape(value);
  });
  const html=sanitizeEmailHtml(rendered,true);return {subject,html,text:htmlToPlainText(html)};
 }
 const htmlBody=template.body.split(/({{\s*[a-z_]+\s*}})/g).map(part=>{
  const match=/^{{\s*([a-z_]+)\s*}}$/.exec(part);if(!match)return escape(part);
  const key=match[1] as keyof TemplateValues;const value=values[key]??'';
  if(key==='action_url'&&value){const url=new URL(value);if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw Error('Unsafe action URL');return `<a href="${escape(url.toString())}">${escape(value)}</a>`;}
  return escape(value);
 }).join('');
 return {subject,text,html:`<div style="font-family:Arial,sans-serif;line-height:1.5;white-space:pre-wrap">${htmlBody}</div>`};
}
export const SAMPLE_VALUES:TemplateValues={name:'Sample user',account:'Sample account',email:'sample@example.test',role:'owner',details:'This is a preview. No real account information or credentials are included.',action_url:'https://example.test/action',code:'123456'};

export function plainTemplateHtml(body:string){
 const content=body.split(/({{\s*action_url\s*}})/g).map(part=>/^{{\s*action_url\s*}}$/.test(part)?'<a href="{{action_url}}">{{action_url}}</a>':escape(part).replace(/\r?\n/g,'<br>')).join('');
 return `<div style="font-family:Arial,sans-serif;line-height:1.5;white-space:pre-wrap">${content}</div>`;
}
