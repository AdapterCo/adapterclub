-- Fase 4: mensagens, campanhas e automações. Só acrescenta: nenhuma tabela ou coluna existente é removida.
-- CreateEnum
CREATE TYPE "template_category" AS ENUM ('marketing', 'utility');

-- CreateEnum
CREATE TYPE "template_status" AS ENUM ('draft', 'pending', 'approved', 'rejected', 'paused', 'disabled', 'archived');

-- CreateEnum
CREATE TYPE "campaign_status" AS ENUM ('draft', 'scheduled', 'running', 'paused', 'completed', 'cancelled', 'failed');

-- CreateEnum
CREATE TYPE "message_status" AS ENUM ('pending', 'sending', 'sent', 'delivered', 'read', 'failed', 'suppressed');

-- CreateEnum
CREATE TYPE "automation_status" AS ENUM ('draft', 'active', 'paused', 'archived');

-- CreateEnum
CREATE TYPE "run_status" AS ENUM ('done', 'skipped', 'failed');

-- AlterTable
ALTER TABLE "benefit_ledger" ADD COLUMN     "automation_run_id" UUID;

-- AlterTable
ALTER TABLE "coupons" ADD COLUMN     "automation_run_id" UUID,
ADD COLUMN     "recipient_id" UUID;

-- AlterTable
ALTER TABLE "reward_grants" ADD COLUMN     "automation_run_id" UUID;

-- AlterTable
ALTER TABLE "tenant_customers" ADD COLUMN     "notifications_off_at" TIMESTAMPTZ(3),
ADD COLUMN     "whatsapp_user_id" TEXT;

-- CreateTable
CREATE TABLE "messaging_settings" (
    "tenant_id" UUID NOT NULL,
    "quiet_start" INTEGER NOT NULL DEFAULT 1200,
    "quiet_end" INTEGER NOT NULL DEFAULT 540,
    "weekly_cap" INTEGER NOT NULL DEFAULT 2,
    "per_minute" INTEGER NOT NULL DEFAULT 60,
    "attribution_days" INTEGER NOT NULL DEFAULT 7,
    "notifications" JSONB NOT NULL DEFAULT '{}',
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "messaging_settings_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateTable
CREATE TABLE "messaging_connections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "phone_number_id" TEXT NOT NULL,
    "waba_id" TEXT,
    "display_phone" TEXT NOT NULL,
    "secret" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "messaging_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message_templates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "category" "template_category" NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'pt_BR',
    "body" TEXT NOT NULL,
    "provider_name" TEXT,
    "provider_ref" TEXT,
    "status" "template_status" NOT NULL DEFAULT 'draft',
    "status_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaigns" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "objective" TEXT NOT NULL DEFAULT '',
    "template_id" UUID NOT NULL,
    "segment_id" UUID,
    "unit_id" UUID,
    "coupon_campaign_id" UUID,
    "max_recipients" INTEGER,
    "attribution_days" INTEGER NOT NULL DEFAULT 7,
    "status" "campaign_status" NOT NULL DEFAULT 'draft',
    "status_reason" TEXT,
    "schedule_at" TIMESTAMPTZ(3),
    "approved_by" UUID,
    "approved_at" TIMESTAMPTZ(3),
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "audience" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_recipients" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "status" "message_status" NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_recipients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_rules" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "definition" JSONB NOT NULL,
    "status" "automation_status" NOT NULL DEFAULT 'draft',
    "activated_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "automation_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_runs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "rule_version" INTEGER NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "trigger_event" TEXT NOT NULL,
    "execution_key" TEXT NOT NULL,
    "context" JSONB NOT NULL DEFAULT '{}',
    "status" "run_status" NOT NULL,
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "next_attempt_at" TIMESTAMPTZ(3),
    "result" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),

    CONSTRAINT "automation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "messages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'whatsapp',
    "purpose" "template_category" NOT NULL,
    "template_id" UUID NOT NULL,
    "recipient_id" UUID,
    "run_id" UUID,
    "idempotency_key" TEXT NOT NULL,
    "variables" JSONB NOT NULL DEFAULT '{}',
    "status" "message_status" NOT NULL DEFAULT 'pending',
    "reason" TEXT,
    "provider_code" INTEGER,
    "provider_id" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempted_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMPTZ(3),
    "delivered_at" TIMESTAMPTZ(3),
    "read_at" TIMESTAMPTZ(3),
    "failed_at" TIMESTAMPTZ(3),

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_events" (
    "tenant_id" UUID NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("tenant_id","dedupe_key")
);

-- CreateIndex
CREATE UNIQUE INDEX "messaging_connections_tenant_id_key" ON "messaging_connections"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "messaging_connections_phone_number_id_key" ON "messaging_connections"("phone_number_id");

-- CreateIndex
CREATE UNIQUE INDEX "message_templates_tenant_id_id_key" ON "message_templates"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "message_templates_tenant_id_name_version_key" ON "message_templates"("tenant_id", "name", "version");

-- CreateIndex
CREATE UNIQUE INDEX "message_templates_tenant_id_provider_name_key" ON "message_templates"("tenant_id", "provider_name");

-- CreateIndex
CREATE INDEX "campaigns_status_schedule_at_idx" ON "campaigns"("status", "schedule_at");

-- CreateIndex
CREATE INDEX "campaigns_tenant_id_created_at_idx" ON "campaigns"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "campaigns_tenant_id_id_key" ON "campaigns"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "campaign_recipients_campaign_id_status_idx" ON "campaign_recipients"("campaign_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_recipients_tenant_id_id_key" ON "campaign_recipients"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_recipients_campaign_id_tenant_customer_id_key" ON "campaign_recipients"("campaign_id", "tenant_customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_rules_tenant_id_id_key" ON "automation_rules"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_rules_tenant_id_name_key" ON "automation_rules"("tenant_id", "name");

-- CreateIndex
CREATE INDEX "automation_runs_rule_id_created_at_idx" ON "automation_runs"("rule_id", "created_at");

-- CreateIndex
CREATE INDEX "automation_runs_rule_id_tenant_customer_id_idx" ON "automation_runs"("rule_id", "tenant_customer_id");

-- CreateIndex
CREATE INDEX "automation_runs_status_next_attempt_at_idx" ON "automation_runs"("status", "next_attempt_at");

-- CreateIndex
CREATE UNIQUE INDEX "automation_runs_tenant_id_id_key" ON "automation_runs"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "automation_runs_tenant_id_execution_key_key" ON "automation_runs"("tenant_id", "execution_key");

-- CreateIndex
CREATE INDEX "messages_status_next_attempt_at_idx" ON "messages"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "messages_tenant_id_attempted_at_idx" ON "messages"("tenant_id", "attempted_at");

-- CreateIndex
CREATE INDEX "messages_tenant_customer_id_sent_at_idx" ON "messages"("tenant_customer_id", "sent_at");

-- CreateIndex
CREATE UNIQUE INDEX "messages_tenant_id_id_key" ON "messages"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "messages_tenant_id_idempotency_key_key" ON "messages"("tenant_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "messages_tenant_id_recipient_id_key" ON "messages"("tenant_id", "recipient_id");

-- CreateIndex
CREATE UNIQUE INDEX "messages_tenant_id_run_id_key" ON "messages"("tenant_id", "run_id");

-- CreateIndex
CREATE UNIQUE INDEX "messages_tenant_id_provider_id_key" ON "messages"("tenant_id", "provider_id");

-- CreateIndex
CREATE INDEX "webhook_events_received_at_idx" ON "webhook_events"("received_at");

-- CreateIndex
CREATE INDEX "benefit_ledger_automation_run_id_idx" ON "benefit_ledger"("automation_run_id");

-- CreateIndex
CREATE UNIQUE INDEX "coupons_tenant_id_automation_run_id_key" ON "coupons"("tenant_id", "automation_run_id");

-- CreateIndex
CREATE UNIQUE INDEX "coupons_tenant_id_recipient_id_key" ON "coupons"("tenant_id", "recipient_id");

-- CreateIndex
CREATE UNIQUE INDEX "reward_grants_tenant_id_automation_run_id_key" ON "reward_grants"("tenant_id", "automation_run_id");

-- CreateIndex
CREATE INDEX "tenant_customers_tenant_id_whatsapp_user_id_idx" ON "tenant_customers"("tenant_id", "whatsapp_user_id");

-- AddForeignKey
ALTER TABLE "benefit_ledger" ADD CONSTRAINT "benefit_ledger_tenant_id_automation_run_id_fkey" FOREIGN KEY ("tenant_id", "automation_run_id") REFERENCES "automation_runs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reward_grants" ADD CONSTRAINT "reward_grants_tenant_id_automation_run_id_fkey" FOREIGN KEY ("tenant_id", "automation_run_id") REFERENCES "automation_runs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_tenant_id_automation_run_id_fkey" FOREIGN KEY ("tenant_id", "automation_run_id") REFERENCES "automation_runs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_tenant_id_recipient_id_fkey" FOREIGN KEY ("tenant_id", "recipient_id") REFERENCES "campaign_recipients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_tenant_id_template_id_fkey" FOREIGN KEY ("tenant_id", "template_id") REFERENCES "message_templates"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_tenant_id_segment_id_fkey" FOREIGN KEY ("tenant_id", "segment_id") REFERENCES "segments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_tenant_id_coupon_campaign_id_fkey" FOREIGN KEY ("tenant_id", "coupon_campaign_id") REFERENCES "coupon_campaigns"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_tenant_id_campaign_id_fkey" FOREIGN KEY ("tenant_id", "campaign_id") REFERENCES "campaigns"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_recipients" ADD CONSTRAINT "campaign_recipients_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_tenant_id_rule_id_fkey" FOREIGN KEY ("tenant_id", "rule_id") REFERENCES "automation_rules"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_tenant_id_template_id_fkey" FOREIGN KEY ("tenant_id", "template_id") REFERENCES "message_templates"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_tenant_id_recipient_id_fkey" FOREIGN KEY ("tenant_id", "recipient_id") REFERENCES "campaign_recipients"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_tenant_id_run_id_fkey" FOREIGN KEY ("tenant_id", "run_id") REFERENCES "automation_runs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['messaging_settings', 'messaging_connections', 'message_templates', 'campaigns', 'campaign_recipients', 'automation_rules', 'automation_runs', 'messages', 'webhook_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_scope ON %I USING (tenant_id = app_tenant() OR app_system()) WITH CHECK (tenant_id = app_tenant() OR app_system())', t);
  END LOOP;
END $$;


ALTER TABLE messaging_settings
  ADD CONSTRAINT quiet_in_day CHECK (quiet_start BETWEEN 0 AND 1439 AND quiet_end BETWEEN 0 AND 1439),
  ADD CONSTRAINT limits_positive CHECK (weekly_cap BETWEEN 1 AND 7 AND per_minute BETWEEN 1 AND 1000 AND attribution_days BETWEEN 1 AND 30);
ALTER TABLE messaging_connections
  ADD CONSTRAINT provider_known CHECK (provider IN ('dev', 'cloud')),
  ADD CONSTRAINT connection_status_known CHECK (status IN ('active', 'error', 'disabled')),
  -- O número real nunca funciona sem credencial; o simulador nunca guarda uma.
  ADD CONSTRAINT cloud_has_secret CHECK ((provider = 'cloud') = (secret IS NOT NULL));
ALTER TABLE message_templates ADD CONSTRAINT submitted_has_name CHECK (status IN ('draft', 'archived') OR provider_name IS NOT NULL);
ALTER TABLE campaigns
  ADD CONSTRAINT approved_before_sending CHECK (status IN ('draft', 'cancelled') OR (approved_by IS NOT NULL AND schedule_at IS NOT NULL)),
  ADD CONSTRAINT campaign_limits CHECK (max_recipients > 0 AND attribution_days BETWEEN 1 AND 30);
ALTER TABLE automation_rules ADD CONSTRAINT active_since CHECK (status <> 'active' OR activated_at IS NOT NULL);
ALTER TABLE automation_runs ADD CONSTRAINT unfinished_has_reason CHECK (status = 'done' OR reason IS NOT NULL);
ALTER TABLE messages
  ADD CONSTRAINT one_source CHECK (num_nonnulls(recipient_id, run_id) <= 1),
  ADD CONSTRAINT stopped_has_reason CHECK (status NOT IN ('failed', 'suppressed') OR reason IS NOT NULL),
  ADD CONSTRAINT delivered_was_sent CHECK (status NOT IN ('sent', 'delivered', 'read') OR sent_at IS NOT NULL);

-- Um direito vem de exatamente uma origem; indicação e automação não dependem de versão de programa.
ALTER TABLE reward_grants DROP CONSTRAINT one_origin;
ALTER TABLE reward_grants ADD CONSTRAINT one_origin CHECK (
  num_nonnulls(cycle_id, points_cost, referral_reward_id, automation_run_id) = 1
  AND (num_nonnulls(referral_reward_id, automation_run_id) = 0) = (program_version_id IS NOT NULL));
ALTER TABLE coupons ADD CONSTRAINT coupon_one_origin CHECK (num_nonnulls(referral_reward_id, automation_run_id, recipient_id) <= 1);

-- Texto enviado ao provedor não muda: nova redação é nova versão. A categoria pode mudar, porque a Meta reclassifica modelos.
CREATE FUNCTION reject_template_text_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'submitted template is immutable' USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER template_text_immutable BEFORE UPDATE ON message_templates
  FOR EACH ROW WHEN (OLD.status NOT IN ('draft', 'rejected') AND (OLD.name, OLD.version, OLD.language, OLD.body) IS DISTINCT FROM (NEW.name, NEW.version, NEW.language, NEW.body))
  EXECUTE FUNCTION reject_template_text_change();
