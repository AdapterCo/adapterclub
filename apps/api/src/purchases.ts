/**
 * Compras e estornos. A compra nasce aberta, segurando cupom e cashback, e só gera benefício ao ser confirmada.
 * Ordem de cálculo: valor elegível, menos cupom, menos cashback. Fórmulas em docs/api/README.md.
 */
import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  calculateEarning, type CashbackRules, describeCoupon, type Earning, formatCents, inScope, type Page, type PurchaseConfirmed, purchaseConfirm, purchaseCreate,
  purchaseQuery, type PurchaseView, refundCreate, refundedShare, type RefundResult, type ValueType,
} from '@club/contracts';
import { Db, type loyalty_accounts, type Prisma, type purchases, type tenant_customers, type Tx } from '@club/db';
import {
  accruesAt, closeOpenPurchase, consumeCredit, credit, expireLots, isValue, issuedToday, type LiveVersion, liveVersions, lockAccount, releaseCoupon, releaseStale,
  reserveCredit, openReferral, qualifyReferral, referralOfEvent, refundReferral, restoreCredit, reverseEarning, reverseStamps, STACKING_SKIPPED, stackingGate, stampVisit, valueRulesOf,
} from '@club/domain';
import type { z } from 'zod';
import { assertUnit, Ctx, IdempotencyKey, Staff, type TenantCtx } from './access.ts';
import { AttendanceService, RESERVATION_MINUTES } from './attendance.ts';
import { couponRulesOf, validateCoupon } from './coupons.ts';
import { audit, conflict, cursorFilter, Doc, emit, forbidden, Id, idempotent, invalid, iso, notFound, page, rateLimit, Zod } from './core.ts';

const DAY = 86_400_000;
/** Sistema que registrou a operação. A dupla origem e identificador é única por empresa. */
export type Origin = { source: string; externalId: string };
const include = { customer: true, unit: true, items: true, refunds: { orderBy: { created_at: 'asc' as const } }, usages: { include: { coupon: true, campaign: true } } } satisfies Prisma.purchasesInclude;
type FullPurchase = Prisma.purchasesGetPayload<{ include: typeof include }>;
type PurchaseLot = Prisma.benefit_lotsGetPayload<{ include: { account: { include: { program: true } } } }>;

/** Versão atual das regras, mesmo com o programa pausado: saldo conquistado continua utilizável. */
export async function currentRules(tx: Tx, programId: string, type: ValueType) {
  const program = await tx.programs.findUnique({ where: { id: programId }, include: { versions: { where: { published_at: { not: null } } } } });
  const version = program?.versions.find((v) => v.version === program.current_version);
  if (!program || !version || program.type !== type) throw notFound('Programa');
  return { program, version, rules: valueRulesOf(version) };
}

@Injectable()
export class PurchasesService {
  constructor(@Inject(Db) private readonly db: Db, @Inject(AttendanceService) private readonly attendance: AttendanceService) {}

  /** Benefício previsto da compra em um programa, com o motivo quando não há. */
  private async earning(tx: Tx, live: LiveVersion, p: purchases, customer: tenant_customers, account: loyalty_accounts | null, timezone: string): Promise<Earning> {
    const rules = valueRulesOf(live);
    const result: Earning = { programId: live.program_id, type: live.program.type as ValueType, name: live.program.name, amount: 0, pendingUntil: null, skipped: null };
    const skip = (skipped: string) => ({ ...result, skipped });
    const now = new Date();
    if (now.getTime() - customer.joined_at.getTime() < rules.minMembershipDays * DAY) return skip('Cliente ainda não completou o tempo mínimo de cadastro.');
    const paidWithCredit = 'earnOnCredit' in rules && rules.earnOnCredit ? 0 : Number(p.credit_cents);
    const base = Number(p.eligible_cents) - Number(p.discount_cents) - paidWithCredit;
    if (base < rules.minPurchaseCents) return skip(`Exige ao menos ${formatCents(rules.minPurchaseCents)} em itens elegíveis pagos.`);
    const [day] = await tx.$queryRaw<{ weekday: number }[]>`SELECT extract(dow FROM now() AT TIME ZONE ${timezone})::int AS weekday`;
    let amount = calculateEarning(rules, base, day!.weekday);
    if (amount && rules.maxPerDay !== null) {
      amount = Math.min(amount, rules.maxPerDay - (account ? await issuedToday(tx, account.id, timezone) : 0));
      if (amount <= 0) return skip('Limite por dia atingido.');
    }
    if (!amount) return skip('O valor pago em itens elegíveis não gera benefício.');
    return { ...result, amount, pendingUntil: rules.holdDays ? new Date(now.getTime() + rules.holdDays * DAY).toISOString() : null };
  }

  private noEarnings = (usage: { rules_snapshot: unknown } | undefined) => usage !== undefined && !couponRulesOf({ rules: usage.rules_snapshot }).earnsBenefits;

  private async view(tx: Tx, id: string, timezone: string): Promise<PurchaseView> {
    const [view] = await this.views(tx, [id], timezone);
    if (!view) throw notFound('Compra');
    return view;
  }

  /** Várias compras com poucas consultas. Só a compra em atendimento, que é rara, calcula a previsão uma a uma. */
  private async views(tx: Tx, ids: string[], timezone: string): Promise<PurchaseView[]> {
    const found = await tx.purchases.findMany({ where: { id: { in: ids } }, include, orderBy: { id: 'desc' } });
    const closed = found.filter((p) => p.status !== 'open' && p.confirmed_at).map((p) => p.id);
    const lots = closed.length ? await tx.benefit_lots.findMany({ where: { purchase_id: { in: closed } }, include: { account: { include: { program: true } } }, orderBy: { id: 'asc' } }) : [];
    const views: PurchaseView[] = [];
    for (const p of found) views.push(await this.toView(tx, p, lots.filter((l) => l.purchase_id === p.id), timezone));
    return views;
  }

  private async toView(tx: Tx, p: FullPurchase, lots: PurchaseLot[], timezone: string): Promise<PurchaseView> {
    const usage = p.usages[0];
    let earnings: Earning[] = [];
    if (p.status === 'open' && !this.noEarnings(usage)) {
      const allow = stackingGate();
      for (const live of await liveVersions(tx, p.register_visit ? ['stamp', 'points', 'cashback'] : ['points', 'cashback'])) {
        if (!accruesAt(live, p.unit_id)) continue;
        const allowed = allow(valueRulesOf(live));
        if (!isValue(live.program.type)) continue;
        const account = await tx.loyalty_accounts.findFirst({ where: { program_id: live.program_id, tenant_customer_id: p.tenant_customer_id } });
        const e = await this.earning(tx, live, p, p.customer, account, timezone);
        earnings.push(allowed ? e : { ...e, amount: 0, pendingUntil: null, skipped: STACKING_SKIPPED });
      }
    } else if (p.confirmed_at) {
      const now = new Date();
      earnings = lots.map((l) => ({
        programId: l.account.program_id, type: l.account.program.type as ValueType, name: l.account.program.name, amount: Number(l.granted),
        pendingUntil: l.available_at > now ? l.available_at.toISOString() : null, skipped: null,
      }));
    }
    const total = Number(p.gross_cents - p.discount_cents);
    const requiresCode = p.status === 'open' && p.credit_cents > 0n && (await currentRules(tx, p.cashback_program_id!, 'cashback')).rules.requireCustomerCode;
    return {
      // Aberta e vencida: o worker ainda vai liberar as reservas.
      id: p.id, status: p.status === 'open' && p.expires_at <= new Date() ? 'expired' : p.status, customer: { id: p.customer.id, name: p.customer.name }, unit: { id: p.unit.id, name: p.unit.name },
      grossCents: Number(p.gross_cents), eligibleCents: Number(p.eligible_cents), discountCents: Number(p.discount_cents), creditCents: Number(p.credit_cents),
      netCents: Number(p.net_cents), refundedCents: Number(p.refunded_cents),
      refundableCents: p.status === 'confirmed' || p.status === 'partially_refunded' ? total - Number(p.refunded_cents) : 0,
      coupon: usage ? { name: usage.campaign.name, code: usage.coupon.code, description: describeCoupon(couponRulesOf({ rules: usage.rules_snapshot })) } : null,
      registerVisit: p.register_visit, requiresCode, createdAt: p.created_at.toISOString(), confirmedAt: iso(p.confirmed_at), expiresAt: p.expires_at.toISOString(),
      items: p.items.map((i) => ({ name: i.name, quantity: i.quantity, unitCents: Number(i.unit_cents), eligible: i.eligible })), earnings,
      refunds: p.refunds.map((r) => ({
        id: r.id, amountCents: Number(r.amount_cents), creditCents: Number(r.credit_cents), cashCents: Number(r.cash_cents), reason: r.reason, at: r.created_at.toISOString(),
      })),
    };
  }

  async create(ctx: TenantCtx, key: string, body: z.output<typeof purchaseCreate>): Promise<PurchaseView> {
    if ((body.couponCode || body.cashback) && !ctx.permissions.has('reward.redeem')) throw forbidden('Você não tem permissão para usar cupom ou cashback.');
    if (body.couponCode) await rateLimit(this.db, 'coupon', ctx.staffId, 60, 600);
    return this.db.tenant(ctx.tenantId, (tx) => idempotent(tx, ctx.tenantId, ctx.actor, 'purchase', key, body, () => this.createIn(tx, ctx, body)));
  }

  /** Item da lista: nome e elegibilidade valem os do cadastro, não os enviados. Preço diferente fica na auditoria. */
  private async resolveItems(tx: Tx, sent: z.output<typeof purchaseCreate>['items']) {
    const ids = [...new Set(sent?.flatMap((i) => i.catalogItemId ?? []))];
    const known = ids.length ? await tx.catalog_items.findMany({ where: { id: { in: ids } } }) : [];
    const repriced: { item: string; fromCents: number; toCents: number }[] = [];
    const items = sent?.map((i, n) => {
      if (!i.catalogItemId) return i;
      const item = known.find((k) => k.id === i.catalogItemId);
      if (item?.status !== 'active') throw invalid(`items.${n}`, 'Este item não está mais na lista. Atualize a página.');
      if (Number(item.price_cents) !== i.unitCents) repriced.push({ item: item.id, fromCents: Number(item.price_cents), toCents: i.unitCents });
      return { ...i, name: item.name, eligible: item.eligible };
    });
    return { items, repriced };
  }

  /** Parte transacional, também usada pelas integrações. */
  async createIn(tx: Tx, ctx: TenantCtx, body: z.output<typeof purchaseCreate>, origin?: Origin): Promise<PurchaseView> {
    await this.attendance.activeUnit(tx, ctx, body.unitId);
    const customer = await this.attendance.activeCustomer(tx, body.customerId);
    if (body.couponCode || body.cashback) this.attendance.requireConfirmed(customer);
    await releaseStale(tx, customer.id);

    const { items, repriced } = await this.resolveItems(tx, body.items);
    const total = (eligible: boolean) => items!.filter((i) => i.eligible || !eligible).reduce((n, i) => n + i.quantity * i.unitCents, 0);
    const gross = items ? total(false) : body.grossCents!;
    const eligible = items ? total(true) : gross - body.ineligibleCents;
    const coupon = body.couponCode ? await validateCoupon(tx, { code: body.couponCode, customerId: customer.id, unitId: body.unitId, eligibleCents: eligible, timezone: ctx.timezone }) : null;
    const discount = coupon?.discount ?? 0;
    let expires = new Date(Date.now() + RESERVATION_MINUTES * 60_000);
    const sooner = (d: Date | null) => {
      if (d && d < expires) expires = d;
    };
    sooner(coupon?.campaign.ends_at ?? null);

    let account: loyalty_accounts | null = null;
    if (body.cashback) {
      if (coupon && !coupon.rules.allowCashback) throw conflict('COUPON_NOT_COMBINABLE', 'Este cupom não pode ser usado junto com cashback.');
      const { version, rules } = await currentRules(tx, body.cashback.programId, 'cashback');
      if (!inScope(rules.redemptionUnits, body.unitId)) throw conflict('UNIT_NOT_ELIGIBLE', 'O cashback não pode ser usado nesta unidade.');
      if (body.cashback.amountCents < rules.minRedeem) throw invalid('cashback.amountCents', `O uso mínimo é ${formatCents(rules.minRedeem)}`);
      const limit = Math.floor(((eligible - discount) * (rules as CashbackRules).maxUseBps) / 10_000);
      if (body.cashback.amountCents > limit) throw invalid('cashback.amountCents', `Nesta compra, use até ${formatCents(limit)}`);
      account = await lockAccount(tx, ctx.tenantId, body.cashback.programId, customer.id);
      await expireLots(tx, account, version.version);
    }

    const used = body.cashback?.amountCents ?? 0;
    const purchase = await tx.purchases.create({
      data: {
        tenant_id: ctx.tenantId, unit_id: body.unitId, tenant_customer_id: customer.id, gross_cents: gross, eligible_cents: eligible, discount_cents: discount,
        credit_cents: used, net_cents: gross - discount - used, cashback_program_id: body.cashback?.programId ?? null, register_visit: body.registerVisit,
        created_by: ctx.staffId, expires_at: expires, ...(origin && { source: origin.source, external_id: origin.externalId }),
      },
    });
    if (items) {
      await tx.purchase_items.createMany({
        data: items.map((i) => ({
          tenant_id: ctx.tenantId, purchase_id: purchase.id, reference: i.reference ?? null, name: i.name, quantity: i.quantity, unit_cents: i.unitCents, eligible: i.eligible, catalog_item_id: i.catalogItemId ?? null,
        })),
      });
    }
    if (coupon) {
      await tx.coupon_usages.create({
        data: {
          tenant_id: ctx.tenantId, campaign_id: coupon.campaign.id, coupon_id: coupon.coupon.id, tenant_customer_id: customer.id, purchase_id: purchase.id,
          discount_cents: discount, campaign_version: coupon.campaign.version, rules_snapshot: coupon.rules,
        },
      });
      await tx.coupon_campaigns.update({ where: { id: coupon.campaign.id }, data: { uses: { increment: 1 } } });
      await tx.coupons.update({ where: { id: coupon.coupon.id }, data: { uses: { increment: 1 } } });
    }
    if (account) {
      sooner(await reserveCredit(tx, account, used, { purchase_id: purchase.id }));
      await tx.purchases.update({ where: { id: purchase.id }, data: { expires_at: expires } });
    }
    await audit(tx, ctx.actor, {
      tenantId: ctx.tenantId, action: 'purchase.opened', resource: 'purchases', resourceId: purchase.id,
      data: { customerId: customer.id, unitId: body.unitId, grossCents: gross, discountCents: discount, creditCents: used, ...(repriced.length && { repriced }) },
    });
    return this.view(tx, purchase.id, ctx.timezone);
  }

  /** Trava o cliente e devolve a compra atual, conferindo a unidade do operador. */
  private async lock(tx: Tx, ctx: TenantCtx, id: string) {
    const found = await tx.purchases.findUnique({ where: { id } });
    if (!found) throw notFound('Compra');
    assertUnit(ctx, found.unit_id);
    const customer = await this.attendance.lockedCustomer(tx, found.tenant_customer_id);
    return { customer, purchase: await tx.purchases.findUniqueOrThrow({ where: { id } }) };
  }

  confirm(ctx: TenantCtx, key: string, id: string, body: z.output<typeof purchaseConfirm>): Promise<PurchaseConfirmed> {
    return this.db.tenant(ctx.tenantId, (tx) => idempotent(tx, ctx.tenantId, ctx.actor, 'purchase-confirm', key, { id, ...body }, () => this.confirmIn(tx, ctx, id, body)));
  }

  async confirmIn(tx: Tx, ctx: TenantCtx, id: string, body: z.output<typeof purchaseConfirm>): Promise<PurchaseConfirmed> {
    const { customer, purchase } = await this.lock(tx, ctx, id);
    const referral = await openReferral(tx, customer.id);
    const now = new Date();
    if (purchase.status !== 'open') throw conflict('PURCHASE_CLOSED', purchase.confirmed_at ? 'Esta compra já foi confirmada.' : 'Esta compra foi cancelada ou venceu. Registre de novo.');
    if (purchase.expires_at <= now) throw conflict('RESERVATION_EXPIRED', 'O tempo para confirmar acabou. Registre a compra de novo.');
    if (purchase.credit_cents > 0n) {
      const { rules, version } = await currentRules(tx, purchase.cashback_program_id!, 'cashback');
      if (rules.requireCustomerCode) await this.attendance.useCode(tx, ctx, customer.id, body.customerCode);
      await consumeCredit(tx, { purchase_id: id }, { unitId: purchase.unit_id, actor: ctx.actor, ruleVersion: version.version, purchaseId: id, key: `redeem:purchase:${id}` });
    }
    await tx.purchases.update({ where: { id }, data: { status: 'confirmed', confirmed_at: now, confirmed_by: ctx.staffId } });
    const [usage] = await tx.coupon_usages.updateManyAndReturn({ where: { purchase_id: id, status: 'reserved' }, data: { status: 'confirmed', closed_at: now } });

    const visit = purchase.register_visit
      ? await tx.visits.create({ data: { tenant_id: ctx.tenantId, unit_id: purchase.unit_id, tenant_customer_id: customer.id, actor_id: ctx.staffId, purchase_id: id, source: purchase.source } }) : null;
    const stamps: PurchaseConfirmed['stamps'] = [];
    const issued: { programId: string; amount: number }[] = [];
    const skipValue = this.noEarnings(usage);
    const allow = stackingGate();
    for (const live of await liveVersions(tx, visit ? ['stamp', 'points', 'cashback'] : ['points', 'cashback'])) {
      const value = isValue(live.program.type);
      if (!accruesAt(live, purchase.unit_id) || (value && skipValue) || !allow(valueRulesOf(live))) continue;
      if (!value) {
        stamps.push(await stampVisit(tx, live, customer, visit!, ctx.timezone, ctx.actor));
        continue;
      }
      const account = await lockAccount(tx, ctx.tenantId, live.program_id, customer.id);
      const e = await this.earning(tx, live, purchase, customer, account, ctx.timezone);
      if (!e.amount) continue;
      const rules = valueRulesOf(live);
      await expireLots(tx, account, live.version);
      await credit(tx, account, 'issue', e.amount, { unitId: purchase.unit_id, actor: ctx.actor, ruleVersion: live.version, purchaseId: id, key: `issue:purchase:${id}:${live.program_id}` }, rules);
      issued.push({ programId: live.program_id, amount: e.amount });
    }
    await tx.tenant_customers.update({ where: { id: customer.id }, data: { last_activity_at: now } });
    await emit(tx, ctx.tenantId, 'purchase.confirmed', { purchaseId: id, customerId: customer.id, unitId: purchase.unit_id, amountCents: Number(purchase.net_cents), source: purchase.source, externalId: purchase.external_id });
    if (visit) await emit(tx, ctx.tenantId, 'visit.confirmed', { visitId: visit.id, customerId: customer.id, unitId: purchase.unit_id, purchaseId: id, source: visit.source });
    const total = Number(purchase.gross_cents - purchase.discount_cents);
    await qualifyReferral(tx, referral, { type: 'purchase', id, unitId: purchase.unit_id, amountCents: total, withVisit: Boolean(visit) }, ctx.actor, ctx.timezone);
    if (visit) await this.attendance.watchVisits(tx, ctx, customer.id);
    await audit(tx, ctx.actor, {
      tenantId: ctx.tenantId, action: 'purchase.confirmed', resource: 'purchases', resourceId: id,
      data: { netCents: Number(purchase.net_cents), issued, stamps: stamps.map((s) => ({ program: s.programId, stamps: s.stamps })) },
    });
    return { purchase: await this.view(tx, id, ctx.timezone), stamps };
  }

  cancel(ctx: TenantCtx, key: string, id: string): Promise<PurchaseView> {
    return this.db.tenant(ctx.tenantId, (tx) => idempotent(tx, ctx.tenantId, ctx.actor, 'purchase-cancel', key, { id }, async () => {
      const { purchase } = await this.lock(tx, ctx, id);
      if (purchase.status !== 'open') throw conflict('PURCHASE_CLOSED', purchase.confirmed_at ? 'Compra confirmada só pode ser estornada.' : 'Esta compra já foi encerrada.');
      await closeOpenPurchase(tx, purchase, 'cancelled');
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'purchase.cancelled', resource: 'purchases', resourceId: id });
      return this.view(tx, id, ctx.timezone);
    }));
  }

  refund(ctx: TenantCtx, key: string, id: string, body: z.output<typeof refundCreate>): Promise<RefundResult> {
    return this.db.tenant(ctx.tenantId, (tx) => idempotent(tx, ctx.tenantId, ctx.actor, 'refund', key, { id, ...body }, () => this.refundIn(tx, ctx, id, body)));
  }

  async refundIn(tx: Tx, ctx: TenantCtx, id: string, body: z.output<typeof refundCreate>, event: 'purchase.refunded' | 'purchase.cancelled' = 'purchase.refunded'): Promise<RefundResult> {
    const { purchase } = await this.lock(tx, ctx, id);
    const referral = await referralOfEvent(tx, id);
    if (purchase.status !== 'confirmed' && purchase.status !== 'partially_refunded') {
      throw conflict('PURCHASE_NOT_REFUNDABLE', purchase.status === 'refunded' ? 'Esta compra já foi estornada por inteiro.' : 'Só uma compra confirmada pode ser estornada.');
    }
    // O mesmo aviso externo com outra chave de operação não estorna duas vezes.
    if (body.externalId && (await tx.refunds.findFirst({ where: { purchase_id: id, external_id: body.externalId } }))) {
      throw conflict('REFUND_DUPLICATED', 'Este estorno já foi registrado.');
    }
    const total = Number(purchase.gross_cents - purchase.discount_cents);
    const before = Number(purchase.refunded_cents);
    const amount = body.amountCents ?? total - before;
    if (amount > total - before) throw invalid('amountCents', `Resta estornar até ${formatCents(total - before)}`);
    const done = before + amount;
    const full = done >= total;
    const used = Number(purchase.credit_cents);
    const creditBack = refundedShare(used, done, total) - (before ? refundedShare(used, before, total) : 0);
    const refund = await tx.refunds.create({
      data: {
        tenant_id: ctx.tenantId, purchase_id: id, external_id: body.externalId ?? null, amount_cents: amount, credit_cents: creditBack, cash_cents: amount - creditBack,
        reason: body.reason, actor_type: ctx.actor.type, actor_id: ctx.actor.id,
      },
    });
    const origin = { unitId: purchase.unit_id, actor: ctx.actor, purchaseId: id, reason: body.reason };
    // A devolução vem antes: se faltar saldo para reverter o benefício, o crédito devolvido cobre primeiro.
    if (creditBack) {
      const { version } = await currentRules(tx, purchase.cashback_program_id!, 'cashback');
      await restoreCredit(tx, purchase, creditBack, { ...origin, ruleVersion: version.version, key: `restore:${refund.id}` });
    }
    const reversed: RefundResult['reversed'] = [];
    const lots = await tx.benefit_lots.findMany({ where: { purchase_id: id }, include: { account: { include: { program: true } }, entry: true }, orderBy: { id: 'asc' } });
    for (const lot of lots) {
      const account = await lockAccount(tx, ctx.tenantId, lot.account.program_id, purchase.tenant_customer_id);
      const target = refundedShare(Number(lot.granted), done, total);
      const r = await reverseEarning(tx, account, lot, target, { ...origin, ruleVersion: lot.entry.rule_version, key: `reverse:${refund.id}:${lot.id}` });
      if (r.amount) reversed.push({ programId: lot.account.program_id, type: lot.account.program.type as ValueType, name: lot.account.program.name, ...r });
    }
    let stamps = { reversed: 0, kept: 0 };
    if (full) {
      const visit = await tx.visits.findFirst({ where: { purchase_id: id } });
      if (visit) stamps = await reverseStamps(tx, { visit_id: visit.id, type: 'issue' }, origin);
      const usage = await tx.coupon_usages.findFirst({ where: { purchase_id: id, status: 'confirmed' } });
      if (usage) await releaseCoupon(tx, usage, 'reverted');
    }
    await tx.purchases.update({ where: { id }, data: { refunded_cents: done, status: full ? 'refunded' : 'partially_refunded', ...(full && { closed_at: new Date() }) } });
    await refundReferral(tx, referral, total - done, ctx.actor);
    await emit(tx, ctx.tenantId, event, { purchaseId: id, refundId: refund.id, unitId: purchase.unit_id, amountCents: amount, source: purchase.source, externalId: purchase.external_id });
    await audit(tx, ctx.actor, {
      tenantId: ctx.tenantId, action: 'purchase.refunded', resource: 'purchases', resourceId: id,
      data: { refundId: refund.id, amountCents: amount, creditCents: creditBack, reason: body.reason, reversed: reversed.map(({ programId, amount: n, debt }) => ({ programId, amount: n, debt })), stamps },
    });
    return {
      refundId: refund.id, amountCents: amount, cashCents: amount - creditBack, creditCents: creditBack, reversed,
      stampsReversed: stamps.reversed, stampsKept: stamps.kept, purchase: await this.view(tx, id, ctx.timezone),
    };
  }

  get(ctx: TenantCtx, id: string) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const view = await this.view(tx, id, ctx.timezone);
      assertUnit(ctx, view.unit.id);
      return view;
    });
  }

  list(ctx: TenantCtx, q: z.output<typeof purchaseQuery>): Promise<Page<PurchaseView>> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const rows = await tx.purchases.findMany({
        where: { ...cursorFilter(q.cursor), ...(q.customerId && { tenant_customer_id: q.customerId }), ...(!ctx.allUnits && { unit_id: { in: ctx.unitIds } }) },
        orderBy: { id: 'desc' }, take: q.limit + 1, select: { id: true },
      });
      const { items, nextCursor } = page(rows, q.limit, (r) => r.id);
      return { items: items.length ? await this.views(tx, items, ctx.timezone) : [], nextCursor };
    });
  }
}

@ApiTags('Compras')
@Controller('tenant/purchases')
export class PurchasesController {
  constructor(@Inject(PurchasesService) private readonly service: PurchasesService) {}

  @Staff('customer.read') @Doc('Compras, da mais recente à mais antiga', { query: purchaseQuery })
  @Get()
  list(@Ctx() ctx: TenantCtx, @Query(new Zod(purchaseQuery)) q: z.output<typeof purchaseQuery>) {
    return this.service.list(ctx, q);
  }

  @Staff('customer.read') @Doc('Detalhe da compra')
  @Get(':id')
  get(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string) {
    return this.service.get(ctx, id);
  }

  @Staff('loyalty.issue') @Doc('Abrir compra por 10 minutos, reservando cupom e cashback', { body: purchaseCreate, idempotent: true })
  @Post()
  create(@Ctx() ctx: TenantCtx, @IdempotencyKey() key: string, @Body(new Zod(purchaseCreate)) body: z.output<typeof purchaseCreate>) {
    return this.service.create(ctx, key, body);
  }

  @Staff('loyalty.issue') @Doc('Confirmar pagamento e emitir benefícios', { body: purchaseConfirm, idempotent: true })
  @Post(':id/confirm') @HttpCode(200)
  confirm(@Ctx() ctx: TenantCtx, @IdempotencyKey() key: string, @Param('id', Id) id: string, @Body(new Zod(purchaseConfirm)) body: z.output<typeof purchaseConfirm>) {
    return this.service.confirm(ctx, key, id, body);
  }

  @Staff('loyalty.issue') @Doc('Cancelar compra aberta e liberar reservas', { idempotent: true })
  @Post(':id/cancel') @HttpCode(200)
  cancel(@Ctx() ctx: TenantCtx, @IdempotencyKey() key: string, @Param('id', Id) id: string) {
    return this.service.cancel(ctx, key, id);
  }

  @Staff('loyalty.adjust') @Doc('Estorno total ou parcial. Não movimenta dinheiro.', { body: refundCreate, idempotent: true })
  @Post(':id/refunds')
  refund(@Ctx() ctx: TenantCtx, @IdempotencyKey() key: string, @Param('id', Id) id: string, @Body(new Zod(refundCreate)) body: z.output<typeof refundCreate>) {
    return this.service.refund(ctx, key, id, body);
  }
}
