import { providerPace } from '../shipstation-budget.ts';
import { z } from 'zod';
const BASE = 'https://api.shipstation.com/v2';
const identifier = z.string().regex(/^(?:se-[a-z0-9-]+|[0-9]+)$/);
const sku = z
  .string()
  .min(1)
  .max(200)
  .refine((s) => s.trim() === s);
const count = z.number().int().nonnegative().max(2147483647);
const Product = z.object({
  product_id: z
    .union([identifier, z.number().int().positive()])
    .transform(String),
  sku: z
    .string()
    .max(1000)
    .nullish()
    .transform((s) => s ?? ''),
  name: z
    .string()
    .max(1000)
    .nullish()
    .transform((s) => s ?? ''),
  active: z.boolean(),
  is_bundle: z.boolean().nullish(),
  bundle_components: z.array(z.unknown()).nullish(),
});
const Balance = z
  .object({
    sku,
    on_hand: count,
    available: count,
    inventory_location_id: identifier.nullable().optional(),
    inventory_warehouse_id: identifier.nullish(),
  })
  .refine((r) => r.available <= r.on_hand);
export interface ProviderProduct {
  id: string;
  sku: string;
  name: string;
  active: boolean;
  bundle: boolean;
  issue?: string;
}
export interface ProviderBalance {
  sku: string;
  onHand: number;
  available: number;
  locationId: string | null;
}
export interface ProviderShipment {
  id: string;
  externalId: string | null;
  number: string | null;
  storeId: string | null;
  status: string;
  modifiedAt: string;
  items: { sku: string; quantity: number; allocationStatus: string | null }[];
}
export class InventoryProviderError extends Error {
  readonly code: string;
  readonly retryAfterSeconds: number;
  constructor(code: string, message: string, retryAfterSeconds = 60) {
    super(message);
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
export class ShipStationInventoryClient {
  private readonly key: string;
  private readonly fetcher: typeof fetch;
  private readonly pace: () => Promise<void>;
  constructor(key: string, fetcher: typeof fetch = fetch, pace = providerPace) {
    this.key = key;
    this.fetcher = fetcher;
    this.pace = pace;
  }
  private async read(path: string, query: Record<string, string> = {}) {
    await this.pace();
    const url = new URL(BASE + path);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    let response: Response;
    try {
      response = await this.fetcher(url.toString(), {
        headers: { 'API-Key': this.key },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      throw new InventoryProviderError(
        'provider_unavailable',
        'ShipStation request failed',
      );
    }
    if (!response.ok) {
      await response.body?.cancel();
      if ([401, 403].includes(response.status))
        throw new InventoryProviderError(
          'provider_auth',
          'ShipStation denied inventory access',
        );
      if (response.status === 429) {
        const retry = Number(response.headers.get('retry-after'));
        throw new InventoryProviderError(
          'provider_rate_limit',
          'ShipStation rate limit reached',
          Number.isFinite(retry) && retry > 0 ? Math.min(retry, 86400) : 60,
        );
      }
      throw new InventoryProviderError(
        'provider_unavailable',
        'ShipStation request failed',
      );
    }
    const reader = response.body?.getReader();
    if (!reader)
      throw new InventoryProviderError(
        'provider_invalid',
        'ShipStation returned an invalid response',
      );
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 2 * 1024 * 1024) {
          await reader.cancel();
          throw Error('size');
        }
        chunks.push(value);
      }
      return JSON.parse(Buffer.concat(chunks).toString()) as unknown;
    } catch {
      throw new InventoryProviderError(
        'provider_invalid',
        'ShipStation returned an invalid response',
      );
    } finally {
      reader.releaseLock();
    }
  }
  private async page(path: string, key: string, query: Record<string, string>) {
    const raw = await this.read(path, query);
    const result = z
      .object({
        page: z.number().int().positive(),
        pages: z.number().int().nonnegative().max(1000),
        total: count,
        links: z
          .object({
            next: z
              .object({ href: z.string().nullable().optional() })
              .nullable()
              .optional(),
          })
          .passthrough()
          .optional(),
      })
      .passthrough()
      .parse(raw);
    if (result.page !== Number(query.page ?? 1) || !Array.isArray(result[key]))
      throw new InventoryProviderError(
        'provider_invalid',
        'ShipStation pagination is incomplete',
      );
    const next = result.links?.next?.href;
    if (next) {
      const u = new URL(next, BASE + path);
      if (
        u.origin !== new URL(BASE).origin ||
        u.pathname !== new URL(BASE + path).pathname
      )
        throw new InventoryProviderError(
          'provider_invalid',
          'ShipStation pagination destination rejected',
        );
    }
    return {
      rows: result[key] as unknown[],
      page: result.page,
      pages: result.pages,
      total: result.total,
    };
  }
  private async all(
    path: string,
    key: string,
    query: Record<string, string> = {},
  ) {
    const rows: unknown[] = [];
    let total: number | undefined;
    let pages: number | undefined;
    for (let n = 1; n <= 1000; n++) {
      const p = await this.page(path, key, {
        ...query,
        page: String(n),
        page_size: '500',
      });
      if (total !== undefined && (total !== p.total || pages !== p.pages))
        throw new InventoryProviderError(
          'provider_invalid',
          'ShipStation changed during pagination; retry',
        );
      total = p.total;
      pages = p.pages;
      rows.push(...p.rows);
      if (rows.length > 100000)
        throw new InventoryProviderError(
          'provider_invalid',
          'ShipStation result exceeds supported size',
        );
      if (n >= pages) {
        if (rows.length !== total)
          throw new InventoryProviderError(
            'provider_invalid',
            'ShipStation pagination is incomplete',
          );
        return rows;
      }
      if (!p.rows.length)
        throw new InventoryProviderError(
          'provider_invalid',
          'ShipStation pagination is incomplete',
        );
    }
    throw new InventoryProviderError(
      'provider_invalid',
      'ShipStation pagination is incomplete',
    );
  }
  async products(input: {
    page?: number;
    search?: string;
    field?: 'sku' | 'name';
  }) {
    const pageNumber = z
      .number()
      .int()
      .min(1)
      .max(1000)
      .parse(input.page ?? 1);
    const search = z
      .string()
      .max(200)
      .parse(input.search ?? '');
    const p = await this.page('/products', 'products', {
      page: String(pageNumber),
      page_size: '50',
      ...(search ? { [input.field === 'name' ? 'name' : 'sku']: search } : {}),
    });
    return {
      products: p.rows.map((r) => this.productDto(r)),
      page: p.page,
      pages: p.pages,
      total: p.total,
    };
  }
  private productDto(raw: unknown): ProviderProduct {
    const p = Product.parse(raw);
    return {
      id: p.product_id,
      sku: p.sku,
      name: p.name,
      active: p.active,
      bundle: p.is_bundle === true || !!p.bundle_components?.length,
      ...(!p.sku.trim() ||
      p.sku !== p.sku.trim() ||
      p.sku.length > 64 ||
      !p.name.trim() ||
      p.name.length > 200
        ? { issue: 'invalid_catalog_fields' }
        : {}),
    };
  }
  async product(id: string) {
    return this.productDto(
      await this.read('/products/' + identifier.parse(id)),
    );
  }
  async warehouses() {
    return (await this.all('/inventory_warehouses', 'inventory_warehouses'))
      .map((r) =>
        z
          .object({
            inventory_warehouse_id: identifier,
            name: z.string().max(200),
          })
          .parse(r),
      )
      .map((r) => ({ id: r.inventory_warehouse_id, name: r.name }));
  }
  async locations(warehouseId: string) {
    return (
      await this.all('/inventory_locations', 'inventory_locations', {
        inventory_warehouse_id: identifier.parse(warehouseId),
      })
    )
      .map((r) =>
        z
          .object({
            inventory_location_id: identifier,
            name: z.string().max(500),
            inventory_warehouse_id: identifier,
          })
          .parse(r),
      )
      .filter((r) => r.inventory_warehouse_id === warehouseId)
      .map((r) => ({ id: r.inventory_location_id, name: r.name }));
  }
  async inventory(warehouseId: string): Promise<ProviderBalance[]> {
    const rows = await this.all('/inventory', 'inventory', {
      inventory_warehouse_id: identifier.parse(warehouseId),
      group_by: 'location',
    });
    const seen = new Set<string>();
    const representations = new Map<string, boolean>();
    return rows.map((raw) => {
      const r = Balance.parse(raw);
      if (r.inventory_warehouse_id && r.inventory_warehouse_id !== warehouseId)
        throw new InventoryProviderError(
          'provider_invalid',
          'Inventory warehouse mismatch',
        );
      const aggregate = r.inventory_location_id == null;
      if (
        representations.has(r.sku) &&
        representations.get(r.sku) !== aggregate
      )
        throw new InventoryProviderError(
          'provider_invalid',
          'Mixed inventory representations',
        );
      representations.set(r.sku, aggregate);
      const key = JSON.stringify([r.sku, r.inventory_location_id ?? null]);
      if (seen.has(key))
        throw new InventoryProviderError(
          'provider_invalid',
          'Duplicate inventory location rows',
        );
      seen.add(key);
      return {
        sku: r.sku,
        onHand: r.on_hand,
        available: r.available,
        locationId: r.inventory_location_id ?? null,
      };
    });
  }
  async shipments(externalId: string): Promise<ProviderShipment[]> {
    z.string().uuid().parse(externalId);
    const rows = await this.all('/shipments', 'shipments', {
      shipment_number: externalId,
    });
    const shipmentIds = new Set<string>();
    return rows.map((raw) => {
      const r = z
        .object({
          shipment_id: identifier,
          external_shipment_id: z.string().nullable().optional(),
          shipment_number: z.string().nullable().optional(),
          store_id: z.string().nullable().optional(),
          shipment_status: z.string(),
          modified_at: z.string().datetime({ offset: true }),
          items: z.array(
            z.object({
              sku: z.string(),
              quantity: count,
              allocation_status: z.string().nullable().optional(),
            }),
          ),
        })
        .parse(raw);
      if (shipmentIds.has(r.shipment_id))
        throw new InventoryProviderError(
          'provider_invalid',
          'Duplicate shipment identity',
        );
      shipmentIds.add(r.shipment_id);
      return {
        id: r.shipment_id,
        externalId: r.external_shipment_id ?? null,
        number: r.shipment_number ?? null,
        storeId: r.store_id ?? null,
        status: r.shipment_status,
        modifiedAt: r.modified_at,
        items: r.items.map((i) => ({
          sku: i.sku,
          quantity: i.quantity,
          allocationStatus: i.allocation_status ?? null,
        })),
      };
    });
  }
}
