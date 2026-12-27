-- CreateEnum
CREATE TYPE "purchase_status" AS ENUM ('open', 'confirmed', 'partially_refunded', 'refunded', 'cancelled', 'expired');

-- CreateEnum
CREATE TYPE "allocation_type" AS ENUM ('reserve', 'release', 'consume', 'reverse', 'expire', 'adjust', 'debt');

-- CreateEnum
CREATE TYPE "coupon_campaign_status" AS ENUM ('draft', 'active', 'paused', 'ended');

-- CreateEnum
CREATE TYPE "coupon_mode" AS ENUM ('public', 'individual');

-- CreateEnum
CREATE TYPE "coupon_usage_status" AS ENUM ('reserved', 'confirmed', 'cancelled', 'expired', 'reverted');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ledger_type" ADD VALUE 'redeem';
ALTER TYPE "ledger_type" ADD VALUE 'reverse';
ALTER TYPE "ledger_type" ADD VALUE 'restore';

-- AlterTable
ALTER TABLE "benefit_ledger" ADD COLUMN     "purchase_id" UUID,
ADD COLUMN     "redemption_id" UUID;

-- AlterTable
ALTER TABLE "loyalty_accounts" ADD COLUMN     "debt" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "program_versions" ALTER COLUMN "reward_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "reward_grants" ADD COLUMN     "points_cost" BIGINT,
ALTER COLUMN "cycle_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "rewards" ADD COLUMN     "available_until" TIMESTAMPTZ(3),
ADD COLUMN     "image_key" TEXT,
ADD COLUMN     "per_customer_limit" INTEGER,
ADD COLUMN     "points_cost" BIGINT,
ADD COLUMN     "points_program_id" UUID,
ADD COLUMN     "stock" INTEGER,
ADD COLUMN     "units" JSONB NOT NULL DEFAULT '"all"';

-- AlterTable
ALTER TABLE "visits" ADD COLUMN     "purchase_id" UUID;

-- CreateTable
CREATE TABLE "benefit_lots" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "ledger_entry_id" UUID NOT NULL,
    "purchase_id" UUID,
    "granted" BIGINT NOT NULL,
    "remaining" BIGINT NOT NULL,
    "reserved" BIGINT NOT NULL DEFAULT 0,
    "expired" BIGINT NOT NULL DEFAULT 0,
    "reversed" BIGINT NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "benefit_lots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "benefit_allocations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "lot_id" UUID NOT NULL,
    "type" "allocation_type" NOT NULL,
    "amount" BIGINT NOT NULL,
    "ledger_entry_id" UUID,
    "purchase_id" UUID,
    "redemption_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "benefit_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchases" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'staff',
    "external_id" TEXT,
    "gross_cents" BIGINT NOT NULL,
    "eligible_cents" BIGINT NOT NULL,
    "discount_cents" BIGINT NOT NULL DEFAULT 0,
    "credit_cents" BIGINT NOT NULL DEFAULT 0,
    "net_cents" BIGINT NOT NULL,
    "refunded_cents" BIGINT NOT NULL DEFAULT 0,
    "cashback_program_id" UUID,
    "register_visit" BOOLEAN NOT NULL DEFAULT false,
    "status" "purchase_status" NOT NULL DEFAULT 'open',
    "created_by" UUID,
    "confirmed_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "confirmed_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "purchases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "purchase_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "purchase_id" UUID NOT NULL,
    "reference" TEXT,
    "name" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_cents" BIGINT NOT NULL,
    "eligible" BOOLEAN NOT NULL,

    CONSTRAINT "purchase_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refunds" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "purchase_id" UUID NOT NULL,
    "external_id" TEXT,
    "amount_cents" BIGINT NOT NULL,
    "credit_cents" BIGINT NOT NULL,
    "cash_cents" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "actor_type" "actor_type" NOT NULL,
    "actor_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupon_campaigns" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "mode" "coupon_mode" NOT NULL,
    "status" "coupon_campaign_status" NOT NULL DEFAULT 'draft',
    "version" INTEGER NOT NULL DEFAULT 1,
    "rules" JSONB NOT NULL,
    "starts_at" TIMESTAMPTZ(3),
    "ends_at" TIMESTAMPTZ(3),
    "max_uses" INTEGER,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coupon_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupons" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "tenant_customer_id" UUID,
    "max_uses" INTEGER,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "status" "active_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coupons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupon_usages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "coupon_id" UUID NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "purchase_id" UUID NOT NULL,
    "status" "coupon_usage_status" NOT NULL DEFAULT 'reserved',
    "discount_cents" BIGINT NOT NULL,
    "campaign_version" INTEGER NOT NULL,
    "rules_snapshot" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "coupon_usages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "benefit_lots_account_id_expires_at_idx" ON "benefit_lots"("account_id", "expires_at");

-- CreateIndex
CREATE INDEX "benefit_lots_purchase_id_idx" ON "benefit_lots"("purchase_id");

-- CreateIndex
CREATE UNIQUE INDEX "benefit_lots_tenant_id_id_key" ON "benefit_lots"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "benefit_lots_tenant_id_ledger_entry_id_key" ON "benefit_lots"("tenant_id", "ledger_entry_id");

-- CreateIndex
CREATE INDEX "benefit_allocations_lot_id_idx" ON "benefit_allocations"("lot_id");

-- CreateIndex
CREATE INDEX "benefit_allocations_purchase_id_idx" ON "benefit_allocations"("purchase_id");

-- CreateIndex
CREATE INDEX "benefit_allocations_redemption_id_idx" ON "benefit_allocations"("redemption_id");

-- CreateIndex
CREATE INDEX "purchases_tenant_id_tenant_customer_id_created_at_idx" ON "purchases"("tenant_id", "tenant_customer_id", "created_at");

-- CreateIndex
CREATE INDEX "purchases_tenant_id_confirmed_at_idx" ON "purchases"("tenant_id", "confirmed_at");

-- CreateIndex
CREATE INDEX "purchases_status_expires_at_idx" ON "purchases"("status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "purchases_tenant_id_id_key" ON "purchases"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "purchases_tenant_id_source_external_id_key" ON "purchases"("tenant_id", "source", "external_id");

-- CreateIndex
CREATE INDEX "purchase_items_purchase_id_idx" ON "purchase_items"("purchase_id");

-- CreateIndex
CREATE INDEX "refunds_tenant_id_created_at_idx" ON "refunds"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "refunds_tenant_id_purchase_id_external_id_key" ON "refunds"("tenant_id", "purchase_id", "external_id");

-- CreateIndex
CREATE INDEX "coupon_campaigns_tenant_id_status_idx" ON "coupon_campaigns"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "coupon_campaigns_tenant_id_id_key" ON "coupon_campaigns"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "coupons_campaign_id_idx" ON "coupons"("campaign_id");

-- CreateIndex
CREATE INDEX "coupons_tenant_customer_id_idx" ON "coupons"("tenant_customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "coupons_tenant_id_id_key" ON "coupons"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "coupons_tenant_id_code_key" ON "coupons"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "coupon_usages_tenant_customer_id_campaign_id_idx" ON "coupon_usages"("tenant_customer_id", "campaign_id");

-- CreateIndex
CREATE UNIQUE INDEX "coupon_usages_tenant_id_id_key" ON "coupon_usages"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "coupon_usages_tenant_id_purchase_id_key" ON "coupon_usages"("tenant_id", "purchase_id");

-- CreateIndex
CREATE INDEX "benefit_ledger_purchase_id_idx" ON "benefit_ledger"("purchase_id");

-- CreateIndex
CREATE UNIQUE INDEX "benefit_ledger_tenant_id_id_key" ON "benefit_ledger"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "redemptions_tenant_id_id_key" ON "redemptions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "visits_tenant_id_purchase_id_key" ON "visits"("tenant_id", "purchase_id");

-- AddForeignKey
ALTER TABLE "rewards" ADD CONSTRAINT "rewards_tenant_id_points_program_id_fkey" FOREIGN KEY ("tenant_id", "points_program_id") REFERENCES "programs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_tenant_id_purchase_id_fkey" FOREIGN KEY ("tenant_id", "purchase_id") REFERENCES "purchases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benefit_ledger" ADD CONSTRAINT "benefit_ledger_tenant_id_purchase_id_fkey" FOREIGN KEY ("tenant_id", "purchase_id") REFERENCES "purchases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benefit_ledger" ADD CONSTRAINT "benefit_ledger_tenant_id_redemption_id_fkey" FOREIGN KEY ("tenant_id", "redemption_id") REFERENCES "redemptions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benefit_lots" ADD CONSTRAINT "benefit_lots_tenant_id_account_id_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "loyalty_accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benefit_lots" ADD CONSTRAINT "benefit_lots_tenant_id_ledger_entry_id_fkey" FOREIGN KEY ("tenant_id", "ledger_entry_id") REFERENCES "benefit_ledger"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benefit_lots" ADD CONSTRAINT "benefit_lots_tenant_id_purchase_id_fkey" FOREIGN KEY ("tenant_id", "purchase_id") REFERENCES "purchases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benefit_allocations" ADD CONSTRAINT "benefit_allocations_tenant_id_lot_id_fkey" FOREIGN KEY ("tenant_id", "lot_id") REFERENCES "benefit_lots"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benefit_allocations" ADD CONSTRAINT "benefit_allocations_tenant_id_ledger_entry_id_fkey" FOREIGN KEY ("tenant_id", "ledger_entry_id") REFERENCES "benefit_ledger"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benefit_allocations" ADD CONSTRAINT "benefit_allocations_tenant_id_purchase_id_fkey" FOREIGN KEY ("tenant_id", "purchase_id") REFERENCES "purchases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benefit_allocations" ADD CONSTRAINT "benefit_allocations_tenant_id_redemption_id_fkey" FOREIGN KEY ("tenant_id", "redemption_id") REFERENCES "redemptions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchases" ADD CONSTRAINT "purchases_tenant_id_cashback_program_id_fkey" FOREIGN KEY ("tenant_id", "cashback_program_id") REFERENCES "programs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "purchase_items" ADD CONSTRAINT "purchase_items_tenant_id_purchase_id_fkey" FOREIGN KEY ("tenant_id", "purchase_id") REFERENCES "purchases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_tenant_id_purchase_id_fkey" FOREIGN KEY ("tenant_id", "purchase_id") REFERENCES "purchases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_tenant_id_campaign_id_fkey" FOREIGN KEY ("tenant_id", "campaign_id") REFERENCES "coupon_campaigns"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_usages" ADD CONSTRAINT "coupon_usages_tenant_id_campaign_id_fkey" FOREIGN KEY ("tenant_id", "campaign_id") REFERENCES "coupon_campaigns"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_usages" ADD CONSTRAINT "coupon_usages_tenant_id_coupon_id_fkey" FOREIGN KEY ("tenant_id", "coupon_id") REFERENCES "coupons"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_usages" ADD CONSTRAINT "coupon_usages_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_usages" ADD CONSTRAINT "coupon_usages_tenant_id_purchase_id_fkey" FOREIGN KEY ("tenant_id", "purchase_id") REFERENCES "purchases"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------- Integridade e isolamento que o Prisma não representa ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['benefit_lots', 'benefit_allocations', 'purchases', 'purchase_items', 'refunds', 'coupon_campaigns', 'coupons', 'coupon_usages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_scope ON %I USING (tenant_id = app_tenant() OR app_system()) WITH CHECK (tenant_id = app_tenant() OR app_system())', t);
  END LOOP;
END $$;

CREATE TRIGGER allocations_append_only BEFORE UPDATE OR DELETE ON benefit_allocations
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER refunds_append_only BEFORE UPDATE OR DELETE ON refunds
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- Só programas de carimbos têm recompensa na versão.
ALTER TABLE program_versions DROP CONSTRAINT published_has_reward;
ALTER TABLE program_versions ADD CONSTRAINT published_has_reward
  CHECK (published_at IS NULL OR (reward_id IS NULL) = (reward_snapshot IS NULL));
-- O direito vem de um cartão completo ou de uma troca de pontos, nunca dos dois.
ALTER TABLE reward_grants ADD CONSTRAINT one_origin CHECK ((cycle_id IS NULL) <> (points_cost IS NULL));

ALTER TABLE loyalty_accounts ADD CONSTRAINT debt_not_negative CHECK (debt >= 0);
ALTER TABLE benefit_lots
  ADD CONSTRAINT lot_amounts CHECK (granted > 0 AND reserved >= 0 AND reserved <= remaining AND remaining <= granted AND expired >= 0 AND reversed >= 0),
  ADD CONSTRAINT lot_window CHECK (expires_at IS NULL OR expires_at > available_at);
ALTER TABLE benefit_allocations ADD CONSTRAINT amount_positive CHECK (amount > 0);
ALTER TABLE rewards
  ADD CONSTRAINT points_pair CHECK ((points_program_id IS NULL) = (points_cost IS NULL)),
  ADD CONSTRAINT points_cost_positive CHECK (points_cost > 0),
  ADD CONSTRAINT stock_not_negative CHECK (stock >= 0),
  ADD CONSTRAINT customer_limit_positive CHECK (per_customer_limit > 0);
ALTER TABLE purchases
  ADD CONSTRAINT purchase_amounts CHECK (
    gross_cents >= 0 AND eligible_cents BETWEEN 0 AND gross_cents AND discount_cents >= 0 AND credit_cents >= 0
    AND discount_cents + credit_cents <= eligible_cents AND net_cents = gross_cents - discount_cents - credit_cents
    AND refunded_cents BETWEEN 0 AND gross_cents - discount_cents),
  ADD CONSTRAINT credit_has_program CHECK (credit_cents = 0 OR cashback_program_id IS NOT NULL);
ALTER TABLE purchase_items ADD CONSTRAINT item_amounts CHECK (quantity > 0 AND unit_cents >= 0);
ALTER TABLE refunds ADD CONSTRAINT refund_amounts CHECK (
  amount_cents >= 0 AND credit_cents >= 0 AND cash_cents >= 0 AND amount_cents = credit_cents + cash_cents AND length(trim(reason)) >= 3);
ALTER TABLE coupon_campaigns
  ADD CONSTRAINT campaign_uses CHECK (uses >= 0 AND (max_uses IS NULL OR (max_uses > 0 AND uses <= max_uses))),
  ADD CONSTRAINT campaign_window CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at);
ALTER TABLE coupons
  ADD CONSTRAINT coupon_uses CHECK (uses >= 0 AND (max_uses IS NULL OR (max_uses > 0 AND uses <= max_uses))),
  ADD CONSTRAINT code_normalized CHECK (code ~ '^[A-Z0-9]{4,20}$');
ALTER TABLE coupon_usages ADD CONSTRAINT discount_not_negative CHECK (discount_cents >= 0);
