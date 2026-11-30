import {randomUUID,createHash} from 'node:crypto';
import {afterAll,describe,expect,it,vi} from 'vitest';
import {Webhook} from 'standardwebhooks';
import {getPrisma} from '@ruostack/db';
import {buildApp} from '../../src/app.ts';
vi.mock('../../src/config.ts',async importOriginal=>{const original=await importOriginal<any>();return {...original,loadConfig:()=>({...original.loadConfig(),EMAIL_NOTIFICATIONS_ENABLED:true,RESEND_API_KEY:'test',AUTH_EMAIL_HOOK_SECRET:Buffer.alloc(32,5).toString('base64'),AUTH_EMAIL_TOKEN_TTL_SECONDS:60})};});
const db=getPrisma();
describe.skipIf(process.env.RUN_DB_TESTS!=='1')('signed Auth email delivery',()=>{
 afterAll(()=>db.$disconnect());
 it('queues once, rejects forged signatures, caps expiry at provider lifetime, and keeps other JSON routes intact',async()=>{
 const app=await buildApp();try{const id=randomUUID(),now=new Date();const payload=JSON.stringify({user:{email:'hook@test.local'},email_data:{email_action_type:'recovery',token_hash:'secret-hash',redirect_to:'https://app.ruostack.io/reset'}});const headers={'content-type':'application/json','webhook-id':id,'webhook-timestamp':String(Math.floor(now.getTime()/1000)),'webhook-signature':new Webhook(Buffer.alloc(32,5).toString('base64')).sign(id,now,payload)};
 const send=()=>app.inject({method:'POST',url:'/api/hooks/auth-email',headers,payload});expect((await send()).statusCode).toBe(200);expect((await send()).statusCode).toBe(200);
 expect((await app.inject({method:'POST',url:'/api/hooks/auth-email',headers,payload:payload+' '})).statusCode).toBe(401);
 const rows=await db.emailDelivery.findMany({where:{key:`auth:${createHash('sha256').update(id).digest('hex')}:0`}});expect(rows).toHaveLength(1);expect(rows[0]!.expiresAt.getTime()).toBe(Math.floor(now.getTime()/1000)*1000+60000);expect(rows[0]!.payloadCipher).not.toContain('secret-hash');
 expect((await app.inject({method:'POST',url:'/auth/admin/login',payload:{email:'bad'}})).statusCode).toBe(400);
 }finally{await app.close();}
 });
 it('denies direct client reads and forged notification audit inserts',async()=>{
 await db.$executeRawUnsafe('GRANT SELECT, INSERT ON audit_log TO authenticated');
 const rows=await db.$transaction(async tx=>{await tx.$executeRawUnsafe('SET LOCAL ROLE authenticated');return tx.$queryRawUnsafe<unknown[]>('SELECT id FROM audit_log LIMIT 1');});expect(rows).toEqual([]);
 await expect(db.$transaction(async tx=>{await tx.$executeRawUnsafe('SET LOCAL ROLE authenticated');await tx.$executeRawUnsafe("INSERT INTO audit_log(id,actor_type,action,created_at) VALUES(gen_random_uuid(),'system','brand.signup',now())");})).rejects.toThrow();
 });
});
