import { z } from 'zod';
export const COA_MAX_BYTES = 10 * 1024 * 1024;
export function classifyLegacyCoa(input: string | null | undefined): {
  kind: 'url' | 'reference' | 'empty';
  value: string | null;
} {
  const value = input?.trim();
  if (!value) return { kind: 'empty', value: null };
  try {
    const url = new URL(value);
    if (
      value.length <= 2048 &&
      /^https:\/\//i.test(value) &&
      !/[\s\\]/.test(value) &&
      url.protocol === 'https:' &&
      !url.username &&
      !url.password
    )
      return { kind: 'url', value };
  } catch {
    /* opaque legacy reference */
  }
  return { kind: 'reference', value };
}
export const CoaReferenceSchema = z
  .string()
  .trim()
  .max(2048)
  .refine(
    (value) =>
      !value ||
      classifyLegacyCoa(value).kind === 'url' ||
      (value.length <= 120 && !/^[a-z][a-z\d+.-]*:|[\/\\]/i.test(value)),
    'Use an HTTPS URL without credentials, or a plain COA reference (up to 120 characters)',
  );

export const CoaUploadSchema = z.object({
  productId: z.string().uuid(),
  documentId: z.string().uuid().optional(),
  filename: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/\.pdf$/i),
  sizeBytes: z.number().int().positive().max(COA_MAX_BYTES),
  lab: z.string().trim().min(1).max(200).optional(),
  reportNumber: z.string().trim().min(1).max(200).optional(),
  testDate: z.string().date().optional(),
});
export type CoaUploadInput = z.infer<typeof CoaUploadSchema>;
export interface CoaRevisionDto {
  id: string;
  documentId: string;
  publicId: string;
  filename: string;
  sizeBytes: number;
  lab: string | null;
  reportNumber: string | null;
  testDate: string | null;
  status: string;
  createdAt: string;
  sha256: string | null;
  withdrawalReason: string | null;
}

/** Public certificate coverage of currently available shared inventory. */
export interface CatalogLotCoa {
  publicId: string;
  reportNumber: string | null;
  lab: string | null;
  testDate: string | null;
  availableUnits: number;
  lots: { lotCode: string; availableUnits: number }[];
}
