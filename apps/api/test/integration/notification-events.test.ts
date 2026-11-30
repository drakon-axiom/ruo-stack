import {randomUUID} from 'node:crypto';
import {afterAll,describe,expect,it} from 'vitest';
import {getPrisma} from '@ruostack/db';
import {writeAudit} from '../../src/audit.ts';
import {dispatchNotificationEvent} from '../../src/services/email-notifications/events.ts';
import {appendEntry} from '../../src/services/wallet.ts';
import {upsertSubscriptionState} from '../../src/services/subscription.ts';
import {buildApp} from '../../src/app.ts';
import {signAdminAccessToken} from '../../src/auth/admin-jwt.ts';
const db=getPrisma();const brands:string[]=[];
async function admin(role:'super_admin'|'support') {const a=await db.adminUser.create({data:{email:`${randomUUID()}@test.local`,fullName:'Test',role,passwordHash:'x'}});const session=await db.adminSession.create({data:{adminUserId:a.id,familyId:randomUUID(),refreshTokenHash:randomUUID(),expiresAt:new Date(Date.now()+60000)}});return {a,headers:{authorization:`Bearer ${signAdminAccessToken({sub:a.id,role,sid:session.id})}`}};}
describe.skipIf(process.env.RUN_DB_TESTS!=='1')('notification event wiring',()=>{
 afterAll(async()=>{await db.brand.deleteMany({where:{id:{in:brands}}});await db.$disconnect();});
 it('queues signup ops and welcome exactly once using real owner membership',async()=>{
 const b=await db.brand.create({data:{brandName:'Notify',referralCode:randomUUID()}});brands.push(b.id);await db.brandMember.create({data:{brandId:b.id,userId:randomUUID(),role:'owner'}});await writeAudit(db,{actorType:'system',actorId:null,action:'brand.signup',targetType:'brand',targetId:b.id});const e=await db.notificationEvent.findFirstOrThrow({where:{targetId:b.id,action:'brand.signup'}});
 const auth={auth:{admin:{getUserById:async()=>({data:{user:{email:'owner@test.local'}}})}}};await Promise.all([dispatchNotificationEvent(db,auth,e.id),dispatchNotificationEvent(db,auth,e.id)]);
 const rows=await db.emailDelivery.findMany({where:{key:{startsWith:`event:${e.id}:`}}});expect(rows.map(r=>[r.type,r.recipient]).sort()).toEqual([['customer_signup_ops','ops@ruostack.com'],['customer_welcome','owner@test.local']]);
 });
 it('creates financial transition events atomically and suppresses replay/no-op updates',async()=>{
 const b=await db.brand.create({data:{brandName:'Notify finance',referralCode:randomUUID()}});brands.push(b.id);const input={brandId:b.id,type:'deposit' as const,amount:100,externalId:randomUUID()};await appendEntry(db,input);await appendEntry(db,input);expect(await db.notificationEvent.count({where:{targetId:b.id,action:'notify.wallet_deposit'}})).toBe(1);
 await upsertSubscriptionState(db,{brandId:b.id,plan:'pro',status:'past_due'});await upsertSubscriptionState(db,{brandId:b.id,plan:'pro',status:'past_due'});expect(await db.notificationEvent.count({where:{targetId:b.id,action:'notify.subscription_changed'}})).toBe(1);
 await upsertSubscriptionState(db,{brandId:b.id,plan:'pro',status:'active'});expect(await db.notificationEvent.count({where:{targetId:b.id,action:'notify.subscription_changed'}})).toBe(2);
 });
 it('enforces inbox/template roles and per-admin read receipts without exposing delivery payloads',async()=>{
 const app=await buildApp();try{const superadmin=await admin('super_admin');const support=await admin('support');await writeAudit(db,{actorType:'system',actorId:null,action:'admin.created',targetType:'admin_user',targetId:superadmin.a.id});const e=await db.notificationEvent.findFirstOrThrow({where:{targetId:superadmin.a.id}});
 expect((await app.inject('/api/admin/notifications')).statusCode).toBe(401);
 expect((await app.inject({url:'/api/admin/email/templates',headers:support.headers})).statusCode).toBe(403);
 expect((await app.inject({method:'POST',url:`/api/admin/notifications/${e.id}/read`,headers:support.headers})).statusCode).toBe(404);
 expect((await app.inject({method:'POST',url:`/api/admin/notifications/${e.id}/read`,headers:superadmin.headers})).statusCode).toBe(200);
 await db.notificationEvent.update({where:{id:e.id},data:{status:'failed'}});
 expect((await app.inject({method:'POST',url:`/api/admin/notifications/${e.id}/retry`,headers:support.headers})).statusCode).toBe(403);
 expect((await app.inject({method:'POST',url:`/api/admin/notifications/${e.id}/retry`,headers:superadmin.headers})).statusCode).toBe(200);
 expect((await db.notificationEvent.findUniqueOrThrow({where:{id:e.id}})).status).toBe('pending');
 const feed=await app.inject({url:'/api/admin/notifications',headers:superadmin.headers});expect(feed.statusCode).toBe(200);expect(feed.json().rows.find((r:any)=>r.id===e.id)?.read).toBe(true);
 await writeAudit(db,{actorType:'system',actorId:null,action:'notify.wallet_deposit',targetType:'brand',targetId:randomUUID(),after:{amount_cents:987654}});
 const audit=await app.inject({url:'/api/admin/audit-log?action=notify.wallet_deposit',headers:support.headers});expect(audit.statusCode).toBe(200);expect(audit.json().entries).toEqual([]);
 const deliveries=await app.inject({url:'/api/admin/email/deliveries',headers:superadmin.headers});expect(deliveries.statusCode).toBe(200);expect(deliveries.body).not.toContain('payloadCipher');
 const preview=await app.inject({method:'POST',url:'/api/admin/email/templates/auth_recovery/preview',headers:superadmin.headers,payload:{subject:'Reset',body:'Missing link'}});expect(preview.statusCode).toBe(400);
 }finally{await app.close();}
 });
});
