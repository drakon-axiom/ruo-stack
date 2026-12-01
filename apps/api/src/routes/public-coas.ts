import { coverageSummary } from '../services/coa-coverage.ts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { getClients } from '../clients.ts';
import { NotFound, HttpError } from '../errors.ts';
import { readPublicCoa } from '../services/coa-views.ts';
import { coaStorage } from '../services/coa-storage.ts';
const escape = (s: string | null) =>
  (s ?? 'Not provided').replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]!,
  );
const html = (body: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Certificate of Analysis</title><main>${body}</main></html>`;
export async function publicCoaRoutes(app: FastifyInstance) {
  const { prisma } = getClients();
  const params = z.object({ publicId: z.string().uuid() });
  app.addHook('onSend', async (req, reply, payload) => {
    if (req.url.startsWith('/coa/'))
      reply
        .header('cache-control', 'no-store')
        .header('x-content-type-options', 'nosniff')
        .header(
          'content-security-policy',
          "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        );
    return payload;
  });
  app.get('/coa/:publicId', async (req, reply) => {
    const { publicId } = params.parse(req.params);
    const doc = await readPublicCoa(prisma, publicId);
    if (req.headers.accept?.includes('application/json')) return doc;
    return reply
      .type('text/html')
      .send(
        html(
          `<h1>${escape(doc.product)}</h1><p>${escape(doc.title)} · ${escape(doc.lab)} · ${doc.testDate ?? 'Date not provided'}</p><p>Status: ${doc.status}</p>${doc.status === 'withdrawn' ? '<p>This report has been withdrawn. Contact the supplier.</p>' : `<a href="/coa/${publicId}/download">Download PDF</a>`}<p>This is a product certificate reference. An order’s actual lot assignment is shown in its order details.</p>`,
        ),
      );
  });
  // Both actions recheck publication; signed URLs expire after five minutes.
  for (const action of ['view', 'download'] as const) {
    app.get(`/coa/:publicId/${action}`, async (req, reply) => {
      const { publicId } = params.parse(req.params);
      const doc = await readPublicCoa(prisma, publicId);
      if (doc.status !== 'published')
        throw new HttpError(410, 'withdrawn', 'Certificate withdrawn');
      const row = await prisma.coaRevision.findUniqueOrThrow({
        where: { publicId },
      });
      if (!row.objectKey || row.status !== 'published') throw NotFound();
      return reply.redirect(
        await coaStorage().signDownload(
          row.objectKey,
          300,
          action === 'download',
        ),
      );
    });
  }
  app.get('/coa/products/:publicId', async (req, reply) => {
    const { publicId } = params.parse(req.params);
    const p = await prisma.catalogProduct.findFirst({
      where: { id: publicId, isPublished: true, archived: false },
    });
    if (!p) throw NotFound();
    const coverage = await coverageSummary(prisma, p.id);
    const history = (
      await prisma.coaRevision.findMany({
        where: {
          document: { productId: p.id },
          status: { in: ['published', 'withdrawn'] },
          publishedAt: { not: null },
          objectKey: { not: null },
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      })
    ).filter((r) => !coverage.reports.some((c) => c.publicId === r.publicId));
    return reply
      .type('text/html')
      .send(
        html(
          `<h1>${escape(p.name)} — certificates</h1><p>Product coverage is separate from shipped lot evidence shown on your order.</p>${coverage.state === 'reconciling' ? '<p>COA quantities are being reconciled</p>' : ''}<ul>${coverage.reports.map((d) => `<li>${escape(d.title)}${d.quantity === null ? '' : ` — covers ${d.quantity} ${escape(p.sellingUnit)}`} · <a href="/coa/${d.publicId}/view">View</a> · <a href="/coa/${d.publicId}/download">Download</a></li>`).join('')}</ul>${!coverage.reports.length ? '<p>COA not yet available for current inventory</p>' : ''}${history.length ? `<h2>Report references and history</h2><p>These reports do not assert current stock coverage.</p><ul>${history.map((r) => `<li><a href="/coa/${r.publicId}">${escape(r.title || r.reportNumber || r.filename)}</a>${r.status === 'withdrawn' ? ' — withdrawn' : ''}</li>`).join('')}</ul>` : ''}`,
        ),
      );
  });
}
