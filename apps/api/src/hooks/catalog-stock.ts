import {inventoryAvailability} from '../services/inventory/availability.ts';
import { availableProductUnits } from '../services/lot-inventory.ts';
import type { PrismaClient, CatalogProduct } from '@ruostack/db';
import { AUDIT_ACTIONS, isStoreSellable } from '@ruostack/shared';
import { getClients } from '../clients.ts';
import { writeAudit } from '../audit.ts';
import { decryptStoreCreds, getProductIdBySku, updateProductStock } from '../services/woo.ts';

/**
 * Stock push (fulfillment plan §3): when a catalog SKU's availability changes,
 * flip the matched product in every connected WooCommerce store in/out of stock
 * so brands can't sell the unfulfillable. "Availability" means `isStoreSellable`
 * — in_stock AND published AND not archived — so unpublish/archive pull a product
 * from every storefront too. Best-effort + resilient — one store's
 * failure neither blocks the others nor throws into the admin stock toggle; a
 * failing store is flagged on its connection. Matched by exact canonical SKU
 * (provisioned products carry it).
 *
 * TODO: move to a queue when store counts grow (this fans out inline).
 */
export async function onCatalogStockChanged(product: CatalogProduct, strict=false, db?:PrismaClient): Promise<void> {
  const prisma = db ?? getClients().prisma;
  // Sellability, not raw stock state: an unpublished or archived product must be
  // out-of-stock in every store, and must STAY that way if someone later toggles
  // its stock status.
  const inventory=(await inventoryAvailability(prisma,[product.id])).get(product.id);
  const inStock = (!inventory?.managed||(inventory.availableToOrder??0)>0) && isStoreSellable(product) && (!product.lotTracking || await availableProductUnits(prisma,product.id)>0);
  const conns = await prisma.brandStoreConnection.findMany({ where: { platform: 'woocommerce', status: {in: strict?['active','error']:['active']} } });
  if (conns.length === 0) return;

  // A brand may carry this product under its canonical SKU AND/or aliased SKUs.
  const aliases = await prisma.productAlias.findMany({ where: { productId: product.id }, select: { brandId: true, wooSku: true } });
  const aliasByBrand = new Map<string, string[]>();
  for (const a of aliases) {
    const arr = aliasByBrand.get(a.brandId) ?? [];
    arr.push(a.wooSku);
    aliasByBrand.set(a.brandId, arr);
  }

  let pushed = 0;
  let missing = 0;
  let failed = 0;
  for (const conn of conns) {
    const skus = [...new Set([product.canonicalSku, ...(aliasByBrand.get(conn.brandId) ?? [])])];
    try {
      const creds = decryptStoreCreds(conn);
      let matchedHere = false;
      for (const sku of skus) {
        const wooId = await getProductIdBySku(creds, sku);
        if (wooId === null) continue;
        await updateProductStock(creds, wooId, inStock);
        pushed++;
        matchedHere = true;
      }
      if (!matchedHere) missing++;
    } catch (e) {
      failed++;
      await prisma.brandStoreConnection
        .update({ where: { id: conn.id }, data: { status: 'error', lastError: `stock push failed: ${e instanceof Error ? e.message.slice(0, 160) : ''}` } })
        .catch(() => {});
    }
  }

  if (pushed > 0 || failed > 0) {
    await writeAudit(prisma, {
      actorType: 'system',
      actorId: null,
      action: AUDIT_ACTIONS.storeStockPushed,
      targetType: 'catalog_product',
      targetId: product.id,
      after: { sku: product.canonicalSku, in_stock: inStock, pushed, missing, failed },
      ip: null,
    });
  }
  if(strict&&failed)throw new Error('Stock writeback incomplete');
  // eslint-disable-next-line no-console
  console.log(`[stock-push] ${product.canonicalSku} → ${inStock ? 'instock' : 'outofstock'}: pushed=${pushed} missing=${missing} failed=${failed}`);
}
