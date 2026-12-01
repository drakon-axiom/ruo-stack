export interface CustomerInventory {
  availableToOrder: number | null;
  state: string;
  observedAt: string | null;
}
export function InventoryLabel({
  inventory,
  unit = 'unit',
}: {
  inventory?: CustomerInventory;
  unit?: string;
}) {
  if (!inventory)
    return (
      <span className="text-xs text-content-muted">
        Quantity tracking not yet enabled
      </span>
    );
  return (
    <div className="text-sm">
      {inventory.availableToOrder == null ? (
        <span>Inventory temporarily unavailable</span>
      ) : (
        <span>
          Available to order: {inventory.availableToOrder.toLocaleString()}{' '}
          {unit}
        </span>
      )}
      {inventory.observedAt && (
        <p className="text-xs text-content-muted">
          Updated {new Date(inventory.observedAt).toLocaleString()}
        </p>
      )}
    </div>
  );
}
