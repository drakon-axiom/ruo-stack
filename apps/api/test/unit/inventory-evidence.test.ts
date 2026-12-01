import { it, expect } from 'vitest';
import {
  validateShipmentEvidence,
  evidenceFingerprint,
} from '../../src/services/inventory/evidence.ts';
const shipment = {
  id: 'se-1',
  externalId: null,
  number: 'order',
  storeId: 'se-store',
  status: 'label_purchased',
  modifiedAt: '2026-01-01T00:00:00Z',
  items: [{ sku: 'SKU', quantity: 1, allocationStatus: null }],
};
it('rejects ambiguous split evidence and duplicate identities', () => {
  expect(() => validateShipmentEvidence([shipment, shipment])).toThrow();
  expect(() =>
    validateShipmentEvidence([shipment, { ...shipment, id: 'se-2' }]),
  ).toThrow();
  expect(() =>
    validateShipmentEvidence([
      shipment,
      {
        ...shipment,
        id: 'se-2',
        items: [{ sku: 'OTHER', quantity: 1, allocationStatus: null }],
      },
    ]),
  ).not.toThrow();
});
it('binds confirmation to source values and snapshot identities', () => {
  const a = evidenceFingerprint({
    shipments: [shipment],
    snapshotIds: ['one'],
  });
  expect(
    evidenceFingerprint({
      shipments: [{ ...shipment, modifiedAt: '2026-01-02T00:00:00Z' }],
      snapshotIds: ['one'],
    }),
  ).not.toBe(a);
  expect(
    evidenceFingerprint({ shipments: [shipment], snapshotIds: ['two'] }),
  ).not.toBe(a);
});
