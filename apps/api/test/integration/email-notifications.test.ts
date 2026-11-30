import {randomUUID} from 'node:crypto';
import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {getPrisma} from '@ruostack/db';
import {writeAudit} from '../../src/audit.ts';
import {queueEmail,deliverEmail,saveTemplate,resetTemplate} from '../../src/services/email-notifications/delivery.ts';
const db=getPrisma();
describe.skipIf(process.env.RUN_DB_TESTS!=='1')('durable email',()=>{
 beforeAll(()=>db.emailTemplateOverride.deleteMany({where:{type:'customer_welcome'}}));
 afterAll(()=>db.$disconnect());
 it('rolls back audit notification with failed business transaction',async()=>{
 const target=randomUUID();await expect(db.$transaction(async tx=>{await writeAudit(tx,{actorType:'system',actorId:null,action:'brand.signup',targetType:'brand',targetId:target});throw Error('rollback');})).rejects.toThrow();
 expect(await db.notificationEvent.count({where:{targetId:target}})).toBe(0);
 await writeAudit(db,{actorType:'system',actorId:null,action:'brand.signup',targetType:'brand',targetId:target});expect(await db.notificationEvent.count({where:{targetId:target}})).toBe(1);
 });
 it('encrypts immutable payloads and deduplicates concurrent dispatch',async()=>{
 const key=randomUUID();const d=await queueEmail(db,{key,type:'customer_welcome',to:'person@test.local',values:{name:'Secret Name'},expiresAt:new Date(Date.now()+60000)});
 expect(d.payloadCipher).not.toContain('Secret');expect((await queueEmail(db,{key,type:'customer_welcome',to:'person@test.local',values:{name:'changed'},expiresAt:new Date(Date.now()+60000)})).id).toBe(d.id);
 let sent=0;const sender={async send(m:any){sent++;expect(m.idempotencyKey).toBe(d.id);expect(m.from).toBe('RUOStack <ops@ruostack.com>');expect(m.text).toContain('Secret Name');}};
 await Promise.all([deliverEmail(db,sender,d.id),deliverEmail(db,sender,d.id)]);expect(sent).toBe(1);expect((await db.emailDelivery.findUniqueOrThrow({where:{id:d.id}})).status).toBe('accepted');
 });
 it('retries failures with the same identity but never retries expired auth mail',async()=>{
 const d=await queueEmail(db,{key:randomUUID(),type:'auth_recovery',to:'person@test.local',values:{action_url:'https://app.test/reset'},expiresAt:new Date(Date.now()+60000)});
 await deliverEmail(db,{async send(){throw Error('secret provider error');}},d.id);const failed=await db.emailDelivery.findUniqueOrThrow({where:{id:d.id}});expect(failed.status).toBe('pending');expect(failed.lastError).not.toContain('secret');
 await db.emailDelivery.update({where:{id:d.id},data:{expiresAt:new Date(0)}});let sent=false;await deliverEmail(db,{async send(){sent=true;}},d.id);expect(sent).toBe(false);expect((await db.emailDelivery.findUniqueOrThrow({where:{id:d.id}})).status).toBe('expired');
 });
 it('suppresses queued sensitive email after recipient membership is revoked',async()=>{
 const b=await db.brand.create({data:{brandName:'Revoked',referralCode:randomUUID()}});const userId=randomUUID();
 await db.brandMember.create({data:{brandId:b.id,userId,role:'owner'}});
 const d=await queueEmail(db,{key:randomUUID(),type:'wallet_deposit',to:'owner@test.local',values:{},recipientGuard:{brandId:b.id,userId,role:'owner'}});
 await db.brandMember.update({where:{brandId_userId:{brandId:b.id,userId}},data:{status:'suspended'}});
 let sent=false;await deliverEmail(db,{async send(){sent=true;}},d.id);expect(sent).toBe(false);
 expect((await db.emailDelivery.findUniqueOrThrow({where:{id:d.id}})).status).toBe('cancelled');await db.brand.delete({where:{id:b.id}});
 });
 it('saves with version checking and restores the exact built-in template',async()=>{
 await db.emailTemplateOverride.deleteMany({where:{type:'customer_welcome'}});
 const r=await saveTemplate(db,'customer_welcome','Custom','Hello {{name}}',0,'test');expect(r.version).toBe(1);
 await expect(saveTemplate(db,'customer_welcome','stale','Hello',0,'test')).rejects.toThrow();
 await resetTemplate(db,'customer_welcome',1,'test');expect(await db.emailTemplateOverride.findUnique({where:{type:'customer_welcome'}})).toMatchObject({version:2,subject:'RUOStack — Welcome to RUOStack'});
 await expect(saveTemplate(db,'customer_welcome','stale','Hello',1,'test')).rejects.toThrow();
 });
});
describe.skipIf(process.env.RUN_DB_TESTS!=='1')('legacy admin invitation cutoff',()=>{it('does not send an old plaintext-password invitation',async()=>{const d=await queueEmail(db,{key:randomUUID(),type:'admin_invitation',to:'old@test.local',values:{details:'Temporary password: old-secret',action_url:'https://backend.test/login'}});let sent=false;await deliverEmail(db,{async send(){sent=true;}},d.id);expect(sent).toBe(false);expect((await db.emailDelivery.findUniqueOrThrow({where:{id:d.id}})).payloadCipher).toBe('');});});
describe.skipIf(process.env.RUN_DB_TESTS!=='1')('HTML template persistence',()=>{it('persists sanitized HTML, protects versions, and restores the original plain rendering',async()=>{
 const type='customer_welcome';await db.emailTemplateOverride.deleteMany({where:{type}});
 const row=await saveTemplate(db,type,'HTML welcome','Legacy body',0,'test','<p onclick="bad()">Welcome {{name}}</p><a href="{{action_url}}">Open</a>');
 expect(row.htmlBody).toContain('<p>Welcome {{name}}</p>');expect(row.htmlBody).not.toContain('onclick');expect(row.body).toContain('Welcome {{name}}');
 await expect(saveTemplate(db,type,'stale','Legacy body',0,'test','<p>Stale</p>')).rejects.toThrow();
 await resetTemplate(db,type,1,'test');expect((await db.emailTemplateOverride.findUniqueOrThrow({where:{type}})).htmlBody).toBeNull();
});});
