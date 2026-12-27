/** Campanhas de cupom, códigos, validação e reserva de uso. */
import { Body, Controller, Get, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  calculateDiscount, type Coupon, type CouponCode, couponCreate, couponIssue, type CouponRules, couponStatus, couponUpdate, type CustomerCoupon,
  describeCoupon, formatCents, inScope, normalizeCoupon, pageQuery, summarizeCoupon,
} from '@club/contracts';
import { type coupon_campaigns, Db, type Tx } from '@club/db';
import { inSegment } from '@club/domain';
import type { z } from 'zod';
import { Ctx, Requires, IdempotencyKey, Staff, type TenantCtx, requireFeature } from './access.ts';
import { ApiException, audit, conflict, cursorFilter, dayWindow, Doc, Id, idempotent, invalid, localDay, notFound, page, shortCode, validateUnits, Zod } from './core.ts';

export const couponRulesOf = (c: { rules: unknown }) => c.rules as CouponRules;
const invalidCoupon = () => new ApiException(422, 'COUPON_INVALID', 'Este cupom não é válido.', { couponCode: 'Código inválido, encerrado ou de outro cliente' });
const LIVE_USAGE = { in: ['reserved' as const, 'confirmed' as const] };

/**
 * Trava campanha e código, confere todas as regras e devolve o desconto. A mesma mensagem cobre código inexistente,
 * de outro cliente ou fora de vigência, para não ajudar quem tenta adivinhar códigos.
 */
export async function validateCoupon(tx: Tx, input: { code: string; customerId: string; unitId: string; eligibleCents: number; timezone: string }) {
  const found = await tx.coupons.findFirst({ where: { code: normalizeCoupon(input.code) } });
  if (!found) throw invalidCoupon();
  await tx.$queryRaw`SELECT id FROM coupon_campaigns WHERE id = ${found.campaign_id}::uuid FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM coupons WHERE id = ${found.id}::uuid FOR UPDATE`;
  const coupon = await tx.coupons.findUniqueOrThrow({ where: { id: found.id }, include: { campaign: true } });
  const { campaign } = coupon;
  const now = new Date();
  if (coupon.status !== 'active' || campaign.status !== 'active' || (coupon.tenant_customer_id && coupon.tenant_customer_id !== input.customerId)
    || (campaign.starts_at && campaign.starts_at > now) || (campaign.ends_at && campaign.ends_at <= now)) throw invalidCoupon();
  const rules = couponRulesOf(campaign);
  if (rules.segmentId && !(await inSegment(tx, rules.segmentId, input.customerId, input.timezone))) throw conflict('COUPON_SEGMENT', 'Este cupom é exclusivo de outro grupo de clientes.');
  if (!inScope(rules.units, input.unitId)) throw conflict('UNIT_NOT_ELIGIBLE', 'Este cupom não vale nesta unidade.');
  if ((campaign.max_uses !== null && campaign.uses >= campaign.max_uses) || (coupon.max_uses !== null && coupon.uses >= coupon.max_uses)) {
    throw conflict('COUPON_EXHAUSTED', 'Este cupom já atingiu o limite de usos.');
  }
  if (rules.maxPerCustomer) {
    const used = await tx.coupon_usages.count({ where: { campaign_id: campaign.id, tenant_customer_id: input.customerId, status: LIVE_USAGE } });
    if (used >= rules.maxPerCustomer) throw conflict('COUPON_CUSTOMER_LIMIT', 'O cliente já usou este cupom o máximo de vezes permitido.');
  }
  if (input.eligibleCents < rules.minPurchaseCents) {
    throw conflict('COUPON_MIN_PURCHASE', `Este cupom exige compra mínima de ${formatCents(rules.minPurchaseCents)} em itens elegíveis.`);
  }
  const discount = calculateDiscount(rules, input.eligibleCents);
  if (rules.kind.startsWith('discount') && !discount) throw conflict('COUPON_NOT_APPLICABLE', 'Este cupom não gera desconto nesta compra.');
  return { coupon, campaign, rules, discount };
}

/** Cupons que o cliente pode usar agora: públicos divulgados e os emitidos para ele. */
export async function customerCoupons(tx: Tx, customerId: string, timezone: string): Promise<CustomerCoupon[]> {
  const now = new Date();
  const rows = await tx.coupons.findMany({
    where: {
      status: 'active', OR: [{ tenant_customer_id: customerId }, { tenant_customer_id: null, campaign: { mode: 'public' } }],
      campaign: { status: 'active', AND: [{ OR: [{ starts_at: null }, { starts_at: { lte: now } }] }, { OR: [{ ends_at: null }, { ends_at: { gt: now } }] }] },
    },
    include: { campaign: true }, orderBy: { created_at: 'desc' }, take: 100,
  });
  const used = await tx.coupon_usages.groupBy({ by: ['campaign_id'], where: { tenant_customer_id: customerId, status: LIVE_USAGE }, _count: true });
  const segments = new Set<string>();
  for (const id of new Set(rows.flatMap((r) => couponRulesOf(r.campaign).segmentId ?? []))) if (await inSegment(tx, id, customerId, timezone)) segments.add(id);
  return rows.filter(({ campaign, ...c }) => {
    const rules = couponRulesOf(campaign);
    const mine = used.find((u) => u.campaign_id === campaign.id)?._count ?? 0;
    return (!rules.segmentId || segments.has(rules.segmentId)) && (campaign.mode === 'individual' || rules.showInPortal) && (rules.maxPerCustomer === null || mine < rules.maxPerCustomer)
      && (campaign.max_uses === null || campaign.uses < campaign.max_uses) && (c.max_uses === null || c.uses < c.max_uses);
  }).map(({ campaign, ...c }) => {
    const rules = couponRulesOf(campaign);
    return {
      id: c.id, name: campaign.name, code: c.code, description: describeCoupon(rules), terms: rules.terms, summary: summarizeCoupon(rules),
      endsOn: campaign.ends_at && localDay(new Date(campaign.ends_at.getTime() - 1), timezone),
    };
  });
}

@ApiTags('Cupons')
@Controller('tenant/coupons')
export class CouponsController {
  constructor(@Inject(Db) private readonly db: Db) {}

  private async load(tx: Tx, ctx: TenantCtx, id?: string): Promise<Coupon[]> {
    const rows = await tx.coupon_campaigns.findMany({ where: id ? { id } : {}, orderBy: { created_at: 'desc' }, include: { _count: { select: { coupons: true } } }, take: 200 });
    const ids = rows.map((c) => c.id);
    const usage = await tx.coupon_usages.groupBy({ by: ['campaign_id'], where: { campaign_id: { in: ids }, status: 'confirmed' }, _count: true, _sum: { discount_cents: true } });
    const codes = await tx.coupons.findMany({ where: { campaign_id: { in: rows.filter((c) => c.mode === 'public').map((c) => c.id) } } });
    const now = new Date();
    const status = (c: coupon_campaigns): Coupon['status'] => {
      if (c.status !== 'ended' && c.ends_at && c.ends_at <= now) return 'expired';
      return c.status === 'active' && c.starts_at && c.starts_at > now ? 'scheduled' : c.status;
    };
    return rows.map((c) => {
      const rules = couponRulesOf(c);
      const confirmed = usage.find((u) => u.campaign_id === c.id);
      return {
        id: c.id, name: c.name, mode: c.mode, status: status(c), version: c.version, code: codes.find((k) => k.campaign_id === c.id)?.code ?? null,
        rules, description: describeCoupon(rules), summary: summarizeCoupon(rules),
        startsOn: c.starts_at && localDay(c.starts_at, ctx.timezone), endsOn: c.ends_at && localDay(new Date(c.ends_at.getTime() - 1), ctx.timezone),
        maxUses: c.max_uses, uses: c.uses, confirmed: confirmed?._count ?? 0, discountCents: Number(confirmed?._sum.discount_cents ?? 0), codes: c._count.coupons,
      };
    });
  }

  /** Trava a campanha: edição e reserva de uso não se cruzam. */
  private async lock(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM coupon_campaigns WHERE id = ${id}::uuid FOR UPDATE`;
    const campaign = await tx.coupon_campaigns.findUnique({ where: { id } });
    if (!campaign) throw notFound('Cupom');
    return campaign;
  }

  private async fields(tx: Tx, ctx: TenantCtx, body: z.output<typeof couponUpdate>) {
    await validateUnits(tx, 'rules.units', body.rules.units);
    if (body.rules.segmentId && (await tx.segments.findUnique({ where: { id: body.rules.segmentId } }))?.status !== 'active') throw invalid('rules.segmentId', 'Escolha um segmento ativo');
    const { start, end } = await dayWindow(tx, body.startsOn, body.endsOn, ctx.timezone);
    return { name: body.name, rules: body.rules, starts_at: start, ends_at: end, max_uses: body.maxUses };
  }

  @Staff() @Doc('Campanhas de cupom')
  @Get()
  list(@Ctx() ctx: TenantCtx) {
    return this.db.tenant(ctx.tenantId, (tx) => this.load(tx, ctx));
  }

  @Requires('coupons')
  @Staff('campaign.manage') @Doc('Criar campanha em rascunho', { body: couponCreate })
  @Post()
  async create(@Ctx() ctx: TenantCtx, @Body(new Zod(couponCreate)) body: z.output<typeof couponCreate>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const campaign = await tx.coupon_campaigns.create({ data: { tenant_id: ctx.tenantId, mode: body.mode, ...(await this.fields(tx, ctx, body)) } });
      if (body.code) {
        const { count } = await tx.coupons.createMany({ data: { tenant_id: ctx.tenantId, campaign_id: campaign.id, code: body.code }, skipDuplicates: true });
        if (!count) throw invalid('code', 'Este código já foi usado. Escolha outro.');
      }
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'coupon.created', resource: 'coupon_campaigns', resourceId: campaign.id });
      return (await this.load(tx, ctx, campaign.id))[0];
    });
  }

  @Staff('campaign.manage') @Doc('Alterar campanha. Usos já reservados mantêm a regra com que foram feitos.', { body: couponUpdate })
  @Patch(':id')
  async update(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(couponUpdate)) body: z.output<typeof couponUpdate>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const campaign = await this.lock(tx, id);
      if (campaign.status === 'ended') throw conflict('COUPON_ENDED', 'Uma campanha encerrada não pode ser alterada.');
      if (body.maxUses !== null && body.maxUses < campaign.uses) throw invalid('maxUses', `Já houve ${campaign.uses} usos`);
      const saved = await tx.coupon_campaigns.update({ where: { id }, data: { ...(await this.fields(tx, ctx, body)), version: { increment: 1 } } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'coupon.updated', resource: 'coupon_campaigns', resourceId: id, data: { version: saved.version, rules: body.rules } });
      return (await this.load(tx, ctx, id))[0];
    });
  }

  @Staff('campaign.manage') @Doc('Ativar, pausar ou encerrar', { body: couponStatus })
  @Patch(':id/status')
  async status(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(couponStatus)) { status }: z.output<typeof couponStatus>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const campaign = await this.lock(tx, id);
      if (campaign.status === 'ended') throw conflict('COUPON_ENDED', 'Uma campanha encerrada não volta a funcionar. Crie outra.');
      if (status === 'paused' && campaign.status === 'draft') throw conflict('COUPON_DRAFT', 'Ative a campanha antes de pausar.');
      if (status === 'active') requireFeature(ctx, 'coupons');
      await tx.coupon_campaigns.update({ where: { id }, data: { status } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: `coupon.${status}`, resource: 'coupon_campaigns', resourceId: id });
      return (await this.load(tx, ctx, id))[0];
    });
  }

  @Requires('coupons')
  @Staff('campaign.manage') @Doc('Gerar códigos de uso único, avulsos ou para um cliente', { body: couponIssue, idempotent: true })
  @Post(':id/codes')
  async issue(@Ctx() ctx: TenantCtx, @IdempotencyKey() key: string, @Param('id', Id) id: string, @Body(new Zod(couponIssue)) body: z.output<typeof couponIssue>) {
    return this.db.tenant(ctx.tenantId, (tx) => idempotent(tx, ctx.tenantId, ctx.actor, 'coupon-codes', key, { id, ...body }, async () => {
      const campaign = await this.lock(tx, id);
      if (campaign.mode !== 'individual') throw conflict('COUPON_PUBLIC', 'Campanha pública usa um código só.');
      if (campaign.status === 'ended') throw conflict('COUPON_ENDED', 'Esta campanha foi encerrada.');
      if (body.customerId && (await tx.tenant_customers.findUnique({ where: { id: body.customerId } }))?.status !== 'active') throw notFound('Cliente');
      const rows = await tx.coupons.createManyAndReturn({
        data: Array.from({ length: body.quantity }, () => ({
          tenant_id: ctx.tenantId, campaign_id: id, code: shortCode(10), max_uses: 1, tenant_customer_id: body.customerId ?? null,
        })),
      });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'coupon.codes_issued', resource: 'coupon_campaigns', resourceId: id, data: { quantity: rows.length, customerId: body.customerId ?? null } });
      return { codes: rows.map((c) => c.code) };
    }));
  }

  @Staff('campaign.manage') @Doc('Códigos de uma campanha', { query: pageQuery })
  @Get(':id/codes')
  async codes(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Query(new Zod(pageQuery)) q: z.output<typeof pageQuery>) {
    const rows = await this.db.tenant(ctx.tenantId, (tx) => tx.coupons.findMany({
      where: { campaign_id: id, ...cursorFilter(q.cursor) }, include: { customer: true }, orderBy: { id: 'desc' }, take: q.limit + 1,
    }));
    return page(rows, q.limit, (c): CouponCode => ({
      id: c.id, code: c.code, status: c.status, used: c.max_uses !== null && c.uses >= c.max_uses,
      customer: c.customer && { id: c.customer.id, name: c.customer.name }, createdAt: c.created_at.toISOString(),
    }));
  }
}
