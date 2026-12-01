import { z } from 'zod';
import { CatalogCreateSchema, CatalogUpdateSchema } from './dto.ts';
export const CoaCoverageRowSchema = z
  .object({
    id: z.string().uuid().optional(),
    uploadId: z.string().uuid().optional(),
    revisionId: z.string().uuid().optional(),
    quantity: z.number().int().min(0).max(2147483647),
    title: z.string().trim().max(200).optional(),
    lab: z.string().trim().max(200).optional(),
    reportNumber: z.string().trim().max(200).optional(),
    testDate: z.string().date().optional(),
    lotCode: z.string().trim().max(200).optional(),
    expiresAt: z.string().date().optional(),
  })
  .refine((r) => !!r.id || !!r.uploadId || !!r.revisionId, 'Choose a PDF')
  .refine((r) => !!r.id || r.quantity > 0, 'New coverage must be positive');
export const CoaSaveSchema = z.object({
  key: z.string().uuid(),
  intentId: z.string().uuid(),
  productId: z.string().uuid().optional(),
  editVersion: z.string().datetime().optional(),
  snapshotId: z.string().uuid().nullable(),
  fields: z.union([CatalogCreateSchema, CatalogUpdateSchema]),
  rows: z.array(CoaCoverageRowSchema).max(100),
  reconcile: z.boolean().default(false),
  reason: z.string().trim().min(1).max(1000),
});
export type CoaCoverageRow = z.infer<typeof CoaCoverageRowSchema>;
export interface CoaCoverageSummary {
  state: 'none' | 'partial' | 'covered' | 'reconciling';
  covered: number | null;
  uncovered: number | null;
  onHand: number | null;
  snapshotId: string | null;
  reports: {
    publicId: string;
    title: string;
    lab: string | null;
    reportNumber: string | null;
    testDate: string | null;
    quantity: number | null;
    lots: { lotCode: string; quantity: number }[];
  }[];
}
