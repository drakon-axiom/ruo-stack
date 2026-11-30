import {sanitizeEmailHtml,htmlToPlainText} from './html.ts';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {Prisma,PrismaClient} from '@ruostack/db';
import type {EmailAdapter,EmailMessage} from '@ruostack/shared';
import {loadConfig} from '../../config.ts';
import {encryptSecret,decryptSecret} from '../../crypto.ts';
import {Conflict} from '../../errors.ts';
import {writeAudit} from '../../audit.ts';
import {EMAIL_TEMPLATES,renderEmailTemplate,validateEmailTemplate,type TemplateValues} from './templates.ts';
export interface RecipientGuard {brandId:string;userId:string;role?:string}
export interface RecipientAuth {auth:{admin:{getUserById(id:string):Promise<{data:{user:{email?:string}|null};error?:unknown}>}}}
type QueueDb=Pick<Prisma.TransactionClient,'emailTemplateOverride'|'emailDelivery'>;
const cipherKey=()=>createHash('sha256').update('ruostack-email-v1\0').update(loadConfig().STORE_CREDS_KEY).digest('base64');
export async function queueEmail(db:QueueDb,input:{key:string;type:string;to:string;values:TemplateValues;expiresAt?:Date;recipientGuard?:RecipientGuard;adminInvitation?:{adminId:string;tokenHash:string}}){
 const to=z.string().email().parse(input.to).toLowerCase();
 const override=await db.emailTemplateOverride.findUnique({where:{type:input.type}});
 const rendered=renderEmailTemplate(input.type,input.values,override??undefined);
 const payloadCipher=encryptSecret(JSON.stringify({...rendered,to,from:loadConfig().EMAIL_FROM,recipientGuard:input.recipientGuard,adminInvitation:input.adminInvitation}),cipherKey());
 return db.emailDelivery.upsert({where:{key:input.key},create:{key:input.key,type:input.type,recipient:to,payloadCipher,expiresAt:input.expiresAt??new Date(Date.now()+22*3600000)},update:{}});
}
export async function deliverEmail(db:PrismaClient,sender:EmailAdapter,id:string,auth?:RecipientAuth){
 const now=new Date();
 const current=await db.emailDelivery.findUniqueOrThrow({where:{id}});
 if(!['pending','sending'].includes(current.status))return;
 if(current.expiresAt<=now||(current.firstAttemptAt&&now.getTime()-current.firstAttemptAt.getTime()>22*3600000)){
  await db.emailDelivery.updateMany({where:{id,status:{in:['pending','sending']}},data:{status:'expired',payloadCipher:'',leaseUntil:null,lastError:'Delivery window expired; no automatic resend'}});return;
 }
 const claimed=await db.emailDelivery.updateMany({where:{id,expiresAt:{gt:now},nextAttemptAt:{lte:now},OR:[{status:'pending'},{status:'sending',leaseUntil:{lt:now}}]},data:{status:'sending',leaseUntil:new Date(Date.now()+60000),attempts:{increment:1},firstAttemptAt:current.firstAttemptAt??now}});
 if(!claimed.count)return;
 try{
  const {recipientGuard,adminInvitation,...message}=JSON.parse(decryptSecret(current.payloadCipher,cipherKey())) as EmailMessage & {recipientGuard?:RecipientGuard;adminInvitation?:{adminId:string;tokenHash:string}};
  if(current.type==='admin_invitation'&&!adminInvitation){
   await db.emailDelivery.update({where:{id},data:{status:'cancelled',payloadCipher:'',leaseUntil:null,lastError:'Legacy invitation retired; use Resend invite from Admin Users'}});return;
  }
  if(adminInvitation){
   const admin=await db.adminUser.findUnique({where:{id:adminInvitation.adminId}});
   const token=await db.adminPasswordResetToken.findUnique({where:{tokenHash:adminInvitation.tokenHash}});
   if(!admin||admin.status!=='active'||admin.mfaEnabled||admin.lastLoginAt||!token||token.usedAt||token.expiresAt<=new Date()){
    await db.emailDelivery.update({where:{id},data:{status:'cancelled',payloadCipher:'',leaseUntil:null,lastError:'Invitation no longer valid'}});return;
   }
  }
  if(recipientGuard){
   const member=await db.brandMember.findUnique({where:{brandId_userId:{brandId:recipientGuard.brandId,userId:recipientGuard.userId}}});
   let authorized=member?.status==='active'&&(!recipientGuard.role||member.role===recipientGuard.role);
   if(authorized){if(!auth)throw Error('Recipient verification unavailable');const u=await auth.auth.admin.getUserById(recipientGuard.userId);if(u.error)throw Error('Recipient verification failed');authorized=u.data.user?.email?.toLowerCase()===message.to;}
   if(!authorized){await db.emailDelivery.update({where:{id},data:{status:'cancelled',payloadCipher:'',leaseUntil:null,lastError:'Recipient access or email changed'}});return;}
  }
  await sender.send({...message,idempotencyKey:id});
  await db.emailDelivery.update({where:{id},data:{status:'accepted',sentAt:new Date(),leaseUntil:null,lastError:null,payloadCipher:''}});
 }catch{
  const attempts=current.attempts+1;
  await db.emailDelivery.update({where:{id},data:{status:attempts>=8?'failed':'pending',leaseUntil:null,nextAttemptAt:new Date(Date.now()+Math.min(3600000,30000*2**attempts)),lastError:'Email provider request failed; check provider logs using the delivery ID'}});
 }
}
export async function saveTemplate(db:PrismaClient,type:string,subject:string,body:string,version:number,actor:string,htmlBody:string|null=null){
 validateEmailTemplate(type,subject,body,htmlBody);
 const cleanHtml=htmlBody==null?null:sanitizeEmailHtml(htmlBody);
 const storedBody=cleanHtml==null?body:htmlToPlainText(cleanHtml);
 validateEmailTemplate(type,subject,storedBody,cleanHtml);
 return db.$transaction(async tx=>{
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`email-template:${type}`},0))::text`;
  const old=await tx.emailTemplateOverride.findUnique({where:{type}});if((old?.version??0)!==version)throw Conflict('stale_template','Template changed; reload before saving');
  const row=await tx.emailTemplateOverride.upsert({where:{type},create:{type,subject,body:storedBody,htmlBody:cleanHtml,updatedBy:actor},update:{subject,body:storedBody,htmlBody:cleanHtml,updatedBy:actor,version:{increment:1}}});
  await writeAudit(tx,{actorType:'admin',actorId:actor,action:'email.template_saved',targetType:'email_template',targetId:type,after:{version:row.version}});return row;
 });
}
export async function resetTemplate(db:PrismaClient,type:string,version:number,actor:string){
 return db.$transaction(async tx=>{
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`email-template:${type}`},0))::text`;
  const old=await tx.emailTemplateOverride.findUnique({where:{type}});if((old?.version??0)!==version)throw Conflict('stale_template','Template changed; reload before resetting');
  const def=EMAIL_TEMPLATES[type];if(!def)throw Error('Unknown template');
  await tx.emailTemplateOverride.upsert({where:{type},create:{type,subject:def.subject,body:def.body,version:1,updatedBy:actor},update:{subject:def.subject,body:def.body,htmlBody:null,version:{increment:1},updatedBy:actor}});await writeAudit(tx,{actorType:'admin',actorId:actor,action:'email.template_reset',targetType:'email_template',targetId:type});return {ok:true};
 });
}
