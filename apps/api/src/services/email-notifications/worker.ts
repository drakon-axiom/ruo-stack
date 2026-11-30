import {getClients} from '../../clients.ts';
import {loadConfig} from '../../config.ts';
import {withWorkerLock,guardWorkerPrisma,isWorkerBusy} from '../worker-lock.ts';
import {startPeriodicWorker} from '../periodic-worker.ts';
import {dispatchNotificationEvent} from './events.ts';
import {deliverEmail} from './delivery.ts';
export function startEmailNotificationWorker(log:(message:string)=>void){
 return startPeriodicWorker(async()=>{
  const cfg=loadConfig();if(!cfg.EMAIL_NOTIFICATIONS_ENABLED||!cfg.RESEND_API_KEY)return;
  try{await withWorkerLock('email-notifications',async ownership=>{
   const c=getClients();const db=guardWorkerPrisma(c.prisma,ownership);
   const events=await db.notificationEvent.findMany({where:{status:'pending',nextAttemptAt:{lte:new Date()}},orderBy:{createdAt:'asc'},take:25});
   for(const e of events){try{await dispatchNotificationEvent(db,c.supabaseAdmin,e.id);}catch{
    await db.notificationEvent.update({where:{id:e.id},data:{attempts:{increment:1},status:e.attempts>=7?'failed':'pending',nextAttemptAt:new Date(Date.now()+Math.min(3600000,30000*2**e.attempts)),lastError:'Could not resolve notification recipients; review account and event'}});
   }}
   const deliveries=await db.emailDelivery.findMany({where:{status:{in:['pending','sending']},nextAttemptAt:{lte:new Date()}},orderBy:[{expiresAt:'asc'},{createdAt:'asc'}],take:25});
   for(const d of deliveries){await ownership.assertOwned();await deliverEmail(db,c.email,d.id,c.supabaseAdmin);await new Promise(resolve=>setTimeout(resolve,600));}
  });}catch(e){if(!isWorkerBusy(e))log('Email notification worker failed; queued records retained');}
 },30000);
}
