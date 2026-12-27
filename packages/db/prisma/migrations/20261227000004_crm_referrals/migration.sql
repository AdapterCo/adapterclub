-- Fase 3: CRM, segmentos, indicações, exportações e alertas de revisão.
-- CreateEnum
CREATE TYPE "referral_status" AS ENUM ('captured', 'associated', 'pending', 'qualified', 'rewarded', 'rejected', 'reversed');

-- CreateEnum
CREATE TYPE "referral_reward_status" AS ENUM ('issued', 'skipped', 'reversed', 'kept');

-- CreateEnum
CREATE TYPE "export_status" AS ENUM ('pending', 'running', 'ready', 'failed', 'expired');

-- CreateEnum
CREATE TYPE "alert_status" AS ENUM ('open', 'confirmed', 'dismissed');

-- AlterEnum
ALTER TYPE "ledger_type" ADD VALUE 'bonus';

-- AlterTable
ALTER TABLE "benefit_ledger" ADD COLUMN     "referral_reward_id" UUID;

-- AlterTable
ALTER TABLE "coupons" ADD COLUMN     "referral_reward_id" UUID;

-- AlterTable
ALTER TABLE "privacy_requests" ADD COLUMN     "closed_by" UUID,
ADD COLUMN     "response" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "reward_grants" ADD COLUMN     "referral_reward_id" UUID,
ALTER COLUMN "program_version_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "tenant_customers" ADD COLUMN     "anonymized_at" TIMESTAMPTZ(3),
ADD COLUMN     "phone_guard" TEXT,
ADD COLUMN     "preferences" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "referral_code" TEXT,
ALTER COLUMN "customer_id" DROP NOT NULL,
ALTER COLUMN "phone" DROP NOT NULL;

-- CreateTable
CREATE TABLE "customer_tags" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "rule" JSONB,
    "status" "active_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_tags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tag_assignments" (
    "tenant_id" UUID NOT NULL,
    "tag_id" UUID NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "assigned_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tag_assignments_pkey" PRIMARY KEY ("tag_id","tenant_customer_id")
);

-- CreateTable
CREATE TABLE "customer_notes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "segments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "filter" JSONB NOT NULL,
    "status" "active_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "segments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referral_rules" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "rules" JSONB NOT NULL,
    "labels" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "referral_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referrals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "referrer_id" UUID NOT NULL,
    "referred_id" UUID,
    "capture_session_id" UUID,
    "status" "referral_status" NOT NULL DEFAULT 'captured',
    "reason" TEXT,
    "qualifying_type" TEXT,
    "qualifying_event_id" UUID,
    "unit_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "associated_at" TIMESTAMPTZ(3),
    "pending_until" TIMESTAMPTZ(3),
    "qualified_at" TIMESTAMPTZ(3),
    "rewarded_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referral_rewards" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "referral_id" UUID NOT NULL,
    "beneficiary" TEXT NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" BIGINT,
    "label" TEXT NOT NULL,
    "status" "referral_reward_status" NOT NULL,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "referral_rewards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "export_jobs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "requested_by" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "params" JSONB NOT NULL,
    "status" "export_status" NOT NULL DEFAULT 'pending',
    "rows" INTEGER,
    "content" BYTEA,
    "error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),

    CONSTRAINT "export_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "review_alerts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "tenant_customer_id" UUID,
    "staff_id" UUID,
    "data" JSONB NOT NULL DEFAULT '{}',
    "status" "alert_status" NOT NULL DEFAULT 'open',
    "note" TEXT NOT NULL DEFAULT '',
    "resolved_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(3),

    CONSTRAINT "review_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "customer_tags_tenant_id_id_key" ON "customer_tags"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_tags_tenant_id_name_key" ON "customer_tags"("tenant_id", "name");

-- CreateIndex
CREATE INDEX "tag_assignments_tenant_customer_id_idx" ON "tag_assignments"("tenant_customer_id");

-- CreateIndex
CREATE INDEX "customer_notes_tenant_customer_id_idx" ON "customer_notes"("tenant_customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "segments_tenant_id_id_key" ON "segments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "segments_tenant_id_name_key" ON "segments"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "referral_rules_tenant_id_id_key" ON "referral_rules"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "referral_rules_tenant_id_version_key" ON "referral_rules"("tenant_id", "version");

-- CreateIndex
CREATE INDEX "referrals_referrer_id_status_idx" ON "referrals"("referrer_id", "status");

-- CreateIndex
CREATE INDEX "referrals_qualifying_event_id_idx" ON "referrals"("qualifying_event_id");

-- CreateIndex
CREATE INDEX "referrals_status_pending_until_idx" ON "referrals"("status", "pending_until");

-- CreateIndex
CREATE INDEX "referrals_tenant_id_created_at_idx" ON "referrals"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "referrals_tenant_id_id_key" ON "referrals"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "referrals_tenant_id_referred_id_key" ON "referrals"("tenant_id", "referred_id");

-- CreateIndex
CREATE UNIQUE INDEX "referrals_tenant_id_capture_session_id_key" ON "referrals"("tenant_id", "capture_session_id");

-- CreateIndex
CREATE INDEX "referral_rewards_tenant_customer_id_created_at_idx" ON "referral_rewards"("tenant_customer_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "referral_rewards_tenant_id_id_key" ON "referral_rewards"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "referral_rewards_referral_id_beneficiary_key" ON "referral_rewards"("referral_id", "beneficiary");

-- CreateIndex
CREATE INDEX "export_jobs_status_created_at_idx" ON "export_jobs"("status", "created_at");

-- CreateIndex
CREATE INDEX "export_jobs_tenant_id_created_at_idx" ON "export_jobs"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "review_alerts_tenant_id_status_created_at_idx" ON "review_alerts"("tenant_id", "status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "review_alerts_tenant_id_dedupe_key_key" ON "review_alerts"("tenant_id", "dedupe_key");

-- CreateIndex
CREATE INDEX "benefit_ledger_referral_reward_id_idx" ON "benefit_ledger"("referral_reward_id");

-- CreateIndex
CREATE UNIQUE INDEX "coupons_tenant_id_referral_reward_id_key" ON "coupons"("tenant_id", "referral_reward_id");

-- CreateIndex
CREATE UNIQUE INDEX "reward_grants_tenant_id_referral_reward_id_key" ON "reward_grants"("tenant_id", "referral_reward_id");

-- CreateIndex
CREATE INDEX "tenant_customers_tenant_id_phone_guard_idx" ON "tenant_customers"("tenant_id", "phone_guard");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_customers_tenant_id_referral_code_key" ON "tenant_customers"("tenant_id", "referral_code");

-- AddForeignKey
ALTER TABLE "benefit_ledger" ADD CONSTRAINT "benefit_ledger_tenant_id_referral_reward_id_fkey" FOREIGN KEY ("tenant_id", "referral_reward_id") REFERENCES "referral_rewards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reward_grants" ADD CONSTRAINT "reward_grants_tenant_id_referral_reward_id_fkey" FOREIGN KEY ("tenant_id", "referral_reward_id") REFERENCES "referral_rewards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_tenant_id_referral_reward_id_fkey" FOREIGN KEY ("tenant_id", "referral_reward_id") REFERENCES "referral_rewards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tag_assignments" ADD CONSTRAINT "tag_assignments_tenant_id_tag_id_fkey" FOREIGN KEY ("tenant_id", "tag_id") REFERENCES "customer_tags"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tag_assignments" ADD CONSTRAINT "tag_assignments_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_notes" ADD CONSTRAINT "customer_notes_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_tenant_id_rule_id_fkey" FOREIGN KEY ("tenant_id", "rule_id") REFERENCES "referral_rules"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_tenant_id_referrer_id_fkey" FOREIGN KEY ("tenant_id", "referrer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_tenant_id_referred_id_fkey" FOREIGN KEY ("tenant_id", "referred_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_rewards" ADD CONSTRAINT "referral_rewards_tenant_id_referral_id_fkey" FOREIGN KEY ("tenant_id", "referral_id") REFERENCES "referrals"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral_rewards" ADD CONSTRAINT "referral_rewards_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "review_alerts" ADD CONSTRAINT "review_alerts_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------- Integridade e isolamento que o Prisma não representa ----------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['customer_tags', 'tag_assignments', 'customer_notes', 'segments', 'referral_rules', 'referrals', 'referral_rewards', 'export_jobs', 'review_alerts'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_scope ON %I USING (tenant_id = app_tenant() OR app_system()) WITH CHECK (tenant_id = app_tenant() OR app_system())', t);
  END LOOP;
END $$;

-- Só um cadastro anonimizado fica sem titular e sem telefone.
ALTER TABLE tenant_customers
  ADD CONSTRAINT anonymized_or_identified CHECK (
    CASE WHEN anonymized_at IS NULL THEN customer_id IS NOT NULL AND phone IS NOT NULL AND phone_guard IS NULL
    ELSE customer_id IS NULL AND phone IS NULL AND email IS NULL AND birth_date IS NULL AND status = 'inactive' END),
  ADD CONSTRAINT referral_code_format CHECK (referral_code ~ '^[A-Z0-9]{8}$');

-- O direito vem de um cartão completo, de uma troca de pontos ou de uma indicação: exatamente um deles.
ALTER TABLE reward_grants DROP CONSTRAINT one_origin;
ALTER TABLE reward_grants ADD CONSTRAINT one_origin CHECK (
  num_nonnulls(cycle_id, points_cost, referral_reward_id) = 1 AND (referral_reward_id IS NULL) = (program_version_id IS NOT NULL));

ALTER TABLE referrals
  ADD CONSTRAINT not_self CHECK (referred_id IS DISTINCT FROM referrer_id),
  ADD CONSTRAINT referred_after_capture CHECK (status IN ('captured', 'rejected') OR (referred_id IS NOT NULL AND associated_at IS NOT NULL)),
  ADD CONSTRAINT qualified_has_event CHECK (status NOT IN ('pending', 'qualified', 'rewarded', 'reversed') OR (qualifying_event_id IS NOT NULL AND unit_id IS NOT NULL)),
  ADD CONSTRAINT qualifying_type_known CHECK (qualifying_type IN ('visit', 'purchase')),
  ADD CONSTRAINT closed_has_reason CHECK (status NOT IN ('rejected', 'reversed') OR reason IS NOT NULL);
ALTER TABLE referral_rewards
  ADD CONSTRAINT beneficiary_known CHECK (beneficiary IN ('referrer', 'referred')),
  ADD CONSTRAINT kind_known CHECK (kind IN ('stamps', 'points', 'cashback', 'coupon', 'reward')),
  ADD CONSTRAINT amount_matches_kind CHECK ((kind IN ('coupon', 'reward')) = (amount IS NULL) AND amount > 0);
ALTER TABLE export_jobs
  ADD CONSTRAINT export_kind_known CHECK (kind IN ('customers', 'purchases', 'referrals')),
  ADD CONSTRAINT content_only_when_ready CHECK ((status = 'ready') = (content IS NOT NULL));
ALTER TABLE customer_notes ADD CONSTRAINT note_not_empty CHECK (length(trim(body)) > 0);

-- A regra publicada não muda; editar cria outra versão. Só a situação muda.
CREATE FUNCTION reject_referral_rule_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'referral rule version is immutable' USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER referral_rule_immutable BEFORE UPDATE ON referral_rules
  FOR EACH ROW WHEN ((OLD.rules, OLD.labels, OLD.version) IS DISTINCT FROM (NEW.rules, NEW.labels, NEW.version))
  EXECUTE FUNCTION reject_referral_rule_change();

-- Depois de qualificada, quem indicou, quem foi indicado e o que qualificou não mudam. Correção é reversão.
CREATE FUNCTION reject_referral_relink() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'qualified referral is immutable' USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER referral_link_immutable BEFORE UPDATE ON referrals
  FOR EACH ROW WHEN (OLD.qualified_at IS NOT NULL AND
    (OLD.referrer_id, OLD.referred_id, OLD.rule_id, OLD.qualifying_event_id, OLD.qualified_at)
    IS DISTINCT FROM (NEW.referrer_id, NEW.referred_id, NEW.rule_id, NEW.qualifying_event_id, NEW.qualified_at))
  EXECUTE FUNCTION reject_referral_relink();
