import type {FastifyInstance} from 'fastify';
import {Prisma} from '@ruostack/db';
import {canView} from '@ruostack/shared';
import {z} from 'zod';
import {getClients} from '../clients.ts';
import {requireAdmin} from '../middleware/guards.ts';
import {BadRequest,NotFound,Conflict} from '../errors.ts';
import {loadConfig} from '../config.ts';
import {writeAudit} from '../audit.ts';
import {EMAIL_TEMPLATES,SAMPLE_VALUES,TEMPLATE_VARIABLES,renderEmailTemplate,validateEmailTemplate,plainTemplateHtml} from '../services/email-notifications/templates.ts';
import {saveTemplate,resetTemplate} from '../services/email-notifications/delivery.ts';
import {EVENT_RULES,eventLabel} from '../services/email-notifications/events.ts';
export async function adminEmailNotificationRoutes(app:FastifyInstance){
 const {prisma}=getClients();const cfg=loadConfig();
 const params=z.object({type:z.string()});const edit=z.object({subject:z.string(),body:z.string(),htmlBody:z.string().max(100000).nullable().optional(),version:z.number().int().min(0)});
 const typeOf=(raw:unknown)=>{const {type}=params.parse(raw);if(!EMAIL_TEMPLATES[type])throw NotFound();return type;};
 app.get('/api/admin/notifications',{preHandler:requireAdmin('overview')},async req=>{
  const q=z.object({offset:z.coerce.number().int().min(0).default(0)}).parse(req.query);const admin=req.admin!;
  const actions=Object.entries(EVENT_RULES).filter(([,rules])=>rules.every(r=>canView(admin.role,r.surface))).map(([a])=>a);
  const where={action:{in:actions},status:{not:'ignored'}};
  const [rows,total,unread]=await Promise.all([prisma.notificationEvent.findMany({where,orderBy:[{createdAt:'desc'},{id:'desc'}],take:50,skip:q.offset}),prisma.notificationEvent.count({where}),prisma.$queryRaw<{count:bigint}[]>(Prisma.sql`SELECT count(*) FROM notification_event e WHERE e.action IN (${Prisma.join(actions)}) AND e.status <> 'ignored' AND NOT EXISTS(SELECT 1 FROM admin_notification_read r WHERE r.event_id=e.id AND r.admin_id=${admin.adminUserId}::uuid)`) ]);
  const reads=await prisma.adminNotificationRead.findMany({where:{adminId:admin.adminUserId,eventId:{in:rows.map(r=>r.id)}}});const read=new Set(reads.map(r=>r.eventId));
  const audits=await prisma.auditLog.findMany({where:{id:{in:rows.map(r=>r.auditId)}},select:{id:true,after:true,before:true}});const byId=new Map(audits.map(a=>[a.id,a]));
  return {total,unread:Number(unread[0]?.count??0),rows:rows.map(r=>({id:r.id,title:eventLabel(r.action,(byId.get(r.auditId)?.before??{}) as Record<string,unknown>,(byId.get(r.auditId)?.after??{}) as Record<string,unknown>),action:r.action,targetId:r.targetId,targetType:r.targetType,createdAt:r.createdAt,status:r.status,lastError:r.lastError,read:read.has(r.id),account:String((byId.get(r.auditId)?.after as Record<string,unknown>)?.brand_name??(byId.get(r.auditId)?.after as Record<string,unknown>)?.email??''),href:r.targetType==='brand'?'/brands':r.targetType==='admin_user'?'/admins':r.targetType==='order'?'/fulfillment':r.targetType==='claim'?'/claims':null}))};
 });
 app.post('/api/admin/notifications/:id/read',{preHandler:requireAdmin('overview')},async req=>{
  const {id}=z.object({id:z.string().uuid()}).parse(req.params);const event=await prisma.notificationEvent.findUnique({where:{id}});
  if(!event||!EVENT_RULES[event.action]?.every(r=>canView(req.admin!.role,r.surface)))throw NotFound();
  await prisma.adminNotificationRead.upsert({where:{eventId_adminId:{eventId:id,adminId:req.admin!.adminUserId}},create:{eventId:id,adminId:req.admin!.adminUserId},update:{}});return {ok:true};
 });
 app.post('/api/admin/notifications/:id/retry',{preHandler:requireAdmin('admin_users','write')},async req=>{
  const {id}=z.object({id:z.string().uuid()}).parse(req.params);
  await prisma.$transaction(async tx=>{const result=await tx.notificationEvent.updateMany({where:{id,status:'failed',createdAt:{gt:new Date(Date.now()-22*3600000)}},data:{status:'pending',attempts:0,nextAttemptAt:new Date(),lastError:null}});if(!result.count)throw Conflict('not_retryable','Only failed events from the last 22 hours can be retried');await writeAudit(tx,{actorType:'admin',actorId:req.admin!.adminUserId,action:'email.event_retried',targetType:'notification_event',targetId:id});});return {ok:true};
 });
 app.get('/api/admin/email/templates',{preHandler:requireAdmin('admin_users')},async()=>{
  const overrides=await prisma.emailTemplateOverride.findMany();return {variables:TEMPLATE_VARIABLES,templates:Object.entries(EMAIL_TEMPLATES).map(([type,def])=>{const o=overrides.find(o=>o.type===type);return {type,...def,subject:o?.subject??def.subject,body:o?.body??def.body,htmlBody:o?.htmlBody??plainTemplateHtml(o?.body??def.body),custom:!!o&&(o.subject!==def.subject||o.body!==def.body||o.htmlBody!=null),version:o?.version??0,updatedAt:o?.updatedAt??null};})};
 });
 app.post('/api/admin/email/templates/:type/preview',{preHandler:requireAdmin('admin_users')},async req=>{const type=typeOf(req.params);const body=edit.omit({version:true}).parse(req.body);try{return renderEmailTemplate(type,SAMPLE_VALUES,body);}catch(e){throw BadRequest('invalid_template',e instanceof Error?e.message:'Invalid template');}});
 app.post('/api/admin/email/templates/:type/save',{preHandler:requireAdmin('admin_users','write')},async req=>{const type=typeOf(req.params);const b=edit.parse(req.body);try{validateEmailTemplate(type,b.subject,b.body,b.htmlBody);}catch(e){throw BadRequest('invalid_template',e instanceof Error?e.message:'Invalid template');}return saveTemplate(prisma,type,b.subject,b.body,b.version,req.admin!.adminUserId,b.htmlBody??null);});
 app.post('/api/admin/email/templates/:type/reset',{preHandler:requireAdmin('admin_users','write')},async req=>{const type=typeOf(req.params);return resetTemplate(prisma,type,z.object({version:z.number().int().min(0)}).parse(req.body).version,req.admin!.adminUserId);});
 app.get('/api/admin/email/status',{preHandler:requireAdmin('admin_users')},async()=>({sender:cfg.EMAIL_FROM,operationsRecipient:cfg.OPS_NOTIFICATION_EMAIL,providerConfigured:!!cfg.RESEND_API_KEY,sendingEnabled:cfg.EMAIL_NOTIFICATIONS_ENABLED,authHookConfigured:!!cfg.AUTH_EMAIL_HOOK_SECRET,authHookNotice:'Requires Supabase Send Email Hook activation and verification; a local secret alone does not activate it.'}));
 app.get('/api/admin/email/deliveries',{preHandler:requireAdmin('admin_users')},async req=>{const {offset}=z.object({offset:z.coerce.number().int().min(0).default(0)}).parse(req.query);return {total:await prisma.emailDelivery.count(),rows:await prisma.emailDelivery.findMany({orderBy:[{createdAt:'desc'},{id:'desc'}],skip:offset,take:50,select:{id:true,type:true,recipient:true,status:true,attempts:true,createdAt:true,expiresAt:true,sentAt:true,lastError:true}})};});
 app.post('/api/admin/email/deliveries/:id/retry',{preHandler:requireAdmin('admin_users','write')},async req=>{
  const {id}=z.object({id:z.string().uuid()}).parse(req.params);const now=new Date();
  await prisma.$transaction(async tx=>{const result=await tx.emailDelivery.updateMany({where:{id,status:'failed',expiresAt:{gt:now},firstAttemptAt:{gt:new Date(Date.now()-22*3600000)}},data:{status:'pending',nextAttemptAt:now,lastError:null}});if(!result.count)throw Conflict('not_retryable','Only failed messages inside their delivery window can be retried');await writeAudit(tx,{actorType:'admin',actorId:req.admin!.adminUserId,action:'email.delivery_retried',targetType:'email_delivery',targetId:id});});return {ok:true};
 });
}
