export interface InventoryAvailability {
  managed: boolean;
  onHand: number | null;
  providerAvailable: number | null;
  pendingCommitments: number;
  availableToOrder: number | null;
  observedAt: string | null;
  state: 'shadow' | 'current' | 'stale' | 'unknown' | 'paused';
  reason: string | null;
}
