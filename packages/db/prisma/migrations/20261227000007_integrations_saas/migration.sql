-- AlterEnum
ALTER TYPE "actor_type" ADD VALUE 'integration';

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "suspended_by" TEXT;

-- CreateTable
CREATE TABLE "integrations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "all_units" BOOLEAN NOT NULL DEFAULT true,
    "last_event_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_units" (
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,

    CONSTRAINT "integration_units_pkey" PRIMARY KEY ("integration_id","unit_id")
);

-- CreateTable
CREATE TABLE "integration_credentials" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "test" BOOLEAN NOT NULL,
    "prefix" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "scopes" TEXT[],
    "expires_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "last_used_at" TIMESTAMPTZ(3),
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "integration_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "integration_id" UUID NOT NULL,
    "event_id" TEXT NOT NULL,
    "test" BOOLEAN NOT NULL DEFAULT false,
    "type" TEXT NOT NULL,
    "reference" TEXT,
    "request_hash" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'processing',
    "reason_code" TEXT,
    "reason" TEXT,
    "result" JSONB,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "tenant_customer_id" UUID,
    "customer_hint" TEXT,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(3),

    CONSTRAINT "integration_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_endpoints" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "events" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'active',
    "secret" TEXT NOT NULL,
    "previous_secret" TEXT,
    "previous_until" TIMESTAMPTZ(3),
    "last_success_at" TIMESTAMPTZ(3),
    "last_error_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_endpoints_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_deliveries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "endpoint_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "event_at" TIMESTAMPTZ(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "response_status" INTEGER,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "delivered_at" TIMESTAMPTZ(3),

    CONSTRAINT "webhook_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "plans" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "price_cents" BIGINT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "features" TEXT[],
    "limits" JSONB NOT NULL DEFAULT '{}',
    "trial_days" INTEGER NOT NULL DEFAULT 0,
    "grace_days" INTEGER NOT NULL DEFAULT 7,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "tenant_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'manual',
    "provider_ref" TEXT,
    "period_start" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "period_end" TIMESTAMPTZ(3),
    "grace_until" TIMESTAMPTZ(3),
    "pending_plan_id" UUID,
    "checkout_ref" TEXT,
    "overrides" JSONB NOT NULL DEFAULT '{}',
    "last_event_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateTable
CREATE TABLE "billing_events" (
    "tenant_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "applied" BOOLEAN NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_events_pkey" PRIMARY KEY ("provider","event_id")
);

-- CreateTable
CREATE TABLE "support_accesses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_accesses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "integrations_tenant_id_id_key" ON "integrations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "integration_credentials_key_hash_key" ON "integration_credentials"("key_hash");

-- CreateIndex
CREATE INDEX "integration_credentials_integration_id_idx" ON "integration_credentials"("integration_id");

-- CreateIndex
CREATE INDEX "integration_events_tenant_id_status_received_at_idx" ON "integration_events"("tenant_id", "status", "received_at");

-- CreateIndex
CREATE INDEX "integration_events_integration_id_reference_idx" ON "integration_events"("integration_id", "reference");

-- CreateIndex
CREATE UNIQUE INDEX "integration_events_integration_id_test_event_id_key" ON "integration_events"("integration_id", "test", "event_id");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_endpoints_tenant_id_id_key" ON "webhook_endpoints"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "webhook_deliveries_status_next_attempt_at_idx" ON "webhook_deliveries"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "webhook_deliveries_tenant_id_created_at_idx" ON "webhook_deliveries"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_deliveries_endpoint_id_event_id_key" ON "webhook_deliveries"("endpoint_id", "event_id");

-- CreateIndex
CREATE UNIQUE INDEX "plans_name_key" ON "plans"("name");

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_provider_ref_key" ON "subscriptions"("provider_ref");

-- CreateIndex
CREATE UNIQUE INDEX "subscriptions_checkout_ref_key" ON "subscriptions"("checkout_ref");

-- CreateIndex
CREATE INDEX "subscriptions_status_period_end_idx" ON "subscriptions"("status", "period_end");

-- CreateIndex
CREATE INDEX "billing_events_tenant_id_received_at_idx" ON "billing_events"("tenant_id", "received_at");

-- CreateIndex
CREATE INDEX "support_accesses_tenant_id_staff_id_expires_at_idx" ON "support_accesses"("tenant_id", "staff_id", "expires_at");

-- AddForeignKey
ALTER TABLE "integration_units" ADD CONSTRAINT "integration_units_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "integrations"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_units" ADD CONSTRAINT "integration_units_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_credentials" ADD CONSTRAINT "integration_credentials_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "integrations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_events" ADD CONSTRAINT "integration_events_tenant_id_integration_id_fkey" FOREIGN KEY ("tenant_id", "integration_id") REFERENCES "integrations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_events" ADD CONSTRAINT "integration_events_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_tenant_id_endpoint_id_fkey" FOREIGN KEY ("tenant_id", "endpoint_id") REFERENCES "webhook_endpoints"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_pending_plan_id_fkey" FOREIGN KEY ("pending_plan_id") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['integrations', 'integration_units', 'integration_credentials', 'integration_events', 'webhook_endpoints', 'webhook_deliveries', 'subscriptions', 'billing_events', 'support_accesses'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_scope ON %I USING (tenant_id = app_tenant() OR app_system()) WITH CHECK (tenant_id = app_tenant() OR app_system())', t);
  END LOOP;
END $$;

-- Planos são da plataforma: qualquer empresa lê, só a administração grava.
ALTER TABLE plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE plans FORCE ROW LEVEL SECURITY;
CREATE POLICY plans_read ON plans FOR SELECT USING (true);
CREATE POLICY plans_write ON plans USING (app_system()) WITH CHECK (app_system());
CREATE UNIQUE INDEX plans_one_default ON plans (is_default) WHERE is_default;

ALTER TABLE plans
  ADD CONSTRAINT plan_status CHECK (status IN ('active', 'archived')),
  ADD CONSTRAINT default_is_active CHECK (NOT is_default OR status = 'active'),
  ADD CONSTRAINT plan_days CHECK (trial_days >= 0 AND grace_days >= 0),
  ADD CONSTRAINT plan_price CHECK (price_cents IS NULL OR price_cents >= 0);
ALTER TABLE subscriptions ADD CONSTRAINT subscription_status CHECK (status IN ('trial', 'active', 'pending', 'overdue', 'cancelled', 'suspended'));
ALTER TABLE tenants ADD CONSTRAINT suspended_by_known CHECK (suspended_by IN ('billing', 'platform'));
ALTER TABLE integrations ADD CONSTRAINT integration_status CHECK (status IN ('active', 'paused', 'archived'));
ALTER TABLE integration_events ADD CONSTRAINT integration_event_status CHECK (status IN ('processing', 'processed', 'pending', 'rejected', 'dismissed'));
ALTER TABLE webhook_endpoints ADD CONSTRAINT endpoint_status CHECK (status IN ('active', 'paused', 'archived'));
ALTER TABLE webhook_deliveries ADD CONSTRAINT delivery_status CHECK (status IN ('pending', 'delivered', 'failed', 'cancelled'));

-- Ninguém perde acesso ao receber esta versão: um plano sem limites cobre as empresas existentes e as novas
-- até o proprietário definir os planos comerciais.
SELECT set_config('app.system', 'on', true);
INSERT INTO plans (id, name, description, is_default, features) VALUES (
  gen_random_uuid(), 'Acesso completo', 'Todos os recursos, sem limites. Vale até a definição dos planos comerciais.', true,
  ARRAY['points', 'cashback', 'coupons', 'referrals', 'segments', 'campaigns', 'automations', 'whatsapp', 'wallets', 'exports', 'integrations', 'webhooks']);
INSERT INTO subscriptions (tenant_id, plan_id, status) SELECT t.id, p.id, 'active' FROM tenants t CROSS JOIN plans p WHERE p.is_default;
UPDATE tenants SET suspended_by = 'platform' WHERE status = 'suspended';
