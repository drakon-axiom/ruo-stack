import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { publicCoaRoutes } from '../../src/routes/public-coas.ts';
const f=vi.hoisted(()=>({read:vi.fn(),find:vi.fn(),sign:vi.fn()}));
vi.mock('../../src/services/coa-views.ts',()=>({readPublicCoa:f.read}));
vi.mock('../../src/clients.ts',()=>({getClients:()=>({prisma:{coaRevision:{findUniqueOrThrow:f.find}},supabaseAdmin:{storage:{from:()=>({createSignedUrl:f.sign})}}})}));
it('opens published PDF inline, preserves attachment downloads, and denies withdrawn/private access',async()=>{
 const app=Fastify();await app.register(publicCoaRoutes);
 const id='00000000-0000-4000-8000-000000000001';
 f.read.mockResolvedValue({status:'published'});f.find.mockResolvedValue({objectKey:'private-key',status:'published'});f.sign.mockResolvedValue({data:{signedUrl:'https://storage.test/signed'}});
 try{
 const view=await app.inject(`/coa/${id}/view`);expect(view.statusCode).toBe(302);expect(view.headers.location).toBe('https://storage.test/signed');expect(f.sign).toHaveBeenLastCalledWith('private-key',300,{download:false});
 const download=await app.inject(`/coa/${id}/download`);expect(download.statusCode).toBe(302);expect(f.sign).toHaveBeenLastCalledWith('private-key',300,{download:true});
 f.sign.mockClear();f.read.mockResolvedValue({status:'withdrawn'});expect((await app.inject(`/coa/${id}/view`)).statusCode).toBe(410);expect(f.sign).not.toHaveBeenCalled();
 f.read.mockRejectedValue(Object.assign(new Error('not found'),{statusCode:404}));expect((await app.inject(`/coa/${id}/view`)).statusCode).toBe(404);expect(f.sign).not.toHaveBeenCalled();
 }finally{await app.close();}
});
