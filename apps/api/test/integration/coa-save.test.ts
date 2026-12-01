import { CoaDocuments } from '../../src/services/coa-documents.ts';
import { publishCoverage } from '../../src/services/coa-coverage.ts';
import {
  coverageSummary,
  reconcileCoverage,
} from '../../src/services/coa-coverage.ts';
import { describe, it, expect, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { getPrisma } from '@ruostack/db';
import { CoaSave } from '../../src/services/coa-save.ts';
import type { CoaStorage } from '../../src/services/coa-documents.ts';
const db = getPrisma(),
  actor = { id: randomUUID(), role: 'operations' as const };
const objects = new Map<string, Buffer>();
const storage: CoaStorage = {
  async signUpload(k) {
    return k;
  },
  async read(k) {
    if (!objects.has(k)) throw Error('missing');
    return { bytes: objects.get(k)!, type: 'application/pdf' };
  },
  async write(k, b) {
    if (objects.has(k)) throw Error('exists');
    objects.set(k, b);
  },
  async remove(k) {
    objects.delete(k);
  },
  async signDownload(k) {
    return k;
  },
};
const service = new CoaSave(db, storage);
const pdf = Buffer.from('%PDF-1.7\n%%EOF');
async function fixture() {
  const p = await db.catalogProduct.create({
    data: {
      canonicalSku: randomUUID(),
      compound: 'test',
      name: 'test',
      wholesaleStarter: 100,
      wholesalePro: 100,
      wholesaleVolume: 100,
      suggestedRetail: 100,
      isPublished: true,
    },
  });
  await db.inventoryConnection.upsert({
    where: { id: 'shipstation' },
    create: { enabled: true },
    update: { enabled: true, authFailed: false },
  });
  const m = await db.inventoryMapping.create({
    data: {
      productId: p.id,
      externalProductId: randomUUID(),
      externalSku: p.canonicalSku,
      onHand: 500,
      available: 500,
      observedAt: new Date(),
      snapshotId: randomUUID(),
      unitConfirmed: true,
    },
  });
  const intent = await service.intent(actor, p.id);
  const u = await service.upload(actor, intent.id, {
    filename: 'report.pdf',
    sizeBytes: pdf.length,
  });
  objects.set(u.uploadUrl, pdf);
  return {
    p,
    m,
    intent,
    u,
    body: {
      key: randomUUID(),
      intentId: intent.id,
      productId: p.id,
      editVersion: p.updatedAt.toISOString(),
      snapshotId: m.snapshotId,
      fields: { name: 'saved' },
      rows: [{ uploadId: u.id, quantity: 200 }],
      reason: 'Initial coverage',
    },
  };
}
describe.skipIf(process.env.RUN_DB_TESTS !== '1')('atomic COA save', () => {
  afterAll(() => db.$disconnect());
  it('publishes once without strict tracking or changing stock; lost response replays', async () => {
    const f = await fixture();
    const result = await service.save(actor, f.body);
    expect(result.product.name).toBe('saved');
    expect(await service.save(actor, f.body)).toEqual(result);
    expect(
      await db.coaCoverageBatch.count({ where: { productId: f.p.id } }),
    ).toBe(1);
    expect(
      (
        await db.inventoryMapping.findUniqueOrThrow({
          where: { productId: f.p.id },
        })
      ).onHand,
    ).toBe(500);
    expect(
      (await db.catalogProduct.findUniqueOrThrow({ where: { id: f.p.id } }))
        .lotTracking,
    ).toBe(false);
    expect(
      await db.coaRevision.count({
        where: { document: { productId: f.p.id }, status: 'published' },
      }),
    ).toBe(1);
    await expect(
      service.save(actor, { ...f.body, fields: { name: 'different' } }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
  it('rejects over-coverage atomically and retains verified upload for retry', async () => {
    const f = await fixture();
    await expect(
      service.save(actor, {
        ...f.body,
        rows: [{ uploadId: f.u.id, quantity: 501 }],
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(
      (await db.catalogProduct.findUniqueOrThrow({ where: { id: f.p.id } }))
        .name,
    ).toBe('test');
    await service.save(actor, f.body);
  });
  it('rejects other actors, stale versions and malformed PDFs', async () => {
    const f = await fixture();
    await expect(
      service.save({ ...actor, id: randomUUID() }, f.body),
    ).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      service.save(actor, { ...f.body, snapshotId: randomUUID() }),
    ).rejects.toMatchObject({ statusCode: 409 });
    const g = await fixture();
    objects.set(g.u.uploadUrl, Buffer.alloc(pdf.length));
    await expect(service.save(actor, g.body)).rejects.toMatchObject({
      statusCode: 400,
    });
  });
  it('allows one concurrent save and refuses the stale competing edit', async () => {
    const f = await fixture();
    const results = await Promise.allSettled([
      service.save(actor, f.body),
      service.save(actor, { ...f.body, key: randomUUID() }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });
  it('shows 200/300, leaves incoming stock uncovered, and hides uncertain quantities without hiding PDFs', async () => {
    const f = await fixture();
    const u = await service.upload(actor, f.intent.id, {
      filename: 'second.pdf',
      sizeBytes: pdf.length + 1,
    });
    objects.set(u.uploadUrl, Buffer.concat([pdf, Buffer.from('\n')]));
    await service.save(actor, {
      ...f.body,
      rows: [
        { uploadId: f.u.id, quantity: 200 },
        { uploadId: u.id, quantity: 300 },
      ],
    });
    let view = await coverageSummary(db, f.p.id);
    expect(view.reports.map((r) => r.quantity).sort()).toEqual([200, 300]);
    expect(view.state).toBe('covered');
    async function sync(onHand: number) {
      const snapshotId = randomUUID();
      await db.$transaction(async (tx) => {
        await tx.inventoryMapping.update({
          where: { productId: f.p.id },
          data: { onHand, available: onHand, snapshotId },
        });
        await reconcileCoverage(tx, f.p.id, onHand, snapshotId, 0);
      });
    }
    await sync(600);
    view = await coverageSummary(db, f.p.id);
    expect(view.uncovered).toBe(100);
    await sync(450);
    view = await coverageSummary(db, f.p.id);
    expect(view.state).toBe('reconciling');
    expect(view.reports).toHaveLength(2);
    expect(view.reports.every((r) => r.quantity === null)).toBe(true);
    await sync(500);
    expect((await coverageSummary(db, f.p.id)).state).toBe('reconciling');
  });
  it('new drafts keep PDFs private and reject cross-product revisions', async () => {
    const intent = await service.intent(actor);
    const u = await service.upload(actor, intent.id, {
      filename: 'draft.pdf',
      sizeBytes: pdf.length,
    });
    objects.set(u.uploadUrl, pdf);
    const result = await service.save(actor, {
      key: randomUUID(),
      intentId: intent.id,
      snapshotId: null,
      fields: {
        canonical_sku: randomUUID(),
        compound: 'test',
        name: 'draft',
        wholesale_starter: 100,
        wholesale_pro: 100,
        wholesale_volume: 100,
        suggested_retail: 100,
      },
      rows: [{ uploadId: u.id, quantity: 200 }],
      reason: 'Draft attachment',
    });
    expect(result.coverage.reports).toHaveLength(0);
    const revision = await db.coaRevision.findFirstOrThrow({
      where: { document: { productId: result.product.id } },
    });
    expect(revision.status).toBe('awaiting_review');
    const f = await fixture();
    await expect(
      service.save(actor, {
        ...f.body,
        rows: [{ revisionId: revision.id, quantity: 1 }],
      }),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('deduplicates identical PDFs and retains committed final objects through expiry cleanup', async () => {
    const f = await fixture();
    const second = await service.upload(actor, f.intent.id, {
      filename: 'same.pdf',
      sizeBytes: pdf.length,
    });
    objects.set(second.uploadUrl, pdf);
    await service.save(actor, {
      ...f.body,
      rows: [
        { uploadId: f.u.id, quantity: 200 },
        { uploadId: second.id, quantity: 300 },
      ],
    });
    expect(
      await db.coaRevision.count({
        where: { document: { productId: f.p.id } },
      }),
    ).toBe(1);
    expect((await coverageSummary(db, f.p.id)).reports[0]?.quantity).toBe(500);
    const revision = await db.coaRevision.findFirstOrThrow({
      where: { document: { productId: f.p.id } },
    });
    await db.coaSaveIntent.update({
      where: { id: f.intent.id },
      data: { expiresAt: new Date(0) },
    });
    await service.cleanup();
    expect(objects.has(revision.objectKey!)).toBe(true);
    expect(objects.has(f.u.uploadUrl)).toBe(false);
  });
  it('repairs uncertain coverage explicitly, archives exhausted batches and records reasons', async () => {
    const f = await fixture();
    await service.save(actor, f.body);
    const snapshotId = randomUUID();
    await db.$transaction(async (tx) => {
      await tx.inventoryMapping.update({
        where: { productId: f.p.id },
        data: { onHand: 100, available: 100, snapshotId },
      });
      await reconcileCoverage(tx, f.p.id, 100, snapshotId, 0);
    });
    const p = await db.catalogProduct.findUniqueOrThrow({
        where: { id: f.p.id },
      }),
      batch = await db.coaCoverageBatch.findFirstOrThrow({
        where: { productId: p.id },
      }),
      intent = await service.intent(actor, p.id);
    await service.save(actor, {
      ...f.body,
      key: randomUUID(),
      intentId: intent.id,
      editVersion: p.updatedAt.toISOString(),
      snapshotId,
      rows: [{ id: batch.id, quantity: 100 }],
      reason: 'Count verified against packing record',
      reconcile: true,
    });
    expect((await coverageSummary(db, p.id)).covered).toBe(100);
    expect(
      (
        await db.inventoryException.findUniqueOrThrow({
          where: { key: `coa:${p.id}` },
        })
      ).status,
    ).toBe('resolved');
    expect(
      await db.coaCoverageMovement.count({
        where: {
          batchId: batch.id,
          reason: 'Count verified against packing record',
        },
      }),
    ).toBe(1);
  });
  it('expires uploads and rejects unsupported roles', async () => {
    const f = await fixture();
    await db.coaSaveIntent.update({
      where: { id: f.intent.id },
      data: { expiresAt: new Date(0) },
    });
    await expect(service.save(actor, f.body)).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(
      service.intent({ ...actor, role: 'support' }, f.p.id),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
  it('publishes reconciled draft attachments with the product and refuses stale stock', async () => {
    const f = await fixture();
    await db.catalogProduct.update({
      where: { id: f.p.id },
      data: { isPublished: false },
    });
    const p = await db.catalogProduct.findUniqueOrThrow({
      where: { id: f.p.id },
    });
    await service.save(actor, {
      ...f.body,
      editVersion: p.updatedAt.toISOString(),
    });
    expect((await coverageSummary(db, p.id)).reports).toHaveLength(0);
    await db.$transaction((tx) => publishCoverage(tx, p.id, actor.id));
    expect((await coverageSummary(db, p.id)).reports).toHaveLength(1);
    await db.inventoryMapping.update({
      where: { productId: p.id },
      data: { observedAt: new Date(0) },
    });
    await expect(
      db.$transaction((tx) => publishCoverage(tx, p.id, actor.id)),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('review: advanced publishing cannot expose a never-published draft attachment', async () => {
    const f = await fixture();
    await db.catalogProduct.update({
      where: { id: f.p.id },
      data: { isPublished: false },
    });
    const p = await db.catalogProduct.findUniqueOrThrow({
      where: { id: f.p.id },
    });
    await service.save(actor, {
      ...f.body,
      editVersion: p.updatedAt.toISOString(),
    });
    const r = await db.coaRevision.findFirstOrThrow({
      where: { document: { productId: p.id } },
    });
    const docs = new CoaDocuments(db, storage);
    await docs.reviewCoaRevision(actor, r.id, 'approved');
    await expect(docs.publishCoaRevision(actor, r.id)).rejects.toMatchObject({
      statusCode: 409,
    });
    await db.$transaction((tx) => publishCoverage(tx, p.id, actor.id));
    expect(
      (await db.coaRevision.findUniqueOrThrow({ where: { id: r.id } })).status,
    ).toBe('published');
  });
  it('review: unrelated edits preserve uncertainty and work while inventory is stale', async () => {
    const f = await fixture();
    await service.save(actor, f.body);
    const snapshotId = randomUUID();
    await db.$transaction(async (tx) => {
      await tx.inventoryMapping.update({
        where: { productId: f.p.id },
        data: { onHand: 450, available: 450, snapshotId },
      });
      await reconcileCoverage(tx, f.p.id, 450, snapshotId, 0);
    });
    async function edit() {
      const p = await db.catalogProduct.findUniqueOrThrow({
          where: { id: f.p.id },
        }),
        b = await db.coaCoverageBatch.findFirstOrThrow({
          where: { productId: p.id },
        }),
        i = await service.intent(actor, p.id);
      return service.save(actor, {
        ...f.body,
        key: randomUUID(),
        intentId: i.id,
        editVersion: p.updatedAt.toISOString(),
        snapshotId,
        rows: [{ id: b.id, quantity: b.remaining }],
        fields: { name: 'Only name changed' },
      });
    }
    await edit();
    expect((await coverageSummary(db, f.p.id)).state).toBe('reconciling');
    await db.inventoryMapping.update({
      where: { productId: f.p.id },
      data: { observedAt: new Date(0) },
    });
    await expect(edit()).resolves.toBeTruthy();
  });
  it('review: rejected draft coverage can be archived without trapping product edits', async () => {
    const f = await fixture();
    await db.catalogProduct.update({
      where: { id: f.p.id },
      data: { isPublished: false },
    });
    let p = await db.catalogProduct.findUniqueOrThrow({
      where: { id: f.p.id },
    });
    await service.save(actor, {
      ...f.body,
      editVersion: p.updatedAt.toISOString(),
    });
    const r = await db.coaRevision.findFirstOrThrow({
      where: { document: { productId: p.id } },
    });
    await new CoaDocuments(db, storage).reviewCoaRevision(
      actor,
      r.id,
      'rejected',
    );
    p = await db.catalogProduct.findUniqueOrThrow({ where: { id: p.id } });
    const b = await db.coaCoverageBatch.findFirstOrThrow({
        where: { productId: p.id },
      }),
      i = await service.intent(actor, p.id);
    await expect(
      service.save(actor, {
        ...f.body,
        key: randomUUID(),
        intentId: i.id,
        editVersion: p.updatedAt.toISOString(),
        rows: [{ id: b.id, quantity: 0 }],
      }),
    ).resolves.toBeTruthy();
  });
  it('review: aggregate field changes retain catalog before/after audit values', async () => {
    const f = await fixture();
    await service.save(actor, {
      ...f.body,
      fields: { name: 'Changed', wholesale_starter: 222 },
    });
    const audits = await db.auditLog.findMany({
      where: { targetId: f.p.id, action: 'catalog.updated' },
    });
    expect(audits).toHaveLength(1);
    expect(audits[0]?.before).toMatchObject({
      name: 'test',
      wholesale_starter: 100,
    });
    expect(audits[0]?.after).toMatchObject({
      name: 'Changed',
      wholesale_starter: 222,
    });
  });

  it('review: concurrent identical retry returns the stored result after intent commits', async () => {
    const f = await fixture(),
      other = new CoaSave(db, storage);
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>((r) => (enter = r)),
      gate = new Promise<void>((r) => (release = r));
    const owned = other.owned.bind(other);
    other.owned = async (...args) => {
      enter();
      await gate;
      return owned(...args);
    };
    const retry = other.save(actor, f.body);
    await entered;
    const result = await service.save(actor, f.body);
    release();
    await expect(retry).resolves.toEqual(result);
  });
  it('review: draft publication counts released physical coverage too', async () => {
    const f = await fixture();
    await db.catalogProduct.update({
      where: { id: f.p.id },
      data: { isPublished: false },
    });
    const p = await db.catalogProduct.findUniqueOrThrow({
      where: { id: f.p.id },
    });
    await service.save(actor, {
      ...f.body,
      editVersion: p.updatedAt.toISOString(),
      rows: [{ uploadId: f.u.id, quantity: 400 }],
    });
    const r = await db.coaRevision.findFirstOrThrow({
      where: { document: { productId: p.id } },
    });
    await db.productLot.create({
      data: {
        productId: p.id,
        coaRevisionId: r.id,
        lotCode: randomUUID(),
        state: 'released',
        onHand: 200,
      },
    });
    await expect(
      db.$transaction((tx) => publishCoverage(tx, p.id, actor.id)),
    ).rejects.toMatchObject({ statusCode: 409 });
  });
  it('review: one storage cleanup failure does not block later expired uploads', async () => {
    const first = await fixture(),
      second = await fixture();
    await db.coaSaveIntent.updateMany({
      where: { id: { in: [first.intent.id, second.intent.id] } },
      data: { expiresAt: new Date(0) },
    });
    const failing = new CoaSave(db, {
      ...storage,
      async remove(key) {
        if (key === first.u.uploadUrl) throw Error('storage outage');
        await storage.remove(key);
      },
    });
    await expect(failing.cleanup()).resolves.toBeDefined();
    expect(objects.has(second.u.uploadUrl)).toBe(false);
    expect(objects.has(first.u.uploadUrl)).toBe(true);
  });
});
