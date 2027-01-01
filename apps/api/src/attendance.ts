/** Clientes, visitas, ajustes e resgates feitos pela equipe. */
import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  adjustmentCreate, type AttendanceCustomer, type CustomerDetail, type CustomerListItem, customerQuery, customerUpdate, type HistoryItem,
  DEVICE_CODE_LENGTH, exchangeCreate, identify, inScope, type Page, pageQuery, redemptionConfirm, redemptionReserve, type RedemptionResult, type SegmentCondition, type SegmentFilter, type UnitScope, visitCancel, type VisitCancelResult, visitCreate, type VisitResult,
  WALLET_CODE_LENGTH,
} from '@club/contracts';
import { Db, Prisma, type tenant_customers, type Tx } from '@club/db';
import type { z } from 'zod';
import { assertUnit, Ctx, IdempotencyKey, Staff, type TenantCtx } from './access.ts';
import {
  ApiException, audit, conflict, Doc, emit, ENV, type Env, flag, hmac, Id, idempotent, invalid, iso, notFound, page, rateLimit, Zod,
} from './core.ts';
import {
  accruesAt, addStamps, cardPrograms, closeReservedExchange, compileFilter, consumeCredit, credit, customerBalances, customerGrants, debitAdjustment, expireLots, filterContext, grantRules,
  isValue, liveVersions, lockAccount, lockCustomer, metricsOf, openReferral, qualifyReferral, referralOfEvent, refundReferral, releaseStale, reverseStamps, tagsOf, removeStamps, reserveCredit, rulesOf, snapshotReward, stackingGate, stampVisit, valueRulesOf,
} from '@club/domain';
import { customerCatalog } from './catalog.ts';
import { customerCoupons } from './coupons.ts';

export const RESERVATION_MINUTES = 10;

const DAY = 86_400_000;
/** Operações em 24 horas que pedem uma conferência. São sinais para revisão, nunca bloqueio. */
export const ALERT_LIMITS = { visits: 4, customerAdjustments: 3, staffAdjustments: 20, redemptions: 3 };

export const maskPhone = (phone: string) => `${phone.slice(0, 3)} •••• ${phone.slice(-4)}`;
/** Aceita o conteúdo do QR ("ACLUB:XXXXXXXX") ou o código digitado com espaço/hífen. */
export const plainCode = (raw: string) => raw.toUpperCase().replace(/^ACLUB:/, '').replace(/[^A-Z0-9]/g, '');
export const codeHash = (env: Env, tenantId: string, raw: string) =>
  hmac(env.SESSION_SECRET, `id:${tenantId}:${plainCode(raw)}`);

const LEDGER_LABEL: Record<string, string> = {
  issue: 'Ganho', cycle_complete: 'Cartão completo', expire: 'Vencido', adjust: 'Ajuste', discard: 'Não aproveitado', redeem: 'Uso', reverse: 'Estorno', restore: 'Devolução', bonus: 'Bônus por indicação', gift: 'Bônus',
};
const REDEMPTION_LABEL: Record<string, string> = { reserved: 'Resgate reservado', confirmed: 'Recompensa resgatada', cancelled: 'Resgate cancelado', expired: 'Reserva vencida' };
const HISTORY_LABEL: Record<string, string> = { visit: 'Visita confirmada', purchase: 'Compra confirmada', refund: 'Compra estornada' };
const MEASURE: Record<string, HistoryItem['measure']> = { stamp: 'stamps', points: 'points', cashback: 'money' };

/** Extrato unificado. A paginação usa o instante mais o id, estável entre as origens. */
export async function customerHistory(tx: Tx, customerId: string, q: z.output<typeof pageQuery>): Promise<Page<HistoryItem>> {
  const [at, id] = q.cursor?.split('_') ?? [];
  if (q.cursor && (!at || !id || Number.isNaN(Date.parse(at)))) throw new ApiException(400, 'INVALID_CURSOR', 'Página inválida.');
  const before = at ? new Date(at) : new Date('9999-01-01');
  const beforeId = id ?? 'ffffffff-ffff-ffff-ffff-ffffffffffff';
  const rows = await tx.$queryRaw<{ id: string; at: Date; kind: string; quantity: number | null; type: string; measure: string | null; detail: string | null; unit: string | null }[]>`
    SELECT h.id, h.at, h.kind, h.quantity, h.type, h.measure, h.detail, u.name AS unit FROM (
      SELECT v.id, v.occurred_at AS at, 'visit' AS kind, NULL::float8 AS quantity, CASE WHEN v.cancelled_at IS NOT NULL THEN 'cancelled' WHEN v.purchase_id IS NULL THEN 'alone' ELSE '' END AS type, NULL AS measure, NULL AS detail, v.unit_id
        FROM visits v WHERE v.tenant_customer_id = ${customerId}::uuid
      UNION ALL
      SELECT l.id, l.created_at, 'ledger', l.quantity::float8, CASE WHEN l.type = 'bonus' AND l.automation_run_id IS NOT NULL THEN 'gift' ELSE l.type::text END, p.type::text,
        CASE WHEN l.type = 'bonus' AND l.automation_run_id IS NOT NULL THEN p.name || ' (' || replace(l.reason, 'Automação: ', '') || ')' ELSE p.name END, l.unit_id
        FROM benefit_ledger l JOIN loyalty_accounts a ON a.id = l.account_id JOIN programs p ON p.id = a.program_id
        WHERE a.tenant_customer_id = ${customerId}::uuid
      UNION ALL
      SELECT r.id, coalesce(r.closed_at, r.reserved_at), 'redemption', NULL, r.status::text, NULL, g.reward_snapshot->>'name', r.unit_id
        FROM redemptions r JOIN reward_grants g ON g.id = r.grant_id WHERE r.tenant_customer_id = ${customerId}::uuid
      UNION ALL
      SELECT c.id, c.confirmed_at, 'purchase', c.net_cents::float8, '', 'cashback',
        (SELECT string_agg(i.name || CASE WHEN i.quantity > 1 THEN ' x' || i.quantity ELSE '' END, ', ' ORDER BY i.id) FROM purchase_items i WHERE i.purchase_id = c.id), c.unit_id
        FROM purchases c WHERE c.tenant_customer_id = ${customerId}::uuid AND c.confirmed_at IS NOT NULL
      UNION ALL
      SELECT f.id, f.created_at, 'refund', -f.cash_cents::float8, '', 'cashback', NULL, c.unit_id
        FROM refunds f JOIN purchases c ON c.id = f.purchase_id WHERE c.tenant_customer_id = ${customerId}::uuid
    ) h LEFT JOIN units u ON u.id = h.unit_id
    WHERE (h.at, h.id) < (${before}, ${beforeId}::uuid) ORDER BY h.at DESC, h.id DESC LIMIT ${q.limit + 1}`;
  const items = rows.slice(0, q.limit).map((r): HistoryItem => {
    const base = (r.kind === 'visit' && r.type === 'cancelled' ? 'Visita cancelada' : HISTORY_LABEL[r.kind]) ?? (r.kind === 'ledger' ? LEDGER_LABEL : REDEMPTION_LABEL)[r.type]!;
    return { id: r.id, at: r.at.toISOString(), kind: r.kind, quantity: r.quantity, measure: r.measure ? MEASURE[r.measure]! : null, unit: r.unit, label: r.detail ? `${base}: ${r.detail}` : base, ...(r.kind === 'visit' && r.type === 'alone' && { cancellable: true as const }) };
  });
  const last = items.at(-1);
  return { items, nextCursor: rows.length > q.limit && last ? `${last.at}_${last.id}` : null };
}

@Injectable()
export class AttendanceService {
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env) {}

  /** Primeira trava de toda operação de saldo: serializa as operações do mesmo cliente. */
  async lockedCustomer(tx: Tx, id: string) {
    const customer = await lockCustomer(tx, id);
    if (!customer) throw notFound('Cliente');
    return customer;
  }
  async activeCustomer(tx: Tx, id: string) {
    const customer = await this.lockedCustomer(tx, id);
    if (customer.status !== 'active') throw conflict('CUSTOMER_INACTIVE', 'Este cliente está inativo.');
    return customer;
  }
  /** Até a loja confirmar, o cliente acumula mas não gasta: o celular pode ser de outra pessoa. */
  requireConfirmed(customer: tenant_customers) {
    if (!customer.confirmed_at) throw conflict('CUSTOMER_UNCONFIRMED', 'Confirme o cliente antes de usar benefícios. Leia o código que aparece no cartão dele.');
  }
  /** Consome o código temporário do cartão, uma única vez. */
  async useCode(tx: Tx, ctx: TenantCtx, customerId: string, code: string | undefined) {
    const now = new Date();
    const used = await tx.identification_codes.updateMany({
      where: { code_hash: codeHash(this.env, ctx.tenantId, code ?? ''), tenant_customer_id: customerId, used_at: null, expires_at: { gt: now } }, data: { used_at: now },
    });
    if (!used.count) throw new ApiException(422, 'CUSTOMER_CODE_REQUIRED', 'Peça ao cliente o código atual do cartão.', { customerCode: 'Código inválido ou vencido' });
  }
  async activeUnit(tx: Tx, ctx: TenantCtx, unitId: string) {
    assertUnit(ctx, unitId);
    const unit = await tx.units.findUnique({ where: { id: unitId } });
    if (!unit) throw notFound('Unidade');
    if (unit.status !== 'active') throw conflict('UNIT_INACTIVE', 'Esta unidade está inativa.');
  }

  phone(ctx: TenantCtx, phone: string | null) {
    if (phone === null) return 'Removido';
    return ctx.permissions.has('customer.manage') ? phone : maskPhone(phone);
  }
  async view(tx: Tx, ctx: TenantCtx, c: tenant_customers): Promise<AttendanceCustomer> {
    return {
      id: c.id, name: c.name, phone: this.phone(ctx, c.phone), status: c.status, confirmed: c.confirmed_at !== null,
      programs: await cardPrograms(tx, c.id), grants: await customerGrants(tx, c.id),
      balances: await customerBalances(tx, c.id), catalog: await customerCatalog(tx, this.env, c.id, ctx.timezone), coupons: await customerCoupons(tx, c.id, ctx.timezone),
    };
  }

  async identify(ctx: TenantCtx, body: z.output<typeof identify>): Promise<AttendanceCustomer> {
    await rateLimit(this.db, 'identify', ctx.staffId, 120, 600);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      let customer: tenant_customers | null;
      let by = 'phone';
      let deviceRequestId: string | undefined;
      if ('code' in body && plainCode(body.code).length === DEVICE_CODE_LENGTH) {
        const request = await tx.device_requests.findUnique({
          where: { tenant_id_code_hash: { tenant_id: ctx.tenantId, code_hash: codeHash(this.env, ctx.tenantId, body.code) } }, include: { card: true },
        });
        if (!request || request.closed_at || request.expires_at <= new Date()) throw new ApiException(404, 'CODE_INVALID', 'Este pedido venceu. Peça ao cliente para gerar outro código.');
        customer = request.card;
        by = 'device';
        deviceRequestId = request.id;
      } else if ('code' in body && plainCode(body.code).length === WALLET_CODE_LENGTH) {
        // Código fixo do cartão da carteira: identifica, como o telefone, e não serve para confirmar resgate.
        const pass = await tx.wallet_passes.findFirst({ where: { code: plainCode(body.code), status: 'active' }, include: { customer: true } });
        if (!pass) throw new ApiException(404, 'CODE_INVALID', 'Este cartão da carteira não vale mais. Peça ao cliente para abrir o cartão web.');
        customer = pass.customer;
        by = 'wallet';
      } else if ('code' in body) {
        by = 'code';
        const code = await tx.identification_codes.findUnique({
          where: { tenant_id_code_hash: { tenant_id: ctx.tenantId, code_hash: codeHash(this.env, ctx.tenantId, body.code) } },
          include: { customer: true },
        });
        if (!code || code.used_at || code.expires_at <= new Date()) {
          throw new ApiException(404, 'CODE_INVALID', 'Código inválido ou vencido. Peça ao cliente para gerar outro no cartão.');
        }
        customer = code.customer;
      } else {
        customer = await tx.tenant_customers.findUnique({ where: { tenant_id_phone: { tenant_id: ctx.tenantId, phone: body.phone } } });
        // Mensagem igual, exista ou não o telefone em outro estabelecimento.
        if (!customer) throw new ApiException(404, 'NOT_FOUND', 'Nenhum cliente deste clube com este telefone.');
      }
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'customer.identified', resource: 'tenant_customers', resourceId: customer.id, data: { by } });
      return { ...(await this.view(tx, ctx, customer)), ...(deviceRequestId && { deviceRequestId }) };
    });
  }

  visit(ctx: TenantCtx, key: string, body: z.output<typeof visitCreate>): Promise<VisitResult> {
    return this.db.tenant(ctx.tenantId, (tx) => idempotent(tx, ctx.tenantId, ctx.actor, 'visit', key, body, () => this.visitIn(tx, ctx, body)));
  }

  /** Parte transacional, também usada pelas integrações. */
  async visitIn(tx: Tx, ctx: TenantCtx, body: z.output<typeof visitCreate>, origin?: { source: string; externalId: string }): Promise<VisitResult> {
    await this.activeUnit(tx, ctx, body.unitId);
    const customer = await this.activeCustomer(tx, body.customerId);
    const referral = await openReferral(tx, customer.id);
    const visit = await tx.visits.create({
      data: { tenant_id: ctx.tenantId, unit_id: body.unitId, tenant_customer_id: customer.id, actor_id: ctx.staffId, ...(origin && { source: origin.source, external_id: origin.externalId }) },
    });
    const programs: VisitResult['programs'] = [];
    const allow = stackingGate();
    for (const live of await liveVersions(tx)) {
      if (!accruesAt(live, body.unitId) || !allow(rulesOf(live))) continue;
      programs.push(await stampVisit(tx, live, customer, visit, ctx.timezone, ctx.actor));
    }
    await tx.tenant_customers.update({ where: { id: customer.id }, data: { last_activity_at: visit.occurred_at } });
    await emit(tx, ctx.tenantId, 'visit.confirmed', { visitId: visit.id, customerId: customer.id, unitId: body.unitId, source: visit.source, externalId: visit.external_id });
    await qualifyReferral(tx, referral, { type: 'visit', id: visit.id, unitId: body.unitId, amountCents: 0, withVisit: true }, ctx.actor, ctx.timezone);
    await this.watchVisits(tx, ctx, customer.id);
    await audit(tx, ctx.actor, {
      tenantId: ctx.tenantId, action: 'visit.confirmed', resource: 'visits', resourceId: visit.id,
      data: { customerId: customer.id, unitId: body.unitId, stamps: programs.map((p) => ({ program: p.programId, stamps: p.stamps, rewards: p.rewardsEarned })) },
    });
    return { visitId: visit.id, programs };
  }

  /** Visita registrada por engano. O registro fica, marcado, e o saldo volta por lançamento compensatório. */
  cancelVisit(ctx: TenantCtx, key: string, id: string, { reason }: z.output<typeof visitCancel>): Promise<VisitCancelResult> {
    return this.db.tenant(ctx.tenantId, (tx) => idempotent(tx, ctx.tenantId, ctx.actor, 'visit-cancel', key, { id, reason }, async () => {
      const found = await tx.visits.findUnique({ where: { id } });
      if (!found) throw notFound('Visita');
      assertUnit(ctx, found.unit_id);
      await this.lockedCustomer(tx, found.tenant_customer_id);
      const referral = await referralOfEvent(tx, id);
      const visit = await tx.visits.findUniqueOrThrow({ where: { id } });
      if (visit.purchase_id) throw conflict('VISIT_OF_PURCHASE', 'Esta visita faz parte de uma compra. Estorne a compra.');
      if (visit.cancelled_at) throw conflict('VISIT_CANCELLED', 'Esta visita já foi cancelada.');
      await tx.visits.update({ where: { id }, data: { cancelled_at: new Date(), cancelled_by: ctx.staffId, cancel_reason: reason } });
      const stamps = await reverseStamps(tx, { visit_id: id, type: 'issue' }, { unitId: visit.unit_id, reason: `Visita cancelada: ${reason}`, actor: ctx.actor });
      await refundReferral(tx, referral, 0, ctx.actor, 'visit_cancelled');
      await tx.$executeRaw`
        UPDATE tenant_customers c SET last_activity_at = greatest(
          (SELECT max(v.occurred_at) FROM visits v WHERE v.tenant_customer_id = c.id AND v.cancelled_at IS NULL),
          (SELECT max(p.confirmed_at) FROM purchases p WHERE p.tenant_customer_id = c.id)) WHERE c.id = ${visit.tenant_customer_id}::uuid`;
      await emit(tx, ctx.tenantId, 'visit.cancelled', { visitId: id, customerId: visit.tenant_customer_id, unitId: visit.unit_id, source: visit.source, externalId: visit.external_id });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'visit.cancelled', resource: 'visits', resourceId: id, data: { customerId: visit.tenant_customer_id, unitId: visit.unit_id, reason, stamps } });
      return { visitId: id, stampsReversed: stamps.reversed, stampsKept: stamps.kept };
    }));
  }

  async watchVisits(tx: Tx, ctx: TenantCtx, customerId: string) {
    const count = await tx.visits.count({ where: { tenant_customer_id: customerId, cancelled_at: null, occurred_at: { gt: new Date(Date.now() - DAY) } } });
    if (count >= ALERT_LIMITS.visits) await flag(tx, ctx.tenantId, 'frequent_visits', { customerId, data: { count } });
  }
  private async recordAdjustment(tx: Tx, ctx: TenantCtx, accountId: string, body: z.output<typeof adjustmentCreate>) {
    await audit(tx, ctx.actor, {
      tenantId: ctx.tenantId, action: 'loyalty.adjusted', resource: 'loyalty_accounts', resourceId: accountId,
      data: { customerId: body.customerId, quantity: body.quantity, reason: body.reason, unitId: body.unitId },
    });
    const recent = { action: 'loyalty.adjusted', created_at: { gt: new Date(Date.now() - DAY) } };
    const added = await tx.audit_logs.count({ where: { ...recent, AND: [{ data: { path: ['customerId'], equals: body.customerId } }, { data: { path: ['quantity'], gt: 0 } }] } });
    if (added >= ALERT_LIMITS.customerAdjustments) await flag(tx, ctx.tenantId, 'manual_accrual', { customerId: body.customerId, data: { count: added } });
    const byStaff = await tx.audit_logs.count({ where: { ...recent, actor_id: ctx.staffId } });
    if (byStaff >= ALERT_LIMITS.staffAdjustments) await flag(tx, ctx.tenantId, 'bulk_adjustments', { staffId: ctx.staffId, data: { count: byStaff } });
  }

  adjust(ctx: TenantCtx, key: string, body: z.output<typeof adjustmentCreate>) {
    return this.db.tenant(ctx.tenantId, (tx) => idempotent(tx, ctx.tenantId, ctx.actor, 'adjust', key, body, async () => {
      await this.activeUnit(tx, ctx, body.unitId);
      const customer = await this.activeCustomer(tx, body.customerId);
      const live = (await liveVersions(tx, ['stamp', 'points', 'cashback'])).find((v) => v.program_id === body.programId);
      if (!live) throw notFound('Programa publicado');
      const account = await lockAccount(tx, ctx.tenantId, body.programId, customer.id);
      const source = { type: 'adjust' as const, unitId: body.unitId, reason: body.reason, keyPrefix: `adjust:${ctx.staffId}:${key}`, actor: ctx.actor };
      if (isValue(live.program.type)) {
        const origin = { ...source, ruleVersion: live.version, key: source.keyPrefix };
        await expireLots(tx, account, live.version);
        if (body.quantity > 0) await credit(tx, account, 'adjust', body.quantity, origin, { validityDays: valueRulesOf(live).validityDays });
        else await debitAdjustment(tx, account, -body.quantity, origin);
        await this.recordAdjustment(tx, ctx, account.id, body);
        const { balance, debt } = await tx.loyalty_accounts.findUniqueOrThrow({ where: { id: account.id } });
        return { balance: Number(balance), debt: Number(debt) };
      }
      if (Math.abs(body.quantity) > 50) throw invalid('quantity', 'Ajuste até 50 carimbos por vez');
      const outcome = body.quantity > 0 ? await addStamps(tx, account, live, body.quantity, source) : await removeStamps(tx, account, -body.quantity, source);
      if (outcome.exhausted) throw conflict('PROGRAM_COMPLETED', 'O cliente já completou este cartão, que não se repete.');
      await this.recordAdjustment(tx, ctx, account.id, body);
      return { progress: outcome.progress, target: outcome.target, rewardsEarned: outcome.rewardsEarned };
    }));
  }

  // ---------- Resgate ----------
  private lockGrant(tx: Tx, id: string) {
    return tx.$queryRaw`SELECT id FROM reward_grants WHERE id = ${id}::uuid FOR UPDATE`;
  }

  reserve(ctx: TenantCtx, key: string, body: z.output<typeof redemptionReserve>): Promise<RedemptionResult> {
    return this.db.tenant(ctx.tenantId, (tx) => idempotent(tx, ctx.tenantId, ctx.actor, 'reserve', key, body, () => this.reserveIn(tx, ctx, body)));
  }

  async reserveIn(tx: Tx, ctx: TenantCtx, body: z.output<typeof redemptionReserve>): Promise<RedemptionResult> {
    await this.activeUnit(tx, ctx, body.unitId);
    const owner = await tx.reward_grants.findUnique({ where: { id: body.grantId } });
    if (!owner) throw notFound('Recompensa');
    this.requireConfirmed(await this.activeCustomer(tx, owner.tenant_customer_id));
    await this.lockGrant(tx, body.grantId);
    const grant = await tx.reward_grants.findUniqueOrThrow({ where: { id: body.grantId }, include: { version: true } });
    // Troca por pontos nasce reservada; se vencer, os pontos voltam e o cliente troca de novo.
    if (grant.points_cost !== null) throw conflict('GRANT_UNAVAILABLE', 'Esta troca já está em atendimento ou foi encerrada.');
    const now = new Date();
    if (grant.expires_at && grant.expires_at <= now) throw conflict('GRANT_EXPIRED', 'Esta recompensa venceu.');
    const rules = grantRules(grant);
    if (rules.redemptionUnits !== 'all' && !rules.redemptionUnits.includes(body.unitId)) throw conflict('UNIT_NOT_ELIGIBLE', 'Esta recompensa não pode ser resgatada nesta unidade.');
    let status = grant.status;
    if (status === 'reserved') {
      // Reserva vencida que o job ainda não liberou não pode travar o cliente.
      const released = await tx.redemptions.updateMany({ where: { grant_id: grant.id, status: 'reserved', expires_at: { lte: now } }, data: { status: 'expired', closed_at: now } });
      if (released.count) status = 'available';
    }
    if (status !== 'available') throw conflict('GRANT_UNAVAILABLE', status === 'reserved' ? 'Esta recompensa já está reservada em outro atendimento.' : 'Esta recompensa não está mais disponível.');
    const limit = new Date(now.getTime() + RESERVATION_MINUTES * 60_000);
    const expires = grant.expires_at && grant.expires_at < limit ? grant.expires_at : limit;
    const redemption = await tx.redemptions.create({
      data: { tenant_id: ctx.tenantId, tenant_customer_id: grant.tenant_customer_id, unit_id: body.unitId, grant_id: grant.id, reserved_by: ctx.staffId, expires_at: expires },
    });
    await tx.reward_grants.update({ where: { id: grant.id }, data: { status: 'reserved' } });
    await this.record(tx, ctx, 'reward.reserved', redemption.id, grant.id);
    return { id: redemption.id, status: 'reserved', rewardName: (grant.reward_snapshot as { name: string }).name, expiresAt: expires.toISOString() };
  }

  /** Troca pontos por recompensa: segura pontos e estoque até a entrega ser confirmada. */
  exchange(ctx: TenantCtx, key: string, body: z.output<typeof exchangeCreate>): Promise<RedemptionResult> {
    return this.db.tenant(ctx.tenantId, (tx) => idempotent(tx, ctx.tenantId, ctx.actor, 'exchange', key, body, async () => {
      await this.activeUnit(tx, ctx, body.unitId);
      const customer = await this.activeCustomer(tx, body.customerId);
      this.requireConfirmed(customer);
      await releaseStale(tx, customer.id);
      await tx.$queryRaw`SELECT id FROM rewards WHERE id = ${body.rewardId}::uuid FOR UPDATE`;
      const reward = await tx.rewards.findUnique({ where: { id: body.rewardId } });
      if (!reward) throw notFound('Recompensa');
      const now = new Date();
      if (reward.status !== 'active' || !reward.points_program_id || (reward.available_until && reward.available_until <= now)) {
        throw conflict('REWARD_UNAVAILABLE', 'Esta recompensa não está disponível para troca.');
      }
      const live = (await liveVersions(tx, ['points'])).find((v) => v.program_id === reward.points_program_id);
      if (!live) throw conflict('REWARD_UNAVAILABLE', 'O programa de pontos está pausado.');
      const rules = valueRulesOf(live);
      const cost = Number(reward.points_cost);
      if (!inScope(reward.units as UnitScope, body.unitId) || !inScope(rules.redemptionUnits, body.unitId)) throw conflict('UNIT_NOT_ELIGIBLE', 'Esta recompensa não pode ser trocada nesta unidade.');
      if (cost < rules.minRedeem) throw conflict('BELOW_MINIMUM', `A troca mínima é de ${rules.minRedeem} pontos.`);
      if (reward.stock === 0) throw conflict('OUT_OF_STOCK', 'Esta recompensa está sem estoque.');
      if (reward.per_customer_limit) {
        const taken = await tx.reward_grants.count({ where: { reward_id: reward.id, tenant_customer_id: customer.id, points_cost: { not: null }, status: { in: ['reserved', 'redeemed'] } } });
        if (taken >= reward.per_customer_limit) throw conflict('REWARD_CUSTOMER_LIMIT', 'O cliente já trocou esta recompensa o máximo de vezes permitido.');
      }
      const account = await lockAccount(tx, ctx.tenantId, live.program_id, customer.id);
      await expireLots(tx, account, live.version);
      if (reward.stock !== null) await tx.rewards.update({ where: { id: reward.id }, data: { stock: { decrement: 1 } } });
      const grant = await tx.reward_grants.create({
        data: {
          tenant_id: ctx.tenantId, tenant_customer_id: customer.id, reward_id: reward.id, program_version_id: live.id, points_cost: cost,
          status: 'reserved', reward_snapshot: snapshotReward(reward),
        },
      });
      let expires = new Date(now.getTime() + RESERVATION_MINUTES * 60_000);
      if (reward.available_until && reward.available_until < expires) expires = reward.available_until;
      const redemption = await tx.redemptions.create({
        data: { tenant_id: ctx.tenantId, tenant_customer_id: customer.id, unit_id: body.unitId, grant_id: grant.id, reserved_by: ctx.staffId, expires_at: expires },
      });
      const lotExpiry = await reserveCredit(tx, account, cost, { redemption_id: redemption.id });
      if (lotExpiry && lotExpiry < expires) {
        expires = lotExpiry;
        await tx.redemptions.update({ where: { id: redemption.id }, data: { expires_at: expires } });
      }
      await this.record(tx, ctx, 'reward.exchange_reserved', redemption.id, grant.id);
      return { id: redemption.id, status: 'reserved', rewardName: reward.name, expiresAt: expires.toISOString() };
    }));
  }

  private async record(tx: Tx, ctx: TenantCtx, type: string, redemptionId: string, grantId: string) {
    await emit(tx, ctx.tenantId, type, { redemptionId, grantId });
    await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: type, resource: 'redemptions', resourceId: redemptionId, data: { grantId } });
  }

  /** Trava o direito e devolve a reserva, conferindo o escopo de unidade do operador. */
  private async lockRedemption(tx: Tx, ctx: TenantCtx, id: string) {
    const found = await tx.redemptions.findUnique({ where: { id } });
    if (!found) throw notFound('Resgate');
    assertUnit(ctx, found.unit_id);
    await this.lockedCustomer(tx, found.tenant_customer_id);
    await this.lockGrant(tx, found.grant_id);
    return tx.redemptions.findUniqueOrThrow({ where: { id }, include: { grant: { include: { version: true } } } });
  }

  confirm(ctx: TenantCtx, key: string, id: string, body: z.output<typeof redemptionConfirm>): Promise<RedemptionResult> {
    return this.db.tenant(ctx.tenantId, (tx) => idempotent(tx, ctx.tenantId, ctx.actor, 'confirm', key, { id, ...body }, () => this.confirmIn(tx, ctx, id, body)));
  }

  async confirmIn(tx: Tx, ctx: TenantCtx, id: string, body: z.output<typeof redemptionConfirm>): Promise<RedemptionResult> {
    const redemption = await this.lockRedemption(tx, ctx, id);
    const now = new Date();
    if (redemption.status !== 'reserved') throw conflict('REDEMPTION_CLOSED', redemption.status === 'confirmed' ? 'Este resgate já foi confirmado.' : 'Esta reserva não está mais ativa.');
    if (redemption.expires_at <= now) throw conflict('RESERVATION_EXPIRED', 'A reserva venceu. Inicie o resgate de novo.');
    if (grantRules(redemption.grant).requireCustomerCode) await this.useCode(tx, ctx, redemption.tenant_customer_id, body.customerCode);
    await tx.redemptions.update({ where: { id }, data: { status: 'confirmed', confirmed_by: ctx.staffId, closed_at: now } });
    await tx.reward_grants.update({ where: { id: redemption.grant_id }, data: { status: 'redeemed', closed_at: now } });
    if (redemption.grant.points_cost !== null) {
      await consumeCredit(tx, { redemption_id: id }, { unitId: redemption.unit_id, actor: ctx.actor, ruleVersion: redemption.grant.version!.version, redemptionId: id, key: `redeem:redemption:${id}` });
    }
    await this.record(tx, ctx, 'reward.redeemed', id, redemption.grant_id);
    const today = await tx.redemptions.count({ where: { tenant_customer_id: redemption.tenant_customer_id, status: 'confirmed', closed_at: { gt: new Date(now.getTime() - DAY) } } });
    if (today >= ALERT_LIMITS.redemptions) await flag(tx, ctx.tenantId, 'repeated_redemptions', { customerId: redemption.tenant_customer_id, data: { count: today } });
    return { id, status: 'confirmed', rewardName: (redemption.grant.reward_snapshot as { name: string }).name, expiresAt: redemption.expires_at.toISOString() };
  }

  cancel(ctx: TenantCtx, key: string, id: string): Promise<RedemptionResult> {
    return this.db.tenant(ctx.tenantId, (tx) => idempotent(tx, ctx.tenantId, ctx.actor, 'cancel', key, { id }, () => this.cancelIn(tx, ctx, id)));
  }

  async cancelIn(tx: Tx, ctx: TenantCtx, id: string): Promise<RedemptionResult> {
    const redemption = await this.lockRedemption(tx, ctx, id);
    if (redemption.status !== 'reserved') throw conflict('REDEMPTION_CLOSED', 'Só é possível cancelar uma reserva ativa.');
    if (redemption.grant.points_cost !== null) await closeReservedExchange(tx, redemption, 'cancelled');
    else {
      await tx.redemptions.update({ where: { id }, data: { status: 'cancelled', closed_at: new Date() } });
      await tx.reward_grants.update({ where: { id: redemption.grant_id }, data: { status: 'available' } });
    }
    await this.record(tx, ctx, 'reward.cancelled', id, redemption.grant_id);
    return { id, status: 'cancelled', rewardName: (redemption.grant.reward_snapshot as { name: string }).name, expiresAt: redemption.expires_at.toISOString() };
  }
}

@ApiTags('Atendimento')
@Controller('tenant')
export class AttendanceController {
  constructor(@Inject(AttendanceService) private readonly service: AttendanceService, @Inject(Db) private readonly db: Db) {}

  @Staff('customer.read') @Doc('Clientes do estabelecimento, com filtros combinados', { query: customerQuery })
  @Get('customers')
  async customers(@Ctx() ctx: TenantCtx, @Query(new Zod(customerQuery)) q: z.output<typeof customerQuery>): Promise<Page<CustomerListItem>> {
    if (q.q) await rateLimit(this.db, 'customer-search', ctx.staffId, 300, 600);
    const digits = q.q?.replace(/\D/g, '') ?? '';
    // Quem vê telefone mascarado só busca pelos 4 dígitos que já enxerga.
    const phone = ctx.permissions.has('customer.manage') ? Prisma.sql`position(${digits} IN c.phone) > 0` : Prisma.sql`right(c.phone, 4) = ${digits.slice(-4)}`;
    const conditions: SegmentCondition[] = [];
    if (q.status) conditions.push({ field: 'status', op: 'is', value: q.status });
    if (q.marketing) conditions.push({ field: 'marketing', op: 'is', value: q.marketing === 'yes' });
    if (q.unitId) conditions.push({ field: 'unit', op: 'in', value: [q.unitId] });
    if (q.tagId) conditions.push({ field: 'tag', op: 'in', value: [q.tagId] });
    if (q.activeWithin) conditions.push({ field: 'frequency', op: 'gte', value: 1, withinDays: q.activeWithin });
    if (q.inactiveFor) conditions.push({ field: 'daysSinceActivity', op: 'gte', value: q.inactiveFor });
    if (q.balanceProgramId) conditions.push({ field: 'balance', op: 'gte', value: q.minBalance, programId: q.balanceProgramId });
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const context = await filterContext(tx, ctx.timezone);
      const segment = q.segmentId ? await tx.segments.findUnique({ where: { id: q.segmentId } }) : null;
      if (q.segmentId && !segment) throw notFound('Segmento');
      const where = Prisma.join([
        Prisma.sql`c.anonymized_at IS NULL`,
        ...(q.cursor ? [Prisma.sql`c.id < ${Id.transform(q.cursor)}::uuid`] : []),
        ...(q.q ? [digits.length >= 4 ? Prisma.sql`(position(lower(${q.q}) IN lower(c.name)) > 0 OR ${phone})` : Prisma.sql`position(lower(${q.q}) IN lower(c.name)) > 0`] : []),
        ...(conditions.length ? [compileFilter({ match: 'all', groups: [{ match: 'all', conditions }] }, context)] : []),
        ...(segment ? [compileFilter(segment.filter as SegmentFilter, context)] : []),
      ], ' AND ');
      const ids = (await tx.$queryRaw<{ id: string }[]>`SELECT c.id FROM tenant_customers c WHERE ${where} ORDER BY c.id DESC LIMIT ${q.limit + 1}`).map((r) => r.id);
      const rows = await tx.tenant_customers.findMany({ where: { id: { in: ids } }, orderBy: { id: 'desc' } });
      const tags = await tagsOf(tx, ids, ctx.timezone);
      return page(rows, q.limit, (c) => ({
        id: c.id, name: c.name, phone: this.service.phone(ctx, c.phone), status: c.status, confirmed: c.confirmed_at !== null, joinedAt: c.joined_at.toISOString(), lastActivityAt: iso(c.last_activity_at), tags: tags.get(c.id)!,
      }));
    });
  }

  @Staff('customer.read') @Doc('Identificar por código do cartão ou telefone', { body: identify })
  @Post('customers/identify') @HttpCode(200)
  identify(@Ctx() ctx: TenantCtx, @Body(new Zod(identify)) body: z.output<typeof identify>) {
    return this.service.identify(ctx, body);
  }

  @Staff('customer.read') @Doc('Perfil local do cliente')
  @Get('customers/:id')
  async customer(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string): Promise<CustomerDetail> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const c = await tx.tenant_customers.findUnique({ where: { id } });
      if (!c) throw notFound('Cliente');
      const full = ctx.permissions.has('customer.manage');
      const referral = await tx.referrals.findUnique({ where: { tenant_id_referred_id: { tenant_id: ctx.tenantId, referred_id: id } }, include: { referrer: true } });
      const consents = await tx.consents.findMany({ where: { tenant_customer_id: id }, orderBy: { granted_at: 'desc' }, take: 50 });
      return {
        ...(await this.service.view(tx, ctx, c)), email: full ? c.email : null, birthDate: full ? (iso(c.birth_date)?.slice(0, 10) ?? null) : null,
        joinedAt: c.joined_at.toISOString(), lastActivityAt: iso(c.last_activity_at), visits: await tx.visits.count({ where: { tenant_customer_id: id, cancelled_at: null } }),
        marketing: consents.some((k) => k.purpose === 'marketing' && !k.revoked_at),
        preferences: c.preferences, tags: (await tagsOf(tx, [id], ctx.timezone)).get(id)!, metrics: (await metricsOf(tx, [id])).get(id)!, anonymized: c.anonymized_at !== null,
        referral: {
          referredBy: referral && referral.status !== 'rejected' ? { id: referral.referrer_id, name: referral.referrer.name } : null,
          made: await tx.referrals.count({ where: { referrer_id: id, associated_at: { not: null }, status: { not: 'rejected' } } }), rewarded: await tx.referrals.count({ where: { referrer_id: id, status: 'rewarded' } }),
        },
        consents: consents.map((k) => ({ purpose: k.purpose, channel: k.channel, source: k.source, grantedAt: k.granted_at.toISOString(), revokedAt: iso(k.revoked_at) })),
      };
    });
  }

  @Staff('customer.read') @Doc('Histórico do cliente', { query: pageQuery })
  @Get('customers/:id/history')
  async history(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Query(new Zod(pageQuery)) q: z.output<typeof pageQuery>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      if (!(await tx.tenant_customers.findUnique({ where: { id } }))) throw notFound('Cliente');
      return customerHistory(tx, id, q);
    });
  }

  @Staff('customer.manage') @Doc('Corrigir dados ou inativar cliente', { body: customerUpdate })
  @Patch('customers/:id')
  async update(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(customerUpdate)) body: z.output<typeof customerUpdate>) {
    await this.db.tenant(ctx.tenantId, async (tx) => {
      const customer = await this.service.lockedCustomer(tx, id);
      if (customer.anonymized_at) throw conflict('CUSTOMER_ANONYMIZED', 'Os dados deste cliente foram removidos.');
      await tx.tenant_customers.update({ where: { id }, data: body });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'customer.updated', resource: 'tenant_customers', resourceId: id, data: { fields: Object.keys(body) } });
    });
    return { ok: true };
  }

  @Staff('loyalty.issue') @Doc('Confirmar visita e emitir carimbos', { body: visitCreate, idempotent: true })
  @Post('visits')
  visit(@Ctx() ctx: TenantCtx, @IdempotencyKey() key: string, @Body(new Zod(visitCreate)) body: z.output<typeof visitCreate>) {
    return this.service.visit(ctx, key, body);
  }

  @Staff('loyalty.adjust') @Doc('Cancelar visita registrada por engano, com justificativa', { body: visitCancel, idempotent: true })
  @Post('visits/:id/cancel') @HttpCode(200)
  cancelVisit(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @IdempotencyKey() key: string, @Body(new Zod(visitCancel)) body: z.output<typeof visitCancel>) {
    return this.service.cancelVisit(ctx, key, id, body);
  }

  @Staff('loyalty.adjust') @Doc('Ajuste manual de carimbos, pontos ou cashback, com justificativa', { body: adjustmentCreate, idempotent: true })
  @Post('loyalty/adjustments')
  adjust(@Ctx() ctx: TenantCtx, @IdempotencyKey() key: string, @Body(new Zod(adjustmentCreate)) body: z.output<typeof adjustmentCreate>) {
    return this.service.adjust(ctx, key, body);
  }

  @Staff('reward.redeem') @Doc('Reservar recompensa por 10 minutos', { body: redemptionReserve, idempotent: true })
  @Post('redemptions/reserve')
  async reserve(@Ctx() ctx: TenantCtx, @IdempotencyKey() key: string, @Body(new Zod(redemptionReserve)) body: z.output<typeof redemptionReserve>) {
    await rateLimit(this.db, 'redeem', ctx.staffId, 200, 600);
    return this.service.reserve(ctx, key, body);
  }

  @Staff('reward.redeem') @Doc('Trocar pontos por recompensa, reservando por 10 minutos', { body: exchangeCreate, idempotent: true })
  @Post('redemptions/exchange')
  async exchange(@Ctx() ctx: TenantCtx, @IdempotencyKey() key: string, @Body(new Zod(exchangeCreate)) body: z.output<typeof exchangeCreate>) {
    await rateLimit(this.db, 'redeem', ctx.staffId, 200, 600);
    return this.service.exchange(ctx, key, body);
  }

  @Staff('reward.redeem') @Doc('Confirmar resgate', { body: redemptionConfirm, idempotent: true })
  @Post('redemptions/:id/confirm') @HttpCode(200)
  confirm(@Ctx() ctx: TenantCtx, @IdempotencyKey() key: string, @Param('id', Id) id: string, @Body(new Zod(redemptionConfirm)) body: z.output<typeof redemptionConfirm>) {
    return this.service.confirm(ctx, key, id, body);
  }

  @Staff('reward.redeem') @Doc('Cancelar reserva', { idempotent: true })
  @Post('redemptions/:id/cancel') @HttpCode(200)
  cancel(@Ctx() ctx: TenantCtx, @IdempotencyKey() key: string, @Param('id', Id) id: string) {
    return this.service.cancel(ctx, key, id);
  }
}
