-- AlterTable
ALTER TABLE "coa_revision" ADD COLUMN     "title" TEXT,
ALTER COLUMN "lab" DROP NOT NULL,
ALTER COLUMN "report_number" DROP NOT NULL,
ALTER COLUMN "test_date" DROP NOT NULL;

-- CreateTable
CREATE TABLE "coa_coverage_batch" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "revision_id" UUID NOT NULL,
    "physical_lot_id" UUID,
    "internal_reference" UUID NOT NULL,
    "covered" INTEGER NOT NULL,
    "remaining" INTEGER NOT NULL,
    "lot_code" TEXT,
    "expires_at" TIMESTAMP(3),
    "state" TEXT NOT NULL DEFAULT 'active',
    "snapshot_id" UUID,
    "baseline" INTEGER,
    "mapping_version" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "coa_coverage_batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coa_coverage_movement" (
    "id" UUID NOT NULL,
    "batch_id" UUID NOT NULL,
    "operation_key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "before" INTEGER,
    "after" INTEGER,
    "reason" TEXT NOT NULL,
    "actor_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coa_coverage_movement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coa_save_intent" (
    "id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "product_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'open',
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coa_save_intent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coa_save_upload" (
    "id" UUID NOT NULL,
    "intent_id" UUID NOT NULL,
    "upload_key" TEXT NOT NULL,
    "final_key" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "sha256" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "cleaned_at" TIMESTAMP(3),

    CONSTRAINT "coa_save_upload_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coa_save_operation" (
    "key" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "result" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coa_save_operation_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "coa_coverage_batch_physical_lot_id_key" ON "coa_coverage_batch"("physical_lot_id");

-- CreateIndex
CREATE UNIQUE INDEX "coa_coverage_batch_internal_reference_key" ON "coa_coverage_batch"("internal_reference");

-- CreateIndex
CREATE INDEX "coa_coverage_batch_product_id_state_idx" ON "coa_coverage_batch"("product_id", "state");

-- CreateIndex
CREATE UNIQUE INDEX "coa_coverage_movement_batch_id_operation_key_key" ON "coa_coverage_movement"("batch_id", "operation_key");

-- CreateIndex
CREATE UNIQUE INDEX "coa_save_upload_upload_key_key" ON "coa_save_upload"("upload_key");

-- CreateIndex
CREATE UNIQUE INDEX "coa_save_upload_final_key_key" ON "coa_save_upload"("final_key");

-- AddForeignKey
ALTER TABLE "coa_coverage_batch" ADD CONSTRAINT "coa_coverage_batch_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "catalog_product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coa_coverage_batch" ADD CONSTRAINT "coa_coverage_batch_revision_id_fkey" FOREIGN KEY ("revision_id") REFERENCES "coa_revision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coa_coverage_batch" ADD CONSTRAINT "coa_coverage_batch_physical_lot_id_fkey" FOREIGN KEY ("physical_lot_id") REFERENCES "product_lot"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coa_coverage_movement" ADD CONSTRAINT "coa_coverage_movement_batch_id_fkey" FOREIGN KEY ("batch_id") REFERENCES "coa_coverage_batch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coa_save_upload" ADD CONSTRAINT "coa_save_upload_intent_id_fkey" FOREIGN KEY ("intent_id") REFERENCES "coa_save_intent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE coa_coverage_batch ADD CONSTRAINT coa_coverage_quantities CHECK (covered >= 0 AND remaining >= 0), ADD CONSTRAINT coa_coverage_state CHECK (state IN ('active','exhausted','withdrawn','needs_reconciliation'));
ALTER TABLE coa_coverage_batch ENABLE ROW LEVEL SECURITY;
ALTER TABLE coa_coverage_movement ENABLE ROW LEVEL SECURITY;
ALTER TABLE coa_save_intent ENABLE ROW LEVEL SECURITY;
ALTER TABLE coa_save_upload ENABLE ROW LEVEL SECURITY;
ALTER TABLE coa_save_operation ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON coa_coverage_batch,coa_coverage_movement,coa_save_intent,coa_save_upload,coa_save_operation FROM anon,authenticated;
-- Physical lots remain the sole authority for their balances. Zero placeholders
-- deliberately avoid duplicating a physical quantity into an editable balance.
INSERT INTO coa_coverage_batch (id,product_id,revision_id,physical_lot_id,internal_reference,covered,remaining,state,updated_at)
SELECT gen_random_uuid(),product_id,coa_revision_id,id,gen_random_uuid(),0,0,'active',now() FROM product_lot;
