import type {Prisma} from '@ruostack/db';
import {hashToken,randomToken,hashPassword} from '../crypto.ts';
import {loadConfig} from '../config.ts';
import {queueEmail} from './email-notifications/delivery.ts';
export const invitationHash=(token:string)=>hashToken(`admin-invite:${token}`);
export async function queueAdminInvitation(tx:Prisma.TransactionClient,admin:{id:string;email:string;fullName:string;role:string}){
 const token=randomToken(32),tokenHash=invitationHash(token),expiresAt=new Date(Date.now()+22*3600000);
 await tx.adminUser.update({where:{id:admin.id},data:{passwordHash:await hashPassword(randomToken(32)),mfaEnrollmentHash:null,mfaEnrollmentExpiresAt:null,mfaPendingSecret:null}});
 await tx.adminSession.updateMany({where:{adminUserId:admin.id,revokedAt:null},data:{revokedAt:new Date()}});
 await tx.adminPasswordResetToken.updateMany({where:{adminUserId:admin.id,usedAt:null},data:{usedAt:new Date()}});
 await tx.emailDelivery.updateMany({where:{key:{startsWith:`admin-invite:${admin.id}`},status:{in:['pending','sending','failed']}},data:{status:'cancelled',payloadCipher:'',leaseUntil:null,lastError:'Invitation replaced'}});
 await tx.adminPasswordResetToken.create({data:{adminUserId:admin.id,tokenHash,expiresAt}});
 await queueEmail(tx,{key:`admin-invite:${admin.id}:${tokenHash}`,type:'admin_invitation',to:admin.email,expiresAt,adminInvitation:{adminId:admin.id,tokenHash},values:{name:admin.fullName,account:'RUOStack Admin',role:admin.role,details:`Create your password using the link below, then sign in and set up your authenticator app. This one-use link expires in 22 hours.`,action_url:`${loadConfig().ADMIN_PORTAL_URL}/create-password#token=${token}`}});
}
