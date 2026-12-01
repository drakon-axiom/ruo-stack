-- AlterTable
ALTER TABLE "catalog_product" ADD COLUMN     "inventory_setup_required" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "selling_unit" TEXT NOT NULL DEFAULT 'unit',
ADD COLUMN     "unit_contents" TEXT;

-- AlterTable
ALTER TABLE "order" ADD COLUMN     "inventory_state" TEXT NOT NULL DEFAULT 'unmanaged';

-- AlterTable
ALTER TABLE "order_item" ADD COLUMN     "fulfillment_sku" TEXT,
ADD COLUMN     "selling_unit" TEXT;

-- CreateTable
CREATE TABLE "inventory_connection" (
    "id" TEXT NOT NULL DEFAULT 'shipstation',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "warehouse_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "remote_store_id" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "poll_seconds" INTEGER NOT NULL DEFAULT 900,
    "stale_seconds" INTEGER NOT NULL DEFAULT 2700,
    "next_sync_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "auth_failed" BOOLEAN NOT NULL DEFAULT false,
    "last_success_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inventory_connection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_mapping" (
    "product_id" UUID NOT NULL,
    "external_product_id" TEXT NOT NULL,
    "external_sku" TEXT NOT NULL,
    "unit_confirmed" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 0,
    "on_hand" INTEGER,
    "available" INTEGER,
    "observed_at" TIMESTAMP(3),
    "snapshot_id" UUID,
    "issue" TEXT,
    "activated_at" TIMESTAMP(3),
    "activation_reason" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inventory_mapping_pkey" PRIMARY KEY ("product_id")
);

-- CreateTable
CREATE TABLE "inventory_sync_run" (
    "id" UUID NOT NULL,
    "trigger" TEXT NOT NULL,
    "product_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'pending',
    "config_version" INTEGER NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "last_error" TEXT,
    "summary" JSONB,

    CONSTRAINT "inventory_sync_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_balance" (
    "id" UUID NOT NULL,
    "run_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "warehouse_id" TEXT NOT NULL,
    "location_id" TEXT NOT NULL,
    "on_hand" INTEGER NOT NULL,
    "available" INTEGER NOT NULL,

    CONSTRAINT "inventory_balance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_reservation" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "qty" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'held',
    "snapshot_id" UUID,
    "evidence" JSONB,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inventory_reservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_exception" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "product_id" UUID,
    "order_id" UUID,
    "detail" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "evidence" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "resolved_at" TIMESTAMP(3),
    "resolved_by" UUID,
    "reason" TEXT,

    CONSTRAINT "inventory_exception_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_operation" (
    "key" UUID NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_operation_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "inventory_mapping_external_product_id_key" ON "inventory_mapping"("external_product_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_mapping_external_sku_key" ON "inventory_mapping"("external_sku");

-- CreateIndex
CREATE INDEX "inventory_sync_run_status_next_attempt_at_idx" ON "inventory_sync_run"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_balance_run_id_product_id_warehouse_id_location_i_key" ON "inventory_balance"("run_id", "product_id", "warehouse_id", "location_id");

-- CreateIndex
CREATE INDEX "inventory_reservation_product_id_state_idx" ON "inventory_reservation"("product_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_reservation_order_id_product_id_key" ON "inventory_reservation"("order_id", "product_id");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_exception_key_key" ON "inventory_exception"("key");

-- CreateIndex
CREATE INDEX "inventory_exception_status_created_at_idx" ON "inventory_exception"("status", "created_at");

-- AddForeignKey
ALTER TABLE "inventory_mapping" ADD CONSTRAINT "inventory_mapping_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "catalog_product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_balance" ADD CONSTRAINT "inventory_balance_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "inventory_sync_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_reservation" ADD CONSTRAINT "inventory_reservation_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_reservation" ADD CONSTRAINT "inventory_reservation_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "catalog_product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Inventory is accessible only through the authorized API, never the Data API.
ALTER TABLE inventory_connection ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_mapping ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_sync_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_balance ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_reservation ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_exception ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory_operation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON inventory_connection, inventory_mapping, inventory_sync_run, inventory_balance, inventory_reservation, inventory_exception, inventory_operation FROM anon, authenticated;
ALTER TABLE inventory_mapping ADD CONSTRAINT inventory_mapping_balance CHECK ((on_hand IS NULL AND available IS NULL) OR (on_hand >= 0 AND available >= 0 AND available <= on_hand));
ALTER TABLE inventory_balance ADD CONSTRAINT inventory_balance_nonnegative CHECK (on_hand >= 0 AND available >= 0 AND available <= on_hand);
ALTER TABLE inventory_reservation ADD CONSTRAINT inventory_reservation_positive CHECK (qty > 0);
