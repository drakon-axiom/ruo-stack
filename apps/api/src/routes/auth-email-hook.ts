import type {FastifyInstance} from 'fastify';
import {createHash} from 'node:crypto';
import {loadConfig} from '../config.ts';
import {getClients} from '../clients.ts';
import {HttpError,Unauthorized,BadRequest} from '../errors.ts';
import {verifyAuthEmail,authEmailMessages} from '../services/email-notifications/auth-hook.ts';
import {queueEmail} from '../services/email-notifications/delivery.ts';
export async function authEmailHookRoutes(app:FastifyInstance){
 // Encapsulated parser keeps the exact signed bytes; other API routes retain JSON parsing.
 app.removeContentTypeParser('application/json');app.addContentTypeParser('application/json',{parseAs:'string'},(_req,body,done)=>done(null,body));
 app.post('/api/hooks/auth-email',{bodyLimit:65536},async req=>{
  const cfg=loadConfig();if(!cfg.AUTH_EMAIL_HOOK_SECRET||!cfg.EMAIL_NOTIFICATIONS_ENABLED||!cfg.RESEND_API_KEY)throw new HttpError(503,'email_unavailable','Email delivery is not configured');
  const headers:Record<string,string>={};for(const k of ['webhook-id','webhook-timestamp','webhook-signature']){const v=req.headers[k];if(typeof v!=='string')throw Unauthorized();headers[k]=v;}
  let payload:unknown;try{payload=verifyAuthEmail(String(req.body),headers,cfg.AUTH_EMAIL_HOOK_SECRET);}catch{throw Unauthorized('Invalid email hook signature');}
  let messages;try{messages=authEmailMessages(payload,cfg.SUPABASE_URL,cfg.BRAND_PORTAL_URL);}catch{throw BadRequest('invalid_auth_email','Unsupported or incomplete auth email request');}
  const key=createHash('sha256').update(headers['webhook-id']!).digest('hex');
  const expiresAt=new Date(Number(headers['webhook-timestamp'])*1000+Math.min(600,cfg.AUTH_EMAIL_TOKEN_TTL_SECONDS)*1000);
  await getClients().prisma.$transaction(async tx=>{for(const [index,m] of messages.entries())await queueEmail(tx,{key:`auth:${key}:${index}`,type:m.type,to:m.to,values:m.values,expiresAt});});
  return {};
 });
}
