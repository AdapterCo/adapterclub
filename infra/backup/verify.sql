-- Confere um banco restaurado. Só lê. Qualquer problema interrompe com erro.
-- Uso: psql -v ON_ERROR_STOP=1 -f verify.sql, como dono do banco.
DO $$
DECLARE
  bad text;
  n bigint;
BEGIN
  PERFORM set_config('app.system', 'on', true);

  SELECT count(*) INTO n FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL;
  IF n = 0 THEN RAISE EXCEPTION 'nenhuma migration aplicada'; END IF;
  SELECT string_agg(migration_name, ', ') INTO bad FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL;
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'migration incompleta: %', bad; END IF;

  SELECT string_agg(c.relname, ', ') INTO bad
  FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
  WHERE s.nspname = 'public' AND c.relkind = 'r' AND c.relname <> 'staff_tokens'
    AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity OR NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid));
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'tabela sem isolamento entre empresas: %', bad; END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'club_app') THEN RAISE EXCEPTION 'papel club_app ausente'; END IF;
  SELECT string_agg(r.rolname, ', ') INTO bad FROM pg_roles r
  WHERE (r.rolsuper OR r.rolbypassrls) AND (r.rolname = 'club_app' OR EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid WHERE g.rolname = 'club_app' AND m.member = r.oid AND r.rolname <> current_user));
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'papel de runtime ignora o isolamento: %', bad; END IF;

  SELECT string_agg(t, ', ') INTO bad FROM unnest(ARRAY['benefit_ledger', 'audit_logs']) t
  WHERE NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = t::regclass AND NOT g.tgisinternal AND g.tgenabled <> 'D');
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'tabela sem proteção contra alteração: %', bad; END IF;

  -- Extrato, saldo e cartão aberto (ou lotes) precisam coincidir em cada conta.
  SELECT count(*) INTO n FROM loyalty_accounts a JOIN programs p ON p.id = a.program_id
  LEFT JOIN (SELECT account_id, sum(quantity) AS total FROM benefit_ledger GROUP BY 1) l ON l.account_id = a.id
  LEFT JOIN (SELECT account_id, sum(remaining) AS total FROM benefit_lots GROUP BY 1) b ON b.account_id = a.id
  LEFT JOIN (SELECT account_id, sum(progress) AS total FROM stamp_cycles WHERE status = 'open' GROUP BY 1) c ON c.account_id = a.id
  WHERE coalesce(l.total, 0) <> a.balance - a.debt OR a.balance <> CASE WHEN p.type = 'stamp' THEN coalesce(c.total, 0) ELSE coalesce(b.total, 0) END;
  IF n > 0 THEN RAISE EXCEPTION '% contas com saldo diferente do extrato', n; END IF;
END $$;

SELECT set_config('app.system', 'on', false);
SELECT (SELECT count(*) FROM tenants) AS empresas, (SELECT count(*) FROM tenant_customers) AS clientes, (SELECT count(*) FROM benefit_ledger) AS lancamentos,
  (SELECT max(created_at) FROM audit_logs) AS ultimo_registro, (SELECT max(migration_name) FROM _prisma_migrations) AS migration;
