-- CreateEnum
CREATE TYPE "wallet_provider" AS ENUM ('apple', 'google');

-- CreateTable
CREATE TABLE "wallet_passes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "program_id" UUID,
    "provider" "wallet_provider" NOT NULL,
    "provider_ref" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "status" "active_status" NOT NULL DEFAULT 'active',
    "revoked_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "synced_version" INTEGER NOT NULL DEFAULT 0,
    "content_hash" TEXT,
    "content_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "synced_at" TIMESTAMPTZ(3),
    "saved" BOOLEAN NOT NULL DEFAULT false,
    "due_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_passes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_devices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "pass_id" UUID NOT NULL,
    "device_id" TEXT NOT NULL,
    "push_token" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_classes" (
    "tenant_id" UUID NOT NULL,
    "content_hash" TEXT NOT NULL,
    "synced_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "wallet_classes_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wallet_passes_provider_ref_key" ON "wallet_passes"("provider_ref");

-- CreateIndex
CREATE INDEX "wallet_passes_tenant_customer_id_idx" ON "wallet_passes"("tenant_customer_id");

-- CreateIndex
CREATE INDEX "wallet_passes_due_at_idx" ON "wallet_passes"("due_at");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_passes_tenant_id_id_key" ON "wallet_passes"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_passes_tenant_id_code_key" ON "wallet_passes"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "wallet_devices_device_id_idx" ON "wallet_devices"("device_id");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_devices_pass_id_device_id_key" ON "wallet_devices"("pass_id", "device_id");

-- AddForeignKey
ALTER TABLE "wallet_passes" ADD CONSTRAINT "wallet_passes_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_passes" ADD CONSTRAINT "wallet_passes_tenant_id_program_id_fkey" FOREIGN KEY ("tenant_id", "program_id") REFERENCES "programs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_devices" ADD CONSTRAINT "wallet_devices_tenant_id_pass_id_fkey" FOREIGN KEY ("tenant_id", "pass_id") REFERENCES "wallet_passes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['wallet_passes', 'wallet_devices', 'wallet_classes'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_scope ON %I USING (tenant_id = app_tenant() OR app_system()) WITH CHECK (tenant_id = app_tenant() OR app_system())', t);
  END LOOP;
END $$;

ALTER TABLE wallet_passes
  ADD CONSTRAINT revoked_has_reason CHECK ((status = 'inactive') = (revoked_reason IS NOT NULL)),
  ADD CONSTRAINT synced_not_ahead CHECK (synced_version <= version);
-- Um cartão ativo por cliente e carteira. Cartão revogado não volta: o próximo tem outro número e outro código.
CREATE UNIQUE INDEX wallet_passes_one_active ON wallet_passes (tenant_customer_id, provider) WHERE status = 'active';

-- Marca o cartão para conferência na mesma transação que muda saldo ou estado: nenhuma mudança se perde.
-- Adiado até o commit: a trava do cartão é a última da transação e não entra em ciclo com as demais.
CREATE FUNCTION wallet_due() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE r jsonb := to_jsonb(NEW);
BEGIN
  IF TG_ARGV[0] = 'tenant' THEN
    UPDATE wallet_passes SET due_at = now() WHERE tenant_id = (r->>TG_ARGV[1])::uuid AND status = 'active';
  ELSIF TG_ARGV[0] = 'account' THEN
    UPDATE wallet_passes SET due_at = now() WHERE status = 'active'
      AND tenant_customer_id = (SELECT tenant_customer_id FROM loyalty_accounts WHERE id = (r->>'account_id')::uuid);
  ELSE
    UPDATE wallet_passes SET due_at = now() WHERE tenant_customer_id = (r->>TG_ARGV[1])::uuid AND status = 'active';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER wallet_due AFTER UPDATE ON tenant_customers DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_due('customer', 'id');
CREATE CONSTRAINT TRIGGER wallet_due AFTER INSERT OR UPDATE ON loyalty_accounts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_due('customer', 'tenant_customer_id');
CREATE CONSTRAINT TRIGGER wallet_due AFTER INSERT OR UPDATE ON reward_grants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_due('customer', 'tenant_customer_id');
CREATE CONSTRAINT TRIGGER wallet_due AFTER INSERT OR UPDATE ON stamp_cycles DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_due('account');
CREATE CONSTRAINT TRIGGER wallet_due AFTER INSERT OR UPDATE ON benefit_lots DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_due('account');
CREATE CONSTRAINT TRIGGER wallet_due AFTER UPDATE ON tenants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_due('tenant', 'id');
CREATE CONSTRAINT TRIGGER wallet_due AFTER UPDATE ON tenant_branding DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_due('tenant', 'tenant_id');
CREATE CONSTRAINT TRIGGER wallet_due AFTER UPDATE ON programs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wallet_due('tenant', 'tenant_id');
