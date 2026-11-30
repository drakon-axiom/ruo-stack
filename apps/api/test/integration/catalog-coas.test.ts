import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { getPrisma } from '@ruostack/db';
import { lotFixture } from '../helpers/lot-fixture.ts';
import { catalogLotCoas } from '../../src/services/catalog-coas.ts';
const db=getPrisma();
describe.skipIf(process.env.RUN_DB_TESTS!=='1')('catalog lot certificates',()=>{
 afterAll(()=>db.$disconnect());
 it('groups available units by revision, preserves lot labels, and returns only safe fields',async()=>{
  const f=await lotFixture();
  await db.coaRevision.update({where:{id:f.c.id},data:{status:'published',publishedAt:new Date()}});
  await db.productLot.update({where:{id:f.lot.id},data:{onHand:250,reserved:50}});
  const other=await db.coaRevision.create({data:{documentId:f.c.documentId,uploadKey:randomUUID(),objectKey:randomUUID(),filename:'b.pdf',sizeBytes:50,sha256:'b',lab:'Lab B',reportNumber:'Report B',testDate:new Date(),uploadedBy:randomUUID(),status:'published',publishedAt:new Date()}});
  const lot=await db.productLot.create({data:{productId:f.p.id,lotCode:'B',coaRevisionId:other.id,onHand:300,state:'released'}});
  const result=(await catalogLotCoas(db,[f.p])).get(f.p.id)!;
  expect(result.map(r=>r.availableUnits).sort((a,b)=>a-b)).toEqual([200,300]);
  expect(result.find(r=>r.publicId===other.publicId)).toMatchObject({reportNumber:'Report B',lots:[{lotCode:'B',availableUnits:300}]});
  expect(JSON.stringify(result)).not.toContain('objectKey');expect(JSON.stringify(result)).not.toContain('uploadedBy');
  await db.productLot.create({data:{productId:f.p.id,lotCode:'B2',coaRevisionId:other.id,onHand:20,reserved:5,state:'released'}});
  const grouped=(await catalogLotCoas(db,[f.p])).get(f.p.id)!;
  expect(grouped).toHaveLength(2);expect(grouped.find(r=>r.publicId===other.publicId)?.availableUnits).toBe(315);
  expect(lot.id).toBeTruthy();
 });
 it('excludes private, withdrawn, expired, quarantined, recalled, depleted and untracked stock',async()=>{
  const f=await lotFixture();
  expect((await catalogLotCoas(db,[f.p])).get(f.p.id)??[]).toEqual([]);
  await db.coaRevision.update({where:{id:f.c.id},data:{status:'published',publishedAt:new Date()}});
  for(const state of ['quarantined','recalled'] as const){await db.productLot.update({where:{id:f.lot.id},data:{state}});expect((await catalogLotCoas(db,[f.p])).get(f.p.id)??[]).toEqual([]);}
  await db.productLot.update({where:{id:f.lot.id},data:{state:'released',expiresAt:new Date(0)}});
  expect((await catalogLotCoas(db,[f.p])).get(f.p.id)??[]).toEqual([]);
  await db.productLot.update({where:{id:f.lot.id},data:{expiresAt:null,reserved:500}});
  expect((await catalogLotCoas(db,[f.p])).get(f.p.id)??[]).toEqual([]);
  await db.productLot.update({where:{id:f.lot.id},data:{reserved:0}});
  expect((await catalogLotCoas(db,[{...f.p,lotTracking:false}])).size).toBe(0);
  expect((await catalogLotCoas(db,[{...f.p,status:'out_of_stock'}])).size).toBe(0);
  await db.coaRevision.update({where:{id:f.c.id},data:{status:'withdrawn'}});
  expect((await catalogLotCoas(db,[f.p])).get(f.p.id)??[]).toEqual([]);
 });
 it('holds a product with unresolved shipment evidence and scopes results to requested products',async()=>{
  const f=await lotFixture();await db.coaRevision.update({where:{id:f.c.id},data:{status:'published',publishedAt:new Date()}});
  const order=await f.order(1);await db.order.update({where:{id:order.id},data:{traceabilityStatus:'exception',traceabilityItems:{create:{productId:f.p.id,orderItemId:order.items[0]!.id,qty:1}}}});
  expect((await catalogLotCoas(db,[f.p])).get(f.p.id)??[]).toEqual([]);
  expect((await catalogLotCoas(db,[])).size).toBe(0);
 });
});
