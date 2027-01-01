/** Desempenho, retenção, indicações e exportações CSV. Fórmulas em docs/api/README.md. */
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  exportCreate, type ExportJob, type ItemsReport, overviewQuery, type PerformanceNumbers, type PerformanceReport, type ReferralReport, retentionQuery, type RetentionReport,
} from '@club/contracts';
import { Db, type export_jobs, Prisma, type Tx } from '@club/db';
import { runExport } from '@club/domain';
import type { Response } from 'express';
import type { z } from 'zod';
import { Ctx, Requires, Staff, type TenantCtx, WhileSuspended } from './access.ts';
import { ApiException, audit, dayWindow, Doc, forbidden, Id, iso, localDay, notFound, rateLimit, Zod } from './core.ts';
import { unitFilter } from './operations.ts';

@ApiTags('Relatórios')
@Controller('tenant/reports')
export class OperationalReportsController {
  constructor(@Inject(Db) private readonly db: Db) {}

  private async numbers(tx: Tx, from: Date, to: Date, unit: Prisma.Sql, wholeCompany: boolean): Promise<PerformanceNumbers> {
    const [row] = await tx.$queryRaw<PerformanceNumbers[]>`
      WITH sales AS (
        SELECT id, tenant_customer_id, confirmed_at, net_cents FROM purchases WHERE confirmed_at >= ${from} AND confirmed_at < ${to} AND ${unit}
      ), activity AS (
        -- Compra que também registrou visita conta uma vez.
        SELECT tenant_customer_id, occurred_at AS at FROM visits WHERE occurred_at >= ${from} AND occurred_at < ${to} AND purchase_id IS NULL AND cancelled_at IS NULL AND ${unit}
        UNION ALL SELECT tenant_customer_id, confirmed_at FROM sales
      ), per_customer AS (SELECT tenant_customer_id, count(*) AS n, max(at) AS last FROM activity GROUP BY 1)
      SELECT (SELECT count(*)::int FROM per_customer) AS "activeCustomers", (SELECT count(*)::int FROM activity) AS activities,
        (SELECT count(*)::int FROM per_customer WHERE n >= 2) AS "recurringCustomers", (SELECT count(*)::int FROM sales) AS purchases,
        (SELECT coalesce(sum(net_cents), 0)::float8 FROM sales) AS "salesCents",
        (SELECT coalesce(sum(r.cash_cents), 0)::float8 FROM refunds r JOIN (SELECT id AS pid FROM purchases WHERE ${unit}) p ON p.pid = r.purchase_id
          WHERE r.created_at >= ${from} AND r.created_at < ${to}) AS "refundsCents",
        (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY floor(extract(epoch FROM least(${to}, now()) - last) / 86400))::float8 FROM per_customer) AS "medianRecencyDays",
        g.grants, g.redeemed AS "grantsRedeemed"
      FROM (SELECT count(*)::int AS grants, count(*) FILTER (WHERE status = 'redeemed')::int AS redeemed FROM reward_grants
        WHERE granted_at >= ${from} AND granted_at < ${to} AND NOT (points_cost IS NOT NULL AND status = 'cancelled')) g`;
    return wholeCompany ? row! : { ...row!, grants: null, grantsRedeemed: null };
  }

  @Staff('report.read') @Doc('Frequência, recência, ticket, resgate e comparação entre unidades', { query: overviewQuery })
  @Get('performance')
  async performance(@Ctx() ctx: TenantCtx, @Query(new Zod(overviewQuery)) q: z.output<typeof overviewQuery>): Promise<PerformanceReport> {
    const unit = unitFilter(ctx, q.unitId);
    const wholeCompany = !q.unitId && ctx.allUnits;
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const { start, end } = await dayWindow(tx, q.from, q.to, ctx.timezone);
      const [p] = await tx.$queryRaw<{ previous: Date }[]>`SELECT (${q.from}::date - (${q.to}::date - ${q.from}::date + 1))::timestamp AT TIME ZONE ${ctx.timezone} AS previous`;
      const units = await tx.$queryRaw<PerformanceReport['units']>`
        SELECT u.id, u.name, count(DISTINCT a.customer)::int AS "activeCustomers", count(*) FILTER (WHERE a.kind = 'visit')::int AS visits, count(*) FILTER (WHERE a.kind = 'purchase')::int AS purchases,
          coalesce(sum(a.cents) FILTER (WHERE a.kind = 'purchase'), 0)::float8 AS "salesCents", coalesce(sum(a.cents) FILTER (WHERE a.kind = 'refund'), 0)::float8 AS "refundsCents",
          count(*) FILTER (WHERE a.kind = 'redemption')::int AS redemptions
        FROM (SELECT id AS unit_id, id, name FROM units) u LEFT JOIN (
          SELECT 'visit' AS kind, unit_id AS uid, tenant_customer_id AS customer, 0 AS cents FROM visits WHERE cancelled_at IS NULL AND occurred_at >= ${start} AND occurred_at < ${end}
          UNION ALL SELECT 'purchase', unit_id, tenant_customer_id, net_cents FROM purchases WHERE confirmed_at >= ${start} AND confirmed_at < ${end}
          UNION ALL SELECT 'refund', p.unit_id, NULL, r.cash_cents FROM refunds r JOIN purchases p ON p.id = r.purchase_id WHERE r.created_at >= ${start} AND r.created_at < ${end}
          UNION ALL SELECT 'redemption', unit_id, NULL, 0 FROM redemptions WHERE status = 'confirmed' AND closed_at >= ${start} AND closed_at < ${end}
        ) a ON a.uid = u.unit_id WHERE ${unit} GROUP BY u.id, u.name ORDER BY u.name`;
      const origins = await tx.$queryRaw<PerformanceReport['origins']>`
        SELECT i.name, count(*) FILTER (WHERE o.sale)::int AS purchases, coalesce(sum(o.cents) FILTER (WHERE o.sale), 0)::float8 AS "salesCents", coalesce(sum(o.cents) FILTER (WHERE NOT o.sale), 0)::float8 AS "refundsCents"
        FROM (
          SELECT source, true AS sale, net_cents AS cents FROM purchases WHERE confirmed_at >= ${start} AND confirmed_at < ${end} AND ${unit}
          UNION ALL SELECT p.source, false, r.cash_cents FROM refunds r JOIN (SELECT id AS pid, source FROM purchases WHERE ${unit}) p ON p.pid = r.purchase_id WHERE r.created_at >= ${start} AND r.created_at < ${end}
        ) o LEFT JOIN integrations i ON o.source = 'integration:' || i.id GROUP BY i.id, i.name ORDER BY 3 DESC`;
      return { origins, current: await this.numbers(tx, start!, end!, unit, wholeCompany), previous: await this.numbers(tx, p!.previous, start!, unit, wholeCompany), units };
    });
  }

  @Staff('report.read') @Doc('Serviços e produtos vendidos no período', { query: overviewQuery })
  @Get('items')
  async items(@Ctx() ctx: TenantCtx, @Query(new Zod(overviewQuery)) q: z.output<typeof overviewQuery>): Promise<ItemsReport> {
    const unit = unitFilter(ctx, q.unitId);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const { start, end } = await dayWindow(tx, q.from, q.to, ctx.timezone);
      const sold = Prisma.sql`(SELECT id, tenant_customer_id, gross_cents, status FROM purchases WHERE confirmed_at >= ${start} AND confirmed_at < ${end} AND status <> 'refunded' AND ${unit})`;
      // Junta pelo nome: "Corte" vindo do PDV e "corte" da lista são o mesmo item.
      const items = await tx.$queryRaw<ItemsReport['items']>`
        SELECT coalesce(max(c.name), min(i.name)) AS name, max(c.kind::text) AS kind, sum(i.quantity)::float8 AS quantity, count(DISTINCT s.id)::int AS purchases,
          count(DISTINCT s.tenant_customer_id)::int AS customers, sum(i.quantity * i.unit_cents)::float8 AS "grossCents"
        FROM ${sold} s JOIN purchase_items i ON i.purchase_id = s.id LEFT JOIN catalog_items c ON c.id = i.catalog_item_id
        GROUP BY lower(trim(coalesce(c.name, i.name))) ORDER BY 6 DESC, 3 DESC, 1 LIMIT 200`;
      const [rest] = await tx.$queryRaw<{ purchases: number; grossCents: number; partial: number }[]>`
        SELECT count(*) FILTER (WHERE NOT itemized)::int AS purchases, coalesce(sum(gross_cents) FILTER (WHERE NOT itemized), 0)::float8 AS "grossCents",
          count(*) FILTER (WHERE itemized AND status = 'partially_refunded')::int AS partial
        FROM (SELECT s.*, EXISTS (SELECT 1 FROM purchase_items i WHERE i.purchase_id = s.id) AS itemized FROM ${sold} s) x`;
      return { items, unitemized: { purchases: rest!.purchases, grossCents: rest!.grossCents }, partialRefunds: rest!.partial };
    });
  }

  @Staff('report.read') @Doc('Retenção por mês da primeira visita ou compra', { query: retentionQuery })
  @Get('retention')
  async retention(@Ctx() ctx: TenantCtx, @Query(new Zod(retentionQuery)) q: z.output<typeof retentionQuery>): Promise<RetentionReport> {
    const unit = unitFilter(ctx, q.unitId);
    const currentMonth = localDay(new Date(), ctx.timezone).slice(0, 7);
    const index = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
    const label = (n: number) => `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
    const now = index(currentMonth);
    const rows = await this.db.tenant(ctx.tenantId, (tx) => tx.$queryRaw<{ cohort: string; month: string; customers: number }[]>`
      WITH activity AS (
        SELECT DISTINCT tenant_customer_id AS customer, to_char(at AT TIME ZONE ${ctx.timezone}, 'YYYY-MM') AS month FROM (
          SELECT tenant_customer_id, occurred_at AS at FROM visits WHERE purchase_id IS NULL AND cancelled_at IS NULL AND ${unit}
          UNION ALL SELECT tenant_customer_id, confirmed_at FROM purchases WHERE confirmed_at IS NOT NULL AND status <> 'refunded' AND ${unit}
        ) a
      ), cohorts AS (SELECT customer, min(month) AS cohort FROM activity GROUP BY 1)
      SELECT c.cohort, a.month, count(*)::int AS customers FROM cohorts c JOIN activity a USING (customer)
      WHERE c.cohort >= ${label(now - q.months + 1)} GROUP BY 1, 2`);
    const find = (cohort: string, month: string) => rows.find((r) => r.cohort === cohort && r.month === month)?.customers ?? 0;
    return {
      currentMonth,
      cohorts: Array.from({ length: q.months }, (_, i) => now - q.months + 1 + i).map((start) => {
        const month = label(start);
        return { month, size: find(month, month), active: Array.from({ length: q.months - 1 }, (_, n) => (start + n + 1 > now ? null : find(month, label(start + n + 1)))) };
      }),
    };
  }

  @Staff('report.read') @Doc('Conversão e custo das indicações', { query: overviewQuery })
  @Get('referrals')
  async referrals(@Ctx() ctx: TenantCtx, @Query(new Zod(overviewQuery)) q: z.output<typeof overviewQuery>): Promise<ReferralReport> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const { start, end } = await dayWindow(tx, q.from, q.to, ctx.timezone);
      const [funnel] = await tx.$queryRaw<Omit<ReferralReport, 'cost' | 'top'>[]>`
        SELECT count(*)::int AS opened, count(associated_at)::int AS associated, count(qualified_at)::int AS qualified, count(rewarded_at)::int AS rewarded,
          count(*) FILTER (WHERE status = 'rejected')::int AS rejected, count(*) FILTER (WHERE status = 'reversed')::int AS reversed
        FROM referrals WHERE created_at >= ${start} AND created_at < ${end}`;
      const [cost] = await tx.$queryRaw<ReferralReport['cost'][]>`
        WITH paid AS (SELECT id, kind, amount FROM referral_rewards WHERE status IN ('issued', 'kept') AND created_at >= ${start} AND created_at < ${end})
        SELECT coalesce(sum(amount) FILTER (WHERE kind = 'stamps'), 0)::float8 AS stamps, coalesce(sum(amount) FILTER (WHERE kind = 'points'), 0)::float8 AS points,
          coalesce(sum(amount) FILTER (WHERE kind = 'cashback'), 0)::float8 AS "cashbackCents", count(*) FILTER (WHERE kind = 'coupon')::int AS coupons, count(*) FILTER (WHERE kind = 'reward')::int AS rewards,
          (SELECT coalesce(sum(u.discount_cents), 0)::float8 FROM coupon_usages u JOIN coupons c ON c.id = u.coupon_id JOIN paid r ON r.id = c.referral_reward_id WHERE u.status = 'confirmed') AS "couponDiscountCents"
        FROM paid`;
      const top = await tx.$queryRaw<ReferralReport['top']>`
        SELECT c.id, c.name, count(*)::int AS rewarded FROM referrals f JOIN tenant_customers c ON c.id = f.referrer_id
        WHERE f.status = 'rewarded' AND f.created_at >= ${start} AND f.created_at < ${end} GROUP BY c.id, c.name ORDER BY 3 DESC, 2 LIMIT 10`;
      // Quem só vê relatórios recebe números, não nomes.
      return { ...funnel!, cost: cost!, top: ctx.permissions.has('customer.read') ? top : [] };
    });
  }
}

const toJob = (j: export_jobs): ExportJob => ({
  id: j.id, kind: j.kind as ExportJob['kind'], status: j.status === 'ready' && j.expires_at! <= new Date() ? 'expired' : j.status, rows: j.rows, error: j.error,
  createdAt: j.created_at.toISOString(), expiresAt: iso(j.expires_at),
});
const listed = { content: true } as const;

@ApiTags('Exportações')
@Controller('tenant/exports')
export class ExportsController {
  constructor(@Inject(Db) private readonly db: Db) {}

  /** Cadastro completo exige a mesma permissão que ver telefone e e-mail sem máscara. */
  private allow(ctx: TenantCtx, kind: string) {
    if (!ctx.permissions.has(kind === 'customers' ? 'customer.manage' : 'report.read')) throw forbidden();
  }

  @Requires('exports')
  @WhileSuspended()
  @Staff() @Doc('Pedir uma exportação CSV. O arquivo fica disponível por 24 horas, só para quem pediu.', { body: exportCreate })
  @Post() @HttpCode(202)
  async create(@Ctx() ctx: TenantCtx, @Body(new Zod(exportCreate)) body: z.output<typeof exportCreate>) {
    this.allow(ctx, body.kind);
    await rateLimit(this.db, 'export', ctx.staffId, 10, 3600);
    const job = await this.db.tenant(ctx.tenantId, async (tx) => {
      if (body.kind === 'customers' && body.segmentId && !(await tx.segments.findUnique({ where: { id: body.segmentId } }))) throw notFound('Segmento');
      const created = await tx.export_jobs.create({
        data: { tenant_id: ctx.tenantId, requested_by: ctx.staffId, kind: body.kind, params: { ...body, units: ctx.allUnits ? null : ctx.unitIds } }, omit: listed,
      });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'export.requested', resource: 'export_jobs', resourceId: created.id, data: { ...body } });
      return created;
    });
    // Fora da requisição. Se este processo cair no meio, o worker retoma.
    void runExport(this.db, ctx.tenantId, job.id).catch(() => {});
    return toJob({ ...job, content: null });
  }

  @Staff() @Doc('Exportações pedidas por mim')
  @Get()
  async list(@Ctx() ctx: TenantCtx) {
    const jobs = await this.db.tenant(ctx.tenantId, (tx) => tx.export_jobs.findMany({ where: { requested_by: ctx.staffId }, orderBy: { created_at: 'desc' }, take: 20, omit: listed }));
    return jobs.map((j) => toJob({ ...j, content: null }));
  }

  @Staff() @Doc('Baixar o arquivo')
  @Get(':id/download')
  async download(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Res() res: Response) {
    const job = await this.db.tenant(ctx.tenantId, async (tx) => {
      const found = await tx.export_jobs.findFirst({ where: { id, requested_by: ctx.staffId } });
      if (!found) throw notFound('Exportação');
      this.allow(ctx, found.kind);
      if (found.status === 'expired' || (found.expires_at && found.expires_at <= new Date())) throw new ApiException(410, 'EXPORT_EXPIRED', 'Este arquivo venceu. Peça outra exportação.');
      if (!found.content) throw new ApiException(409, 'EXPORT_NOT_READY', 'O arquivo ainda não está pronto.');
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'export.downloaded', resource: 'export_jobs', resourceId: id });
      return found;
    });
    const names: Record<string, string> = { customers: 'clientes', purchases: 'compras', referrals: 'indicacoes' };
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${names[job.kind]}-${localDay(job.created_at, ctx.timezone)}.csv"`);
    res.send(Buffer.from(job.content!));
  }
}
