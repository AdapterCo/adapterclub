-- Confirmação do cliente na loja, no lugar do código por mensagem. Só acrescenta estruturas.

-- AlterTable
ALTER TABLE "tenant_customers" ADD COLUMN     "confirmed_at" TIMESTAMPTZ(3),
ADD COLUMN     "confirmed_by" UUID;

-- CreateTable
CREATE TABLE "device_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "code_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "closed_at" TIMESTAMPTZ(3),
    "approved_by" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "device_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "device_requests_expires_at_idx" ON "device_requests"("expires_at");

-- CreateIndex
CREATE INDEX "device_requests_tenant_customer_id_idx" ON "device_requests"("tenant_customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "device_requests_tenant_id_code_hash_key" ON "device_requests"("tenant_id", "code_hash");

-- AddForeignKey
ALTER TABLE "device_requests" ADD CONSTRAINT "device_requests_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "device_requests" ADD CONSTRAINT "device_requests_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE device_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE device_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON device_requests USING (tenant_id = app_tenant() OR app_system()) WITH CHECK (tenant_id = app_tenant() OR app_system());

-- Quem já participava confirmou o celular por código. Fica por último: gatilhos adiados impedem ALTER TABLE depois.
SELECT set_config('app.system', 'on', true);
UPDATE tenant_customers SET confirmed_at = joined_at;
SELECT set_config('app.system', '', true);
