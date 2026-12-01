import type {PrismaClient} from '@ruostack/db';
import {loadConfig} from '../../config.ts';
import {queueEmail} from './delivery.ts';
import {EMAIL_TEMPLATES,type TemplateValues} from './templates.ts';
export interface Rule {type:string;audiences:('ops'|'owner'|'admin'|'staff')[];surface:string}
const rule=(type:string,audiences:Rule['audiences'],surface='brands'):Rule=>({type,audiences,surface});
export const EVENT_RULES:Record<string,Rule[]>={
 'inventory.attention':[rule('inventory_attention_ops',['ops'],'catalog')],
 'inventory.recovered':[rule('inventory_recovered_ops',['ops'],'catalog')],
 'inventory.order_waiting':[rule('inventory_order_waiting',['owner','ops'],'fulfillment')],
 'brand.signup':[rule('customer_signup_ops',['ops']),rule('customer_welcome',['owner'])],
 'admin.created':[rule('admin_created_ops',['ops'],'admin_users')],
 'admin.onboarded':[rule('admin_onboarded_ops',['ops'],'admin_users')],
 'role.granted':[rule('admin_role_changed',['admin','ops'],'admin_users')],
 'role.revoked':[rule('admin_role_changed',['admin','ops'],'admin_users')],
 'admin.suspended':[rule('admin_suspended',['admin','ops'],'admin_users')],
 'admin.activated':[rule('admin_reactivated',['admin','ops'],'admin_users')],
 'brand.member_invited':[rule('customer_staff_invited_owner',['owner'])],
 'brand.member_role_changed':[rule('customer_role_changed',['staff','owner'])],
 'brand.member_removed':[rule('customer_access_removed',['staff','owner'])],
 'brand.member_reactivated':[rule('customer_access_restored',['staff','owner'])],
 'brand.suspended':[rule('customer_access_removed',['owner','ops'])],
 'brand.activated':[rule('customer_access_restored',['owner','ops'])],
 'subscription.payment_failed':[rule('payment_failed',['owner'],'ledger')],
 'notify.subscription_changed':[rule('membership_expired',['owner'],'ledger')],
 'notify.wallet_deposit':[rule('wallet_deposit',['owner'],'ledger')],
 'notify.wallet_adjusted':[rule('wallet_adjusted',['owner'],'ledger')],
 'notify.order_created':[rule('order_action_required',['owner','ops'],'fulfillment')],
 'notify.store_order_imported':[rule('order_action_required',['owner','ops'],'fulfillment')],
 'notify.order_updated':[rule('order_action_required',['owner','ops'],'fulfillment')],
 'notify.order_shipped':[rule('order_shipped',['owner'],'fulfillment')],
 'notify.order_cancelled':[rule('order_cancelled',['owner'],'fulfillment')],
 'notify.claim_opened':[rule('claim_opened',['owner','ops'],'claims')],
 'notify.claim_resolved':[rule('claim_resolved',['owner','ops'],'claims')],
 'notify.store_writeback_failed':[rule('store_delivery_failed',['owner','ops'])],
 'notify.store_connection_failed':[rule('store_connection_failed',['owner','ops'])],
 'lots.shipment_exception':[rule('shipment_traceability_exception',['owner','ops'],'fulfillment')],
};
type Snapshot=Record<string,unknown>;
export function classifyNotification(action:string,before:Snapshot,after:Snapshot):Rule[]{
 const rules=EVENT_RULES[action]??[];
 if(action==='notify.subscription_changed'){
  if(after.status===before.status)return [];
  if(after.status==='expired')return rules;
  if(after.status==='past_due')return [rule('payment_failed',['owner'],'ledger')];
  if(after.status==='active'&&['past_due','expired'].includes(String(before.status)))return [rule('membership_recovered',['owner'],'ledger')];
  return [];
 }
 if(['notify.order_created','notify.store_order_imported','notify.order_updated'].includes(action))return after.blocker&&after.blocker!=='none'&&after.blocker!==before.blocker?rules:[];
 if((after.status&&after.status===before.status)||(after.role&&after.role===before.role))return [];
 return rules;
}
interface AuthLookup {auth:{admin:{getUserById(id:string):Promise<{data:{user:{email?:string;user_metadata?:Record<string,unknown>}|null};error?:unknown}>}}}
const object=(v:unknown):Snapshot=>v&&typeof v==='object'&&!Array.isArray(v)?v as Snapshot:{};
export async function dispatchNotificationEvent(db:PrismaClient,auth:AuthLookup,id:string){
 const event=await db.notificationEvent.findUniqueOrThrow({where:{id}});if(event.status!=='pending')return;
 const audit=await db.auditLog.findUniqueOrThrow({where:{id:event.auditId}});const after=object(audit.after);const rules=classifyNotification(event.action,object(audit.before),after);
 const cfg=loadConfig();const target=event.targetId;
 let brandId:string|undefined;let account='RUOStack';let admin:{email:string;fullName:string;role:string}|null=null;let staffEmail:string|undefined;
 if(target){
  if(event.targetType==='brand')brandId=target;
  else if(event.targetType==='order')brandId=(await db.order.findUnique({where:{id:target},select:{brandId:true}}))?.brandId;
  else if(event.targetType==='claim')brandId=(await db.claim.findUnique({where:{id:target},select:{brandId:true}}))?.brandId;
  else if(event.targetType==='admin_user')admin=await db.adminUser.findUnique({where:{id:target},select:{email:true,fullName:true,role:true}});
  else if(event.targetType==='brand_member'){
   brandId=typeof after.brand_id==='string'?after.brand_id:(await db.brandMember.findFirst({where:{userId:target},select:{brandId:true}}))?.brandId;
   const u=await auth.auth.admin.getUserById(target);if(u.error)throw Error('Recipient lookup failed');staffEmail=u.data.user?.email;
  }else if(typeof after.brand_id==='string')brandId=after.brand_id;
 }
 let ownerEmail:string|undefined;let ownerId:string|undefined;let ownerName='there';
 if(brandId){const brand=await db.brand.findUnique({where:{id:brandId},select:{brandName:true}});account=brand?.brandName??account;
 const owner=await db.brandMember.findFirst({where:{brandId,role:'owner',status:'active'},select:{userId:true}});
 if(owner){ownerId=owner.userId;const u=await auth.auth.admin.getUserById(owner.userId);if(u.error)throw Error('Recipient lookup failed');ownerEmail=u.data.user?.email;ownerName=String(u.data.user?.user_metadata?.full_name??'there');}}
 const facts=['status','role','plan','blocker','resolution','amount_cents','delta_cents','tracking_number'].filter(k=>after[k]!==undefined).map(k=>`${k.replaceAll('_',' ')}: ${String(after[k]).slice(0,300)}`);
 const details=[`Reference: ${target??event.id}`,...facts,...(event.action.startsWith('inventory.')&&typeof after.detail==='string'?[after.detail.slice(0,1000)]:[])].join('\n');
 await db.$transaction(async tx=>{
  await tx.$queryRaw`SELECT id FROM notification_event WHERE id=${id}::uuid FOR UPDATE`;
  if((await tx.notificationEvent.findUniqueOrThrow({where:{id}})).status!=='pending')return;
  for(const r of rules){
   const recipients=new Map<string,TemplateValues>();const guards=new Map<string,{brandId:string;userId:string;role?:string}>();
   for(const audience of r.audiences){
    if(audience==='owner'&&!brandId&&event.targetType==='catalog_product')continue;
    const to=audience==='ops'?cfg.OPS_NOTIFICATION_EMAIL:audience==='owner'?ownerEmail:audience==='admin'?admin?.email:staffEmail;
    if(!to){if(audience!=='ops')throw Error('Recipient unavailable; review event');continue;}
    if(brandId&&audience==='owner'&&ownerId)guards.set(to.toLowerCase(),{brandId,userId:ownerId,role:'owner'});
    if(brandId&&audience==='staff'&&target&&r.type!=='customer_access_removed')guards.set(to.toLowerCase(),{brandId,userId:target});
    const operations=audience==='ops';recipients.set(to.toLowerCase(),{name:operations?'Operations':audience==='admin'?admin?.fullName:ownerName,account,email:ownerEmail??admin?.email??staffEmail??'',role:String(after.role??admin?.role??''),details,action_url:operations?`${cfg.ADMIN_PORTAL_URL}/notifications`:`${cfg.BRAND_PORTAL_URL}/`});
   }
   for(const [to,values] of recipients){
    if(r.type==='customer_signup_ops')values.details+=`\nCustomer email: ${ownerEmail??'unavailable'}`;
    if(r.type.startsWith('admin_')){values.action_url=`${cfg.ADMIN_PORTAL_URL}/`;values.details+=`\nAdmin email: ${admin?.email??'unavailable'}`;}
    const incident=['store_delivery_failed','store_connection_failed','shipment_traceability_exception'].includes(r.type);
    const key=incident?`incident:${r.type}:${target}:${event.createdAt.toISOString().slice(0,10)}:${to}`:`event:${id}:${r.type}:${to}`;
    await queueEmail(tx,{key,type:r.type,to,values,recipientGuard:guards.get(to),expiresAt:new Date(event.createdAt.getTime()+22*3600000)});
   }
  }
  await tx.notificationEvent.update({where:{id},data:{status:rules.length?'queued':'ignored',lastError:null}});
 });
}
export function eventLabel(action:string,before:Snapshot={},after:Snapshot={}){const r=classifyNotification(action,before,after)[0];return r?EMAIL_TEMPLATES[r.type]!.label:action==='notify.subscription_changed'?'Membership updated':action;}
