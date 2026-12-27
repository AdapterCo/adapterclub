-- Integridade e isolamento que o Prisma não representa.

-- Papel usado por API e worker em runtime: sem BYPASSRLS e sem DDL. As migrations usam o dono do banco.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'club_app') THEN
    CREATE ROLE club_app NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO club_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO club_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO club_app;

DO $$
BEGIN
  IF to_regclass('public._prisma_migrations') IS NOT NULL THEN
    REVOKE ALL ON _prisma_migrations FROM club_app;
  END IF;
END $$;

-- Contexto por transação. Ausente ou vazio vira NULL: nenhuma linha visível.
CREATE FUNCTION app_tenant() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::uuid $$;
CREATE FUNCTION app_customer() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.customer_id', true), '')::uuid $$;
CREATE FUNCTION app_staff() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.staff_id', true), '')::uuid $$;
CREATE FUNCTION app_system() RETURNS boolean LANGUAGE sql STABLE
  AS $$ SELECT coalesce(current_setting('app.system', true), '') = 'on' $$;

-- Toda tabela com tenant_id recebe RLS forçado.
DO $$
DECLARE t text;
BEGIN
  FOR t IN
    SELECT c.table_name FROM information_schema.columns c
    JOIN information_schema.tables b USING (table_schema, table_name)
    WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id' AND b.table_type = 'BASE TABLE'
      AND c.table_name <> 'staff_tokens'
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_scope ON %I USING (tenant_id = app_tenant() OR app_system()) WITH CHECK (tenant_id = app_tenant() OR app_system())', t);
  END LOOP;
END $$;

-- Leituras legítimas entre tenants: o próprio titular vê seus vínculos.
CREATE POLICY own_links ON tenant_customers FOR SELECT USING (customer_id = app_customer());
CREATE POLICY own_memberships ON memberships FOR SELECT USING (staff_id = app_staff());

-- Append-only
CREATE FUNCTION reject_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER ledger_append_only BEFORE UPDATE OR DELETE ON benefit_ledger
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();
CREATE TRIGGER audit_append_only BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION reject_mutation();

-- Versão publicada não muda
CREATE FUNCTION reject_published_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.published_at IS NOT NULL THEN
    RAISE EXCEPTION 'published version is immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER program_version_immutable BEFORE UPDATE OR DELETE ON program_versions
  FOR EACH ROW EXECUTE FUNCTION reject_published_change();
CREATE TRIGGER branding_version_immutable BEFORE UPDATE OR DELETE ON tenant_branding
  FOR EACH ROW EXECUTE FUNCTION reject_published_change();

-- O link público é permanente
CREATE FUNCTION reject_public_code_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'public_code is permanent' USING ERRCODE = 'restrict_violation';
END $$;
CREATE TRIGGER public_code_permanent BEFORE UPDATE ON tenants
  FOR EACH ROW WHEN (OLD.public_code IS DISTINCT FROM NEW.public_code) EXECUTE FUNCTION reject_public_code_change();

-- Um único rascunho por vez, um ciclo aberto por conta, uma reserva/uso ativo por direito
CREATE UNIQUE INDEX tenant_branding_one_draft ON tenant_branding (tenant_id) WHERE published_at IS NULL;
CREATE UNIQUE INDEX program_versions_one_draft ON program_versions (program_id) WHERE published_at IS NULL;
CREATE UNIQUE INDEX stamp_cycles_one_open ON stamp_cycles (account_id) WHERE status = 'open';
CREATE UNIQUE INDEX redemptions_one_live ON redemptions (grant_id) WHERE status IN ('reserved', 'confirmed');
CREATE UNIQUE INDEX consents_one_active ON consents (tenant_customer_id, purpose, channel) WHERE revoked_at IS NULL;

-- CHECKs
ALTER TABLE program_versions ADD CONSTRAINT published_has_reward CHECK (published_at IS NULL OR reward_snapshot IS NOT NULL);
ALTER TABLE loyalty_accounts ADD CONSTRAINT balance_not_negative CHECK (balance >= 0);
ALTER TABLE stamp_cycles
  ADD CONSTRAINT target_positive CHECK (target > 0),
  ADD CONSTRAINT progress_in_range CHECK (progress >= 0 AND progress <= target);
ALTER TABLE benefit_ledger
  ADD CONSTRAINT quantity_not_zero CHECK (quantity <> 0),
  ADD CONSTRAINT adjust_has_reason CHECK (type <> 'adjust' OR length(trim(reason)) >= 3);
ALTER TABLE auth_sessions
  ADD CONSTRAINT one_subject CHECK ((staff_id IS NULL) <> (customer_id IS NULL)),
  ADD CONSTRAINT tenant_only_for_staff CHECK (active_tenant_id IS NULL OR staff_id IS NOT NULL);
ALTER TABLE tenant_customers ADD CONSTRAINT phone_e164 CHECK (phone ~ '^\+[1-9][0-9]{7,14}$');
ALTER TABLE customer_contacts ADD CONSTRAINT channel_known CHECK (channel IN ('phone'));
ALTER TABLE tenant_branding ADD CONSTRAINT hex_colors
  CHECK (primary_color ~ '^#[0-9a-f]{6}$' AND secondary_color ~ '^#[0-9a-f]{6}$');
ALTER TABLE staff_tokens ADD CONSTRAINT purpose_known CHECK (purpose IN ('invite', 'password_reset'));
ALTER TABLE consents ADD CONSTRAINT purpose_known CHECK (purpose IN ('terms', 'marketing'));
ALTER TABLE privacy_requests
  ADD CONSTRAINT type_known CHECK (type IN ('access', 'correction', 'deletion')),
  ADD CONSTRAINT status_known CHECK (status IN ('open', 'done', 'rejected'));
