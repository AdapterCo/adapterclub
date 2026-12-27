-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "tenant_status" AS ENUM ('trial', 'active', 'suspended', 'closed');

-- CreateEnum
CREATE TYPE "publication_status" AS ENUM ('draft', 'published', 'paused');

-- CreateEnum
CREATE TYPE "active_status" AS ENUM ('active', 'inactive');

-- CreateEnum
CREATE TYPE "staff_status" AS ENUM ('pending', 'active', 'disabled');

-- CreateEnum
CREATE TYPE "membership_status" AS ENUM ('invited', 'active', 'disabled');

-- CreateEnum
CREATE TYPE "member_role" AS ENUM ('owner', 'manager', 'attendant', 'marketing', 'analyst');

-- CreateEnum
CREATE TYPE "program_type" AS ENUM ('stamp', 'points', 'cashback');

-- CreateEnum
CREATE TYPE "cycle_status" AS ENUM ('open', 'completed', 'expired');

-- CreateEnum
CREATE TYPE "ledger_type" AS ENUM ('issue', 'cycle_complete', 'expire', 'adjust', 'discard');

-- CreateEnum
CREATE TYPE "reward_kind" AS ENUM ('product', 'service', 'discount_fixed', 'discount_percent', 'benefit');

-- CreateEnum
CREATE TYPE "grant_status" AS ENUM ('available', 'reserved', 'redeemed', 'expired', 'cancelled');

-- CreateEnum
CREATE TYPE "redemption_status" AS ENUM ('reserved', 'confirmed', 'cancelled', 'expired');

-- CreateEnum
CREATE TYPE "actor_type" AS ENUM ('staff', 'customer', 'system', 'platform');

-- CreateEnum
CREATE TYPE "outbox_status" AS ENUM ('pending', 'published', 'failed');

-- CreateTable
CREATE TABLE "tenants" (
    "id" UUID NOT NULL,
    "public_code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "segment" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'America/Sao_Paulo',
    "contact_email" TEXT,
    "contact_phone" TEXT,
    "status" "tenant_status" NOT NULL DEFAULT 'active',
    "publication_status" "publication_status" NOT NULL DEFAULT 'draft',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_branding" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "logo_ref" TEXT,
    "primary_color" TEXT NOT NULL,
    "secondary_color" TEXT NOT NULL,
    "headline" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "terms" TEXT NOT NULL,
    "privacy_notice" TEXT NOT NULL,
    "published_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_branding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "units" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "phone" TEXT,
    "timezone" TEXT,
    "status" "active_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_users" (
    "id" UUID NOT NULL,
    "login" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "password_hash" TEXT,
    "is_platform_admin" BOOLEAN NOT NULL DEFAULT false,
    "status" "staff_status" NOT NULL DEFAULT 'pending',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "staff_tokens" (
    "id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "tenant_id" UUID,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "memberships" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "staff_id" UUID NOT NULL,
    "role" "member_role" NOT NULL,
    "all_units" BOOLEAN NOT NULL DEFAULT false,
    "status" "membership_status" NOT NULL DEFAULT 'invited',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "membership_units" (
    "tenant_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,

    CONSTRAINT "membership_units_pkey" PRIMARY KEY ("membership_id","unit_id")
);

-- CreateTable
CREATE TABLE "membership_permissions" (
    "tenant_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "permission" TEXT NOT NULL,
    "granted" BOOLEAN NOT NULL,

    CONSTRAINT "membership_permissions_pkey" PRIMARY KEY ("membership_id","permission")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "status" "active_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_contacts" (
    "id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "channel" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "verified_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tenant_customers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "birth_date" DATE,
    "status" "active_status" NOT NULL DEFAULT 'active',
    "joined_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_activity_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "notice_version" INTEGER NOT NULL,
    "source" TEXT NOT NULL,
    "granted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(3),

    CONSTRAINT "consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rewards" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" "reward_kind" NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "terms" TEXT NOT NULL DEFAULT '',
    "value" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" "active_status" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rewards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "programs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "type" "program_type" NOT NULL,
    "name" TEXT NOT NULL,
    "status" "publication_status" NOT NULL DEFAULT 'draft',
    "current_version" INTEGER,
    "published_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "programs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "program_versions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "program_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "rules" JSONB NOT NULL,
    "reward_id" UUID NOT NULL,
    "reward_snapshot" JSONB,
    "published_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "program_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "program_units" (
    "tenant_id" UUID NOT NULL,
    "program_version_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "can_accrue" BOOLEAN NOT NULL,
    "can_redeem" BOOLEAN NOT NULL,

    CONSTRAINT "program_units_pkey" PRIMARY KEY ("program_version_id","unit_id")
);

-- CreateTable
CREATE TABLE "loyalty_accounts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "program_id" UUID NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "balance" BIGINT NOT NULL DEFAULT 0,
    "projection_version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loyalty_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stamp_cycles" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "program_version_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "target" INTEGER NOT NULL,
    "status" "cycle_status" NOT NULL DEFAULT 'open',
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "stamp_cycles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visits" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'staff',
    "external_id" TEXT,
    "actor_id" UUID,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "benefit_ledger" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "unit_id" UUID,
    "type" "ledger_type" NOT NULL,
    "quantity" BIGINT NOT NULL,
    "visit_id" UUID,
    "cycle_id" UUID,
    "rule_version" INTEGER NOT NULL,
    "reason" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "actor_type" "actor_type" NOT NULL,
    "actor_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "benefit_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reward_grants" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "reward_id" UUID NOT NULL,
    "program_version_id" UUID NOT NULL,
    "cycle_id" UUID NOT NULL,
    "reward_snapshot" JSONB NOT NULL,
    "status" "grant_status" NOT NULL DEFAULT 'available',
    "granted_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3),
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "reward_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "redemptions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "unit_id" UUID NOT NULL,
    "grant_id" UUID NOT NULL,
    "status" "redemption_status" NOT NULL DEFAULT 'reserved',
    "reserved_by" UUID NOT NULL,
    "confirmed_by" UUID,
    "reserved_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "redemptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "identification_codes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "code_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "identification_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "capture_sessions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "converted_at" TIMESTAMPTZ(3),

    CONSTRAINT "capture_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "privacy_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "tenant_customer_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "details" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closed_at" TIMESTAMPTZ(3),

    CONSTRAINT "privacy_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "actor_type" "actor_type" NOT NULL,
    "actor_id" UUID,
    "action" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "resource_id" TEXT,
    "request_id" TEXT,
    "data" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "outbox_status" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(3),

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_records" (
    "tenant_id" UUID NOT NULL,
    "namespace" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "response" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_records_pkey" PRIMARY KEY ("tenant_id","namespace","key")
);

-- CreateTable
CREATE TABLE "auth_sessions" (
    "id" UUID NOT NULL,
    "staff_id" UUID,
    "customer_id" UUID,
    "active_tenant_id" UUID,
    "token_hash" TEXT NOT NULL,
    "previous_token_hash" TEXT,
    "rotated_at" TIMESTAMPTZ(3),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "absolute_expires_at" TIMESTAMPTZ(3) NOT NULL,
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "otp_challenges" (
    "id" UUID NOT NULL,
    "contact" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "consumed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "otp_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_limits" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "rate_limits_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenants_public_code_key" ON "tenants"("public_code");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_branding_tenant_id_version_key" ON "tenant_branding"("tenant_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "units_tenant_id_id_key" ON "units"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "units_tenant_id_name_key" ON "units"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "staff_users_login_key" ON "staff_users"("login");

-- CreateIndex
CREATE UNIQUE INDEX "staff_tokens_token_hash_key" ON "staff_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "staff_tokens_staff_id_purpose_idx" ON "staff_tokens"("staff_id", "purpose");

-- CreateIndex
CREATE INDEX "memberships_staff_id_idx" ON "memberships"("staff_id");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_tenant_id_id_key" ON "memberships"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_tenant_id_staff_id_key" ON "memberships"("tenant_id", "staff_id");

-- CreateIndex
CREATE INDEX "customer_contacts_customer_id_idx" ON "customer_contacts"("customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_contacts_channel_value_key" ON "customer_contacts"("channel", "value");

-- CreateIndex
CREATE INDEX "tenant_customers_customer_id_idx" ON "tenant_customers"("customer_id");

-- CreateIndex
CREATE INDEX "tenant_customers_tenant_id_joined_at_idx" ON "tenant_customers"("tenant_id", "joined_at");

-- CreateIndex
CREATE INDEX "tenant_customers_tenant_id_last_activity_at_idx" ON "tenant_customers"("tenant_id", "last_activity_at");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_customers_tenant_id_id_key" ON "tenant_customers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_customers_tenant_id_customer_id_key" ON "tenant_customers"("tenant_id", "customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenant_customers_tenant_id_phone_key" ON "tenant_customers"("tenant_id", "phone");

-- CreateIndex
CREATE INDEX "consents_tenant_id_tenant_customer_id_purpose_idx" ON "consents"("tenant_id", "tenant_customer_id", "purpose");

-- CreateIndex
CREATE UNIQUE INDEX "rewards_tenant_id_id_key" ON "rewards"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "programs_tenant_id_status_idx" ON "programs"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "programs_tenant_id_id_key" ON "programs"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "program_versions_tenant_id_id_key" ON "program_versions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "program_versions_program_id_version_key" ON "program_versions"("program_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "loyalty_accounts_tenant_id_id_key" ON "loyalty_accounts"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "loyalty_accounts_tenant_id_program_id_tenant_customer_id_key" ON "loyalty_accounts"("tenant_id", "program_id", "tenant_customer_id");

-- CreateIndex
CREATE INDEX "stamp_cycles_status_expires_at_idx" ON "stamp_cycles"("status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "stamp_cycles_tenant_id_id_key" ON "stamp_cycles"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "stamp_cycles_account_id_number_key" ON "stamp_cycles"("account_id", "number");

-- CreateIndex
CREATE INDEX "visits_tenant_id_tenant_customer_id_occurred_at_idx" ON "visits"("tenant_id", "tenant_customer_id", "occurred_at");

-- CreateIndex
CREATE INDEX "visits_tenant_id_occurred_at_idx" ON "visits"("tenant_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "visits_tenant_id_id_key" ON "visits"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "visits_tenant_id_source_external_id_key" ON "visits"("tenant_id", "source", "external_id");

-- CreateIndex
CREATE INDEX "benefit_ledger_account_id_created_at_idx" ON "benefit_ledger"("account_id", "created_at");

-- CreateIndex
CREATE INDEX "benefit_ledger_tenant_id_created_at_idx" ON "benefit_ledger"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "benefit_ledger_tenant_id_idempotency_key_key" ON "benefit_ledger"("tenant_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "reward_grants_tenant_id_tenant_customer_id_status_idx" ON "reward_grants"("tenant_id", "tenant_customer_id", "status");

-- CreateIndex
CREATE INDEX "reward_grants_status_expires_at_idx" ON "reward_grants"("status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "reward_grants_tenant_id_id_key" ON "reward_grants"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "reward_grants_cycle_id_key" ON "reward_grants"("cycle_id");

-- CreateIndex
CREATE INDEX "redemptions_tenant_id_status_reserved_at_idx" ON "redemptions"("tenant_id", "status", "reserved_at");

-- CreateIndex
CREATE INDEX "redemptions_status_expires_at_idx" ON "redemptions"("status", "expires_at");

-- CreateIndex
CREATE INDEX "identification_codes_expires_at_idx" ON "identification_codes"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "identification_codes_tenant_id_code_hash_key" ON "identification_codes"("tenant_id", "code_hash");

-- CreateIndex
CREATE INDEX "capture_sessions_tenant_id_created_at_idx" ON "capture_sessions"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "capture_sessions_tenant_id_session_id_key" ON "capture_sessions"("tenant_id", "session_id");

-- CreateIndex
CREATE INDEX "privacy_requests_tenant_id_status_idx" ON "privacy_requests"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "audit_logs_tenant_id_created_at_idx" ON "audit_logs"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "outbox_events_status_available_at_idx" ON "outbox_events"("status", "available_at");

-- CreateIndex
CREATE INDEX "idempotency_records_created_at_idx" ON "idempotency_records"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "auth_sessions_token_hash_key" ON "auth_sessions"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "auth_sessions_previous_token_hash_key" ON "auth_sessions"("previous_token_hash");

-- CreateIndex
CREATE INDEX "auth_sessions_staff_id_idx" ON "auth_sessions"("staff_id");

-- CreateIndex
CREATE INDEX "auth_sessions_customer_id_idx" ON "auth_sessions"("customer_id");

-- CreateIndex
CREATE INDEX "otp_challenges_contact_created_at_idx" ON "otp_challenges"("contact", "created_at");

-- CreateIndex
CREATE INDEX "rate_limits_expires_at_idx" ON "rate_limits"("expires_at");

-- AddForeignKey
ALTER TABLE "tenant_branding" ADD CONSTRAINT "tenant_branding_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "units" ADD CONSTRAINT "units_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_tokens" ADD CONSTRAINT "staff_tokens_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "staff_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "staff_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_units" ADD CONSTRAINT "membership_units_tenant_id_membership_id_fkey" FOREIGN KEY ("tenant_id", "membership_id") REFERENCES "memberships"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_units" ADD CONSTRAINT "membership_units_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_permissions" ADD CONSTRAINT "membership_permissions_tenant_id_membership_id_fkey" FOREIGN KEY ("tenant_id", "membership_id") REFERENCES "memberships"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_contacts" ADD CONSTRAINT "customer_contacts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_customers" ADD CONSTRAINT "tenant_customers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tenant_customers" ADD CONSTRAINT "tenant_customers_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consents" ADD CONSTRAINT "consents_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "program_versions" ADD CONSTRAINT "program_versions_tenant_id_program_id_fkey" FOREIGN KEY ("tenant_id", "program_id") REFERENCES "programs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "program_versions" ADD CONSTRAINT "program_versions_tenant_id_reward_id_fkey" FOREIGN KEY ("tenant_id", "reward_id") REFERENCES "rewards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "program_units" ADD CONSTRAINT "program_units_tenant_id_program_version_id_fkey" FOREIGN KEY ("tenant_id", "program_version_id") REFERENCES "program_versions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "program_units" ADD CONSTRAINT "program_units_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_accounts" ADD CONSTRAINT "loyalty_accounts_tenant_id_program_id_fkey" FOREIGN KEY ("tenant_id", "program_id") REFERENCES "programs"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loyalty_accounts" ADD CONSTRAINT "loyalty_accounts_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stamp_cycles" ADD CONSTRAINT "stamp_cycles_tenant_id_account_id_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "loyalty_accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stamp_cycles" ADD CONSTRAINT "stamp_cycles_tenant_id_program_version_id_fkey" FOREIGN KEY ("tenant_id", "program_version_id") REFERENCES "program_versions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visits" ADD CONSTRAINT "visits_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benefit_ledger" ADD CONSTRAINT "benefit_ledger_tenant_id_account_id_fkey" FOREIGN KEY ("tenant_id", "account_id") REFERENCES "loyalty_accounts"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benefit_ledger" ADD CONSTRAINT "benefit_ledger_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benefit_ledger" ADD CONSTRAINT "benefit_ledger_tenant_id_visit_id_fkey" FOREIGN KEY ("tenant_id", "visit_id") REFERENCES "visits"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "benefit_ledger" ADD CONSTRAINT "benefit_ledger_tenant_id_cycle_id_fkey" FOREIGN KEY ("tenant_id", "cycle_id") REFERENCES "stamp_cycles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reward_grants" ADD CONSTRAINT "reward_grants_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reward_grants" ADD CONSTRAINT "reward_grants_tenant_id_reward_id_fkey" FOREIGN KEY ("tenant_id", "reward_id") REFERENCES "rewards"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reward_grants" ADD CONSTRAINT "reward_grants_tenant_id_program_version_id_fkey" FOREIGN KEY ("tenant_id", "program_version_id") REFERENCES "program_versions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reward_grants" ADD CONSTRAINT "reward_grants_tenant_id_cycle_id_fkey" FOREIGN KEY ("tenant_id", "cycle_id") REFERENCES "stamp_cycles"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "redemptions" ADD CONSTRAINT "redemptions_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "redemptions" ADD CONSTRAINT "redemptions_tenant_id_unit_id_fkey" FOREIGN KEY ("tenant_id", "unit_id") REFERENCES "units"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "redemptions" ADD CONSTRAINT "redemptions_tenant_id_grant_id_fkey" FOREIGN KEY ("tenant_id", "grant_id") REFERENCES "reward_grants"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "identification_codes" ADD CONSTRAINT "identification_codes_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "privacy_requests" ADD CONSTRAINT "privacy_requests_tenant_id_tenant_customer_id_fkey" FOREIGN KEY ("tenant_id", "tenant_customer_id") REFERENCES "tenant_customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "staff_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth_sessions" ADD CONSTRAINT "auth_sessions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
