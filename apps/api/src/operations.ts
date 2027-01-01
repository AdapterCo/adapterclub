/** Relatórios e saúde. */
import { Controller, Get, Inject, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type BenefitsReport, type Overview, type OverviewNumbers, overviewQuery, pageQuery } from '@club/contracts';
import { Db, Prisma, type Tx } from '@club/db';
import { Redis } from 'ioredis';
import type { z } from 'zod';
import { assertUnit, Ctx, Public, Staff, type TenantCtx } from './access.ts';
import { ApiException, cursorFilter, dayWindow, Doc, ENV, type Env, page, Zod } from './core.ts';

/** Escopo de unidade do relatório: a pedida ou todas as do operador. */
export function unitFilter(ctx: TenantCtx, unitId: string | undefined) {
  if (unitId) assertUnit(ctx, unitId);
  const ids = unitId ? [unitId] : ctx.allUnits ? null : ctx.unitIds;
  return ids === null ? Prisma.sql`TRUE` : Prisma.sql`unit_id = ANY(${ids}::uuid[])`;
}

@ApiTags('Relatórios')
@Controller('tenant')
export class ReportsController {
  constructor(@Inject(Db) private readonly db: Db) {}

  /**
   * Fórmulas em docs/api/README.md. Cadastro e captação são da empresa inteira;
   * os demais números respeitam a unidade e o escopo do operador.
   */
  private async numbers(tx: Tx, from: Date, to: Date, unit: Prisma.Sql): Promise<OverviewNumbers> {
    const [row] = await tx.$queryRaw<OverviewNumbers[]>`
      WITH sales AS (
        SELECT id, tenant_customer_id, net_cents FROM purchases WHERE confirmed_at >= ${from} AND confirmed_at < ${to} AND ${unit}
      ), visited AS (
        SELECT tenant_customer_id, purchase_id FROM visits WHERE cancelled_at IS NULL AND occurred_at >= ${from} AND occurred_at < ${to} AND ${unit}
      ), per_customer AS (
        -- Compra que também registrou visita conta uma vez.
        SELECT tenant_customer_id, count(*) AS n FROM (
          SELECT tenant_customer_id FROM visited
          UNION ALL SELECT s.tenant_customer_id FROM sales s WHERE NOT EXISTS (SELECT 1 FROM visited v WHERE v.purchase_id = s.id)
        ) activity GROUP BY 1
      )
      SELECT
        (SELECT count(*)::int FROM tenant_customers WHERE joined_at >= ${from} AND joined_at < ${to}) AS "newCustomers",
        (SELECT count(*)::int FROM per_customer) AS "activeCustomers",
        (SELECT count(*)::int FROM per_customer WHERE n >= 2) AS "recurringCustomers",
        (SELECT count(*)::int FROM visited) AS visits,
        (SELECT count(*)::int FROM sales) AS purchases,
        (SELECT coalesce(sum(net_cents), 0)::float8 FROM sales) AS "salesCents",
        (SELECT coalesce(sum(r.cash_cents), 0)::float8 FROM refunds r JOIN (SELECT id AS pid FROM purchases WHERE ${unit}) p ON p.pid = r.purchase_id
          WHERE r.created_at >= ${from} AND r.created_at < ${to}) AS "refundsCents",
        (SELECT coalesce(sum(quantity), 0)::int FROM benefit_ledger WHERE type = 'issue' AND cycle_id IS NOT NULL AND created_at >= ${from} AND created_at < ${to} AND ${unit}
          AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.id = benefit_ledger.visit_id AND v.cancelled_at IS NOT NULL)) AS "stampsIssued",
        (SELECT count(*)::int FROM benefit_ledger WHERE type = 'cycle_complete' AND created_at >= ${from} AND created_at < ${to} AND ${unit}) AS "rewardsEarned",
        (SELECT count(*)::int FROM redemptions WHERE status = 'confirmed' AND closed_at >= ${from} AND closed_at < ${to} AND ${unit}) AS "rewardsRedeemed",
        (SELECT count(*)::int FROM capture_sessions WHERE created_at >= ${from} AND created_at < ${to}) AS "captureSessions",
        (SELECT count(*)::int FROM capture_sessions WHERE created_at >= ${from} AND created_at < ${to} AND converted_at IS NOT NULL) AS "captureConversions"`;
    return row!;
  }

  @Staff('report.read') @Doc('Indicadores do período, comparados ao período anterior de mesma duração', { query: overviewQuery })
  @Get('reports/overview')
  async overview(@Ctx() ctx: TenantCtx, @Query(new Zod(overviewQuery)) q: z.output<typeof overviewQuery>): Promise<Overview> {
    const unit = unitFilter(ctx, q.unitId);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      // Limites calculados no fuso da empresa; dias com mudança de horário continuam corretos.
      const [b] = await tx.$queryRaw<{ start: Date; end: Date; previous: Date }[]>`
        SELECT ${q.from}::date::timestamp AT TIME ZONE ${ctx.timezone} AS start,
               (${q.to}::date + 1)::timestamp AT TIME ZONE ${ctx.timezone} AS end,
               (${q.from}::date - (${q.to}::date - ${q.from}::date + 1))::timestamp AT TIME ZONE ${ctx.timezone} AS previous`;
      const daily = await tx.$queryRaw<{ day: string; visits: number }[]>`
        SELECT to_char(d, 'YYYY-MM-DD') AS day, count(v.id)::int AS visits
        FROM generate_series(${q.from}::date, ${q.to}::date, interval '1 day') d
        LEFT JOIN (SELECT id, occurred_at FROM visits WHERE cancelled_at IS NULL AND ${unit}) v
          ON (v.occurred_at AT TIME ZONE ${ctx.timezone})::date = d::date
        GROUP BY d ORDER BY d`;
      return {
        period: { from: q.from, to: q.to, timezone: ctx.timezone },
        current: await this.numbers(tx, b!.start, b!.end, unit), previous: await this.numbers(tx, b!.previous, b!.start, unit), daily,
      };
    });
  }

  @Staff('report.read') @Doc('Movimento de carimbos, pontos, cashback e cupons, com saldo atual e conciliação', { query: overviewQuery })
  @Get('reports/benefits')
  async benefits(@Ctx() ctx: TenantCtx, @Query(new Zod(overviewQuery)) q: z.output<typeof overviewQuery>): Promise<BenefitsReport> {
    const unit = unitFilter(ctx, q.unitId);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const { start, end } = await dayWindow(tx, q.from, q.to, ctx.timezone);
      // Vencimento automático não tem unidade: só aparece na visão da empresa inteira.
      const programs = await tx.$queryRaw<Omit<BenefitsReport['programs'][number], 'balance'>[]>`
        SELECT p.id AS "programId", p.type::text AS type, p.name,
          coalesce(m.issued, 0)::float8 AS issued, coalesce(m.bonus, 0)::float8 AS bonus, coalesce(m.adjusted, 0)::float8 AS adjusted, coalesce(m.redeemed, 0)::float8 AS redeemed,
          coalesce(m.expired, 0)::float8 AS expired, coalesce(m.reversed, 0)::float8 AS reversed, coalesce(m.restored, 0)::float8 AS restored,
          coalesce(c.accounts, 0)::int AS accounts, coalesce(c.divergent, 0)::int AS divergent
        FROM programs p
        LEFT JOIN (
          SELECT a.program_id, sum(quantity) FILTER (WHERE l.type = 'issue') AS issued, sum(quantity) FILTER (WHERE l.type = 'bonus') AS bonus, sum(quantity) FILTER (WHERE l.type = 'adjust') AS adjusted,
            -sum(quantity) FILTER (WHERE l.type IN ('redeem', 'cycle_complete')) AS redeemed, -sum(quantity) FILTER (WHERE l.type = 'expire') AS expired,
            -sum(quantity) FILTER (WHERE l.type = 'reverse') AS reversed, sum(quantity) FILTER (WHERE l.type = 'restore') AS restored
          FROM benefit_ledger l JOIN loyalty_accounts a ON a.id = l.account_id
          WHERE l.created_at >= ${start} AND l.created_at < ${end} AND ${unit} GROUP BY 1
        ) m ON m.program_id = p.id
        LEFT JOIN (
          SELECT a.program_id, count(*) AS accounts, count(*) FILTER (WHERE
            a.balance - a.debt <> coalesce((SELECT sum(quantity) FROM benefit_ledger l WHERE l.account_id = a.id), 0)
            OR a.balance <> CASE WHEN g.type = 'stamp'
              THEN coalesce((SELECT progress FROM stamp_cycles s WHERE s.account_id = a.id AND s.status = 'open'), 0)
              ELSE coalesce((SELECT sum(remaining) FROM benefit_lots b WHERE b.account_id = a.id), 0) END) AS divergent
          FROM loyalty_accounts a JOIN programs g ON g.id = a.program_id GROUP BY 1
        ) c ON c.program_id = p.id
        WHERE p.current_version IS NOT NULL ORDER BY p.published_at`;
      const balances = await tx.$queryRaw<(BenefitsReport['programs'][number]['balance'] & { programId: string })[]>`
        SELECT a.program_id AS "programId", sum(a.debt)::float8 AS debt,
          CASE WHEN min(p.type::text) = 'stamp' THEN sum(a.balance) ELSE coalesce(sum(l.available), 0) END::float8 AS available,
          coalesce(sum(l.pending), 0)::float8 AS pending, coalesce(sum(l.reserved), 0)::float8 AS reserved, coalesce(sum(l.overdue), 0)::float8 AS overdue
        FROM loyalty_accounts a JOIN programs p ON p.id = a.program_id
        LEFT JOIN (
          SELECT account_id, sum(reserved) AS reserved,
            sum(remaining - reserved) FILTER (WHERE available_at <= now() AND (expires_at IS NULL OR expires_at > now())) AS available,
            sum(remaining - reserved) FILTER (WHERE available_at > now()) AS pending, sum(remaining - reserved) FILTER (WHERE expires_at <= now()) AS overdue
          FROM benefit_lots WHERE remaining > 0 GROUP BY 1
        ) l ON l.account_id = a.id GROUP BY 1`;
      const [coupons] = await tx.$queryRaw<BenefitsReport['coupons'][]>`
        SELECT count(*) FILTER (WHERE u.status = 'reserved')::int AS reserved, count(*) FILTER (WHERE u.status = 'confirmed')::int AS confirmed,
          coalesce(sum(u.discount_cents) FILTER (WHERE u.status = 'confirmed'), 0)::float8 AS "discountCents"
        FROM coupon_usages u JOIN purchases p ON p.id = u.purchase_id WHERE u.created_at >= ${start} AND u.created_at < ${end} AND ${unit}`;
      return {
        coupons: coupons!,
        programs: programs.map((p) => {
          const { available, pending, reserved, overdue, debt } = balances.find((b) => b.programId === p.programId) ?? { available: 0, pending: 0, reserved: 0, overdue: 0, debt: 0 };
          return { ...p, balance: { available, pending, reserved, overdue, debt } };
        }),
      };
    });
  }

  @Staff('audit.read') @Doc('Trilha de auditoria', { query: pageQuery })
  @Get('audit')
  async audit(@Ctx() ctx: TenantCtx, @Query(new Zod(pageQuery)) q: z.output<typeof pageQuery>) {
    const { rows, names } = await this.db.tenant(ctx.tenantId, async (tx) => {
      const rows = await tx.audit_logs.findMany({ where: cursorFilter(q.cursor), orderBy: { id: 'desc' }, take: q.limit + 1 });
      // Só nomes de quem é ou foi da equipe desta empresa.
      const staff = await tx.memberships.findMany({ where: { staff_id: { in: rows.flatMap((r) => (r.actor_type === 'staff' && r.actor_id) || []) } }, select: { staff_id: true, staff: { select: { name: true } } } });
      return { rows, names: new Map(staff.map((m) => [m.staff_id, m.staff.name])) };
    });
    return page(rows, q.limit, (a) => ({ id: a.id, at: a.created_at.toISOString(), actorType: a.actor_type, actorId: a.actor_id, actorName: names.get(a.actor_id ?? '') ?? null, action: a.action, resource: a.resource, resourceId: a.resource_id, data: a.data }));
  }
}

@ApiTags('Saúde')
@Controller('health')
export class HealthController {
  private readonly redis: Redis | null;
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) env: Env) {
    this.redis = env.REDIS_URL ? new Redis(env.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false }) : null;
    this.redis?.on('error', () => {}); // a indisponibilidade aparece em /health/ready
  }
  onApplicationShutdown() {
    this.redis?.disconnect();
  }

  @Public() @Doc('Processo ativo')
  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Public() @Doc('Pronto para receber tráfego')
  @Get('ready')
  async ready() {
    const check = (p: Promise<unknown>) => p.then(() => 'ok', () => 'error');
    const checks = {
      database: await check(this.db.client.$queryRaw`SELECT 1`),
      ...(this.redis && { redis: await check(this.redis.ping()) }),
    };
    if (Object.values(checks).includes('error')) throw new ApiException(503, 'NOT_READY', 'Dependência indisponível.', checks);
    return { status: 'ok', checks };
  }
}
