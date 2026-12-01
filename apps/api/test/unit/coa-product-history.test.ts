import Fastify from 'fastify';
import { it, expect, vi } from 'vitest';
import { publicCoaRoutes } from '../../src/routes/public-coas.ts';
vi.mock('../../src/services/coa-coverage.ts', () => ({
  coverageSummary: async () => ({ state: 'none', reports: [] }),
}));
vi.mock('../../src/clients.ts', () => ({
  getClients: () => ({
    prisma: {
      catalogProduct: {
        findFirst: async () => ({
          id: '10000000-0000-4000-8000-000000000001',
          name: 'Test',
          sellingUnit: 'kits',
        }),
      },
      coaRevision: {
        findMany: async () => [
          {
            publicId: '10000000-0000-4000-8000-000000000002',
            title: null,
            reportNumber: null,
            filename: 'Old <report>.pdf',
            status: 'published',
          },
        ],
      },
    },
  }),
}));
it('retains historical product PDF references without inventing coverage', async () => {
  const app = Fastify();
  await app.register(publicCoaRoutes);
  try {
    const r = await app.inject(
      '/coa/products/10000000-0000-4000-8000-000000000001',
    );
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('Old &lt;report&gt;.pdf');
    expect(r.body).toContain('/coa/10000000-0000-4000-8000-000000000002');
    expect(r.body).not.toContain('covers 0');
  } finally {
    await app.close();
  }
});
