/** Integrações de PDV, loja virtual e API: recepção de eventos, chaves, conciliação e webhooks de saída. */
import { createHmac, randomBytes } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Inject, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  type Credential, credentialInput, deliveryQuery, EVENT_SCOPE, eventDismiss, eventQuery, type EventReceipt, eventReprocess, type EventResult, type EventStatus, type Integration as IntegrationView, INTEGRATION_SCOPES, type IntegrationCustomer,
  integrationEvent, type IntegrationEventInput, type IntegrationEventType, type IntegrationEventView, integrationInput, integrationLookup, type IntegrationScope, type IntegrationType, integrationUpdate, type NewCredential, type NewWebhookSecret,
  normalizePhone, type Page, purchaseCreate, WALLET_CODE_LENGTH, type WebhookDelivery, type WebhookEndpoint, webhookInput, webhookUpdate,
} from '@club/contracts';
import { Db, type integration_credentials, type integration_events, Prisma, type tenant_customers, type Tx } from '@club/db';
import { assertRoom, cardPrograms, customerBalances, customerGrants, DomainConflict, firstName, seal, webhookSettings, webhookUrlProblem } from '@club/domain';
import type { z } from 'zod';
import { assertUnit, Ctx, Integration, type IntegrationCtx, integrationCtx, Requires, Staff, type TenantCtx } from './access.ts';
import { AttendanceService, codeHash, plainCode } from './attendance.ts';
import { ApiException, audit, conflict, cursorFilter, Doc, ENV, type Env, Id, invalid, iso, newToken, notFound, page, rateLimit, sha256, Zod } from './core.ts';
import { PurchasesService } from './purchases.ts';

const DAY = 86_400_000;
const MAX_AGE = 30 * DAY;

/**
 * Tradução do formato de origem para o contrato v1. Hoje todos usam o próprio contrato: nenhum fornecedor foi definido.
 */
const ADAPTERS: Record<IntegrationType, { homologated: boolean; note: string | null }> = {
  api: { homologated: true, note: null },
  pos: { homologated: false, note: 'Usa o contrato padrão. Cada PDV precisa ser homologado com o fornecedor.' },
  ecommerce: { homologated: false, note: 'Usa o contrato padrão. Cada loja virtual precisa ser homologada com o fornecedor.' },
};

/** Falta uma informação que pode chegar depois ou ser completada pela equipe. */
class Pending extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}
const rejected = (code: string, message: string) => new ApiException(409, code, message);
type CustomerRef = { id: string } | { code: string } | { phone: string } | undefined;
type Outcome = { status: EventStatus; code: string | null; reason: string | null; result: EventResult | null; customerId: string | null };

const hintOf = (c: CustomerRef) => (!c || 'id' in c ? null : 'code' in c ? 'código do cartão' : `telefone final ${c.phone.replace(/\D/g, '').slice(-4)}`);
const referenceOf = (e: IntegrationEventInput) => ('externalId' in e.data ? e.data.externalId : 'grantId' in e.data ? e.data.grantId : e.data.redemptionId);
/** O que fica guardado: sem telefone nem código do cliente. */
function stored(e: IntegrationEventInput): Prisma.InputJsonObject {
  const { customer: _, ...rest } = { customer: undefined, ...e };
  if (rest.type !== 'reward.redeemed') return rest;
  return { ...rest, data: { redemptionId: rest.data.redemptionId } };
}
const receipt = (e: integration_events): EventReceipt => ({
  eventId: e.event_id, type: e.type as IntegrationEventType, status: e.status as EventStatus, test: e.test, code: e.reason_code, reason: e.reason, result: e.result as EventResult | null,
});

@Injectable()
export class IntegrationsService {
  constructor(
    @Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env,
    @Inject(AttendanceService) private readonly attendance: AttendanceService, @Inject(PurchasesService) private readonly purchases: PurchasesService,
  ) {}

  private async customerBy(tx: Tx, ctx: TenantCtx, ref: NonNullable<CustomerRef>): Promise<tenant_customers | null> {
    if ('id' in ref) return tx.tenant_customers.findUnique({ where: { id: ref.id } });
    if ('phone' in ref) {
      const phone = normalizePhone(ref.phone);
      return phone ? tx.tenant_customers.findUnique({ where: { tenant_id_phone: { tenant_id: ctx.tenantId, phone } } }) : null;
    }
    const code = plainCode(ref.code);
    if (code.length === WALLET_CODE_LENGTH) return (await tx.wallet_passes.findFirst({ where: { code, status: 'active' }, include: { customer: true } }))?.customer ?? null;
    const found = await tx.identification_codes.findUnique({ where: { tenant_id_code_hash: { tenant_id: ctx.tenantId, code_hash: codeHash(this.env, ctx.tenantId, code) } }, include: { customer: true } });
    return found && !found.used_at && found.expires_at > new Date() ? found.customer : null;
  }

  async lookup(ctx: IntegrationCtx, ref: NonNullable<CustomerRef>): Promise<IntegrationCustomer> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const c = await this.customerBy(tx, ctx, ref);
      // Mesma resposta para telefone desconhecido, código vencido ou cliente de outra empresa.
      if (!c || c.anonymized_at) throw new ApiException(404, 'NOT_FOUND', 'Nenhum cliente deste clube com esta identificação.');
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'customer.identified', resource: 'tenant_customers', resourceId: c.id, data: { by: Object.keys(ref)[0]! } });
      return {
        id: c.id, firstName: firstName(c.name), status: c.status,
        balances: (await customerBalances(tx, c.id)).map((b) => ({ program: b.name, type: b.type, available: b.available })),
        stamps: (await cardPrograms(tx, c.id)).map((p) => ({ program: p.name, progress: p.progress, target: p.target })),
        rewards: (await customerGrants(tx, c.id)).filter((g) => g.status === 'available' || g.status === 'reserved').map((g) => ({ grantId: g.id, name: g.rewardName, expiresAt: g.expiresAt, reserved: g.status === 'reserved' })),
      };
    });
  }

  /** Guarda o evento e aplica o efeito na mesma transação. Repetir o mesmo evento devolve o que já foi guardado. */
  async receive(ctx: IntegrationCtx, event: IntegrationEventInput): Promise<EventReceipt> {
    const { customer }: { customer?: CustomerRef } = 'customer' in event ? { customer: event.customer } : {};
    // Com chave: um hash simples deixaria adivinhar o telefone a partir do resto do evento.
    const hash = createHmac('sha256', this.env.SESSION_SECRET).update(`${ctx.tenantId}:${JSON.stringify(event)}`).digest('hex');
    const result = await this.db.tenant(ctx.tenantId, async (tx) => {
      const [row] = await tx.integration_events.createManyAndReturn({
        data: {
          tenant_id: ctx.tenantId, integration_id: ctx.integrationId, event_id: event.id, test: ctx.test, type: event.type, reference: referenceOf(event), request_hash: hash, payload: stored(event),
          customer_hint: hintOf(customer), occurred_at: new Date(event.occurredAt),
        }, skipDuplicates: true,
      });
      if (row) return receipt(await this.settle(tx, ctx, row, event, customer, true));
      const previous = await tx.integration_events.findUniqueOrThrow({ where: { integration_id_test_event_id: { integration_id: ctx.integrationId, test: ctx.test, event_id: event.id } } });
      if (previous.request_hash !== hash) throw conflict('EVENT_CONFLICT', 'Este identificador de evento já foi usado com outros dados.');
      return receipt(previous);
    });
    await this.db.tenant(ctx.tenantId, (tx) => tx.integrations.updateMany({ where: { id: ctx.integrationId, OR: [{ last_event_at: null }, { last_event_at: { lt: new Date(Date.now() - 60_000) } }] }, data: { last_event_at: new Date() } }));
    return result;
  }

  /** Executa com ponto de retorno: recusa e teste desfazem o efeito, mas o registro do evento fica. */
  private async settle(tx: Tx, ctx: IntegrationCtx, row: integration_events, event: IntegrationEventInput, customer: CustomerRef, checkAge: boolean): Promise<integration_events> {
    // Venda e estorno da mesma referência, vindos em paralelo, entram um de cada vez.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${row.integration_id}:${row.test}:${row.reference}`}, 0))::text`;
    await tx.$executeRaw`SAVEPOINT integration_event`;
    let out: Outcome;
    try {
      if (row.test) await this.replaySale(tx, ctx, row);
      out = { status: 'processed', code: null, reason: null, ...(await this.apply(tx, ctx, event, customer, checkAge)) };
      if (row.test) await tx.$executeRaw`ROLLBACK TO SAVEPOINT integration_event`;
    } catch (e) {
      const known = e instanceof Pending || e instanceof DomainConflict || (e instanceof ApiException && e.getStatus() < 500);
      if (!known) throw e;
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT integration_event`;
      const reason = e instanceof ApiException && e.fieldErrors ? Object.values(e.fieldErrors)[0]! : e.message;
      out = { status: e instanceof Pending ? 'pending' : 'rejected', code: e.code, reason, result: null, customerId: null };
    }
    const saved = await tx.integration_events.update({
      where: { id: row.id },
      data: { status: out.status, reason_code: out.code, reason: out.reason, result: (out.result as Prisma.InputJsonObject | null) ?? Prisma.DbNull, tenant_customer_id: out.customerId ?? row.tenant_customer_id, processed_at: out.status === 'processed' ? new Date() : null },
    });
    // Cancelamento ou estorno que chegou antes da venda estava esperando por ela.
    if (saved.status === 'processed' && saved.type === 'purchase.confirmed' && !saved.test) {
      const waiting = await tx.integration_events.findMany({ where: { integration_id: row.integration_id, test: false, reference: row.reference, status: 'pending', type: { in: ['purchase.cancelled', 'purchase.refunded'] } }, orderBy: [{ occurred_at: 'asc' }, { id: 'asc' }] });
      for (const w of waiting) await this.settle(tx, ctx, w, w.payload as unknown as IntegrationEventInput, undefined, false);
    }
    return saved;
  }

  /** No teste nada fica gravado: para testar um estorno, a venda de teste é refeita antes, dentro do mesmo ponto de retorno. */
  private async replaySale(tx: Tx, ctx: IntegrationCtx, row: integration_events) {
    if (row.type !== 'purchase.cancelled' && row.type !== 'purchase.refunded') return;
    const earlier = await tx.integration_events.findMany({ where: { integration_id: row.integration_id, test: true, reference: row.reference, status: 'processed', id: { not: row.id } }, orderBy: { id: 'asc' } });
    for (const e of earlier) await this.apply(tx, ctx, e.payload as unknown as IntegrationEventInput, e.tenant_customer_id ? { id: e.tenant_customer_id } : undefined, false);
  }

  private async unitOf(tx: Tx, ctx: IntegrationCtx, unitId: string | undefined): Promise<string> {
    const units = await tx.units.findMany({ where: { status: 'active', ...(!ctx.allUnits && { id: { in: ctx.unitIds } }) }, select: { id: true }, take: 2 });
    if (!unitId) {
      if (units.length !== 1) throw rejected('UNIT_REQUIRED', 'Informe unitId: esta integração atende mais de uma unidade.');
      return units[0]!.id;
    }
    if (!ctx.allUnits && !ctx.unitIds.includes(unitId)) throw rejected('UNIT_NOT_ALLOWED', 'Esta integração não atende a unidade informada.');
    return unitId;
  }
  private async customerOf(tx: Tx, ctx: IntegrationCtx, ref: CustomerRef): Promise<tenant_customers> {
    if (!ref) throw new Pending('CUSTOMER_MISSING', 'O evento não diz quem é o cliente. Escolha o cliente ou descarte.');
    const c = await this.customerBy(tx, ctx, ref);
    if (!c || c.anonymized_at) throw new Pending('CUSTOMER_UNKNOWN', 'Nenhum cliente do clube com esta identificação. Escolha o cliente ou descarte.');
    return c;
  }
  private async sale(tx: Tx, ctx: IntegrationCtx, source: string, externalId: string) {
    const purchase = await tx.purchases.findUnique({ where: { tenant_id_source_external_id: { tenant_id: ctx.tenantId, source, external_id: externalId } } });
    if (!purchase) throw new Pending('SALE_NOT_RECEIVED', 'A venda ainda não foi registrada. Este evento é aplicado assim que ela for.');
    return purchase;
  }

  /** Regras iguais às do atendimento: mesmos serviços, limites, alertas, auditoria e eventos. */
  private async apply(tx: Tx, ctx: IntegrationCtx, e: IntegrationEventInput, ref: CustomerRef, checkAge: boolean): Promise<{ result: EventResult; customerId: string | null }> {
    const at = Date.parse(e.occurredAt);
    if (at > Date.now() + 10 * 60_000) throw rejected('FUTURE_EVENT', 'O evento está no futuro. Confira o relógio e o fuso da origem.');
    if (checkAge && at < Date.now() - MAX_AGE) throw rejected('EVENT_TOO_OLD', 'O evento tem mais de 30 dias. Confira e reprocesse pelo painel.');
    const source = `integration:${ctx.integrationId}`;
    switch (e.type) {
      case 'purchase.confirmed': {
        const { externalId, amountCents, ineligibleCents, items, registerVisit } = e.data;
        const known = await tx.purchases.findUnique({ where: { tenant_id_source_external_id: { tenant_id: ctx.tenantId, source, external_id: externalId } } });
        if (known) {
          if (Number(known.gross_cents) !== amountCents) throw rejected('SALE_CONFLICT', 'Esta venda já foi registrada com outro valor.');
          const first = await tx.integration_events.findFirst({ where: { integration_id: ctx.integrationId, test: ctx.test, reference: externalId, type: e.type, status: 'processed' }, orderBy: { id: 'asc' } });
          return { result: { purchaseId: known.id, duplicateOf: first?.event_id ?? externalId }, customerId: known.tenant_customer_id };
        }
        const unitId = await this.unitOf(tx, ctx, e.unitId);
        const customer = await this.customerOf(tx, ctx, ref);
        const body = purchaseCreate.parse({ customerId: customer.id, unitId, registerVisit, ...(items ? { items } : { grossCents: amountCents, ineligibleCents }) });
        const opened = await this.purchases.createIn(tx, ctx, body, { source, externalId });
        const { purchase, stamps } = await this.purchases.confirmIn(tx, ctx, opened.id, {});
        const earned = [
          ...purchase.earnings.filter((x) => x.amount).map((x) => ({ program: x.name, type: x.type, amount: x.amount })), ...stamps.filter((s) => s.stamps).map((s) => ({ program: s.name, type: 'stamp' as const, amount: s.stamps })),
        ];
        return { result: { purchaseId: purchase.id, earned }, customerId: customer.id };
      }
      case 'purchase.cancelled': case 'purchase.refunded': {
        const purchase = await this.sale(tx, ctx, source, e.data.externalId);
        const refundId = e.type === 'purchase.refunded' ? e.data.refundId : 'cancelled';
        const known = await tx.refunds.findFirst({ where: { purchase_id: purchase.id, external_id: refundId } });
        if (known) {
          if (e.type === 'purchase.refunded' && Number(known.amount_cents) !== e.data.amountCents) throw rejected('REFUND_CONFLICT', 'Este estorno já foi registrado com outro valor.');
          return { result: { purchaseId: purchase.id, refundId: known.id, duplicateOf: refundId }, customerId: purchase.tenant_customer_id };
        }
        const r = await this.purchases.refundIn(tx, ctx, purchase.id, { externalId: refundId, reason: e.data.reason, ...(e.type === 'purchase.refunded' && { amountCents: e.data.amountCents }) }, e.type);
        return { result: { purchaseId: purchase.id, refundId: r.refundId }, customerId: purchase.tenant_customer_id };
      }
      case 'visit.confirmed': {
        const known = await tx.visits.findUnique({ where: { tenant_id_source_external_id: { tenant_id: ctx.tenantId, source, external_id: e.data.externalId } } });
        if (known) return { result: { visitId: known.id, duplicateOf: e.data.externalId }, customerId: known.tenant_customer_id };
        const unitId = await this.unitOf(tx, ctx, e.unitId);
        const customer = await this.customerOf(tx, ctx, ref);
        const v = await this.attendance.visitIn(tx, ctx, { customerId: customer.id, unitId }, { source, externalId: e.data.externalId });
        return { result: { visitId: v.visitId, earned: v.programs.filter((p) => p.stamps).map((p) => ({ program: p.name, type: 'stamp', amount: p.stamps })) }, customerId: customer.id };
      }
      case 'reward.reserved': {
        const r = await this.attendance.reserveIn(tx, ctx, { grantId: e.data.grantId, unitId: await this.unitOf(tx, ctx, e.unitId) });
        return { result: { redemptionId: r.id }, customerId: null };
      }
      case 'reward.redeemed': case 'reward.cancelled': {
        const { redemptionId } = e.data;
        // A integração só encerra a reserva que ela mesma abriu: não mexe no resgate em andamento no balcão.
        if (!(await tx.redemptions.count({ where: { id: redemptionId, reserved_by: ctx.integrationId } }))) throw notFound('Resgate');
        if (e.type === 'reward.redeemed') await this.attendance.confirmIn(tx, ctx, redemptionId, { customerCode: e.data.customerCode });
        else await this.attendance.cancelIn(tx, ctx, redemptionId);
        return { result: { redemptionId }, customerId: null };
      }
    }
  }

  // ---------- Conciliação ----------
  /** O contexto da integração, para agir pelo painel com as mesmas regras e a mesma origem. */
  async contextOf(tx: Tx, ctx: TenantCtx, integrationId: string, test: boolean): Promise<IntegrationCtx> {
    const integration = await tx.integrations.findUnique({ where: { id: integrationId }, include: { units: true } });
    if (!integration || integration.status === 'archived') throw notFound('Integração');
    const tenant = await tx.tenants.findUniqueOrThrow({ where: { id: ctx.tenantId } });
    return integrationCtx(tenant, integration, { test, scopes: INTEGRATION_SCOPES, features: ctx.features, requestId: ctx.actor.requestId });
  }

  private async locked(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM integration_events WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.integration_events.findUnique({ where: { id }, include: { integration: true, customer: true } });
    if (!row) throw notFound('Evento');
    return row;
  }
  reprocess(ctx: TenantCtx, id: string, body: z.output<typeof eventReprocess>): Promise<IntegrationEventView> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const row = await this.locked(tx, id);
      const allowed = actionsOf(row);
      if (!allowed.includes(body.customerId ? 'link' : 'reprocess')) throw conflict('EVENT_CLOSED', 'Este evento não pode ser reprocessado.');
      const integration = await this.contextOf(tx, ctx, row.integration_id, false);
      await tx.integration_events.update({ where: { id }, data: { attempts: { increment: 1 } } });
      const customerId = body.customerId ?? row.tenant_customer_id;
      if (body.customerId && !(await tx.tenant_customers.count({ where: { id: body.customerId, anonymized_at: null } }))) throw invalid('customerId', 'Cliente não encontrado');
      await this.settle(tx, integration, row, row.payload as unknown as IntegrationEventInput, customerId ? { id: customerId } : undefined, false);
      const saved = await this.locked(tx, id);
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'integration.event_reprocessed', resource: 'integration_events', resourceId: id, data: { status: saved.status, ...(body.customerId && { customerId: body.customerId }) } });
      return viewEvent(saved);
    });
  }
  dismiss(ctx: TenantCtx, id: string, { reason }: z.output<typeof eventDismiss>): Promise<IntegrationEventView> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      if (!actionsOf(await this.locked(tx, id)).includes('dismiss')) throw conflict('EVENT_CLOSED', 'Este evento já foi encerrado.');
      await tx.integration_events.update({ where: { id }, data: { status: 'dismissed', reason_code: 'DISMISSED', reason } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'integration.event_dismissed', resource: 'integration_events', resourceId: id, data: { reason } });
      return viewEvent(await this.locked(tx, id));
    });
  }
}

function actionsOf(e: Pick<integration_events, 'status' | 'test' | 'type'>): IntegrationEventView['actions'] {
  if (e.test || (e.status !== 'pending' && e.status !== 'rejected')) return [];
  if (e.type === 'purchase.confirmed' || e.type === 'visit.confirmed') return ['link', 'reprocess', 'dismiss'];
  // A reserva vale minutos: refazer depois entregaria algo que o cliente não está pedindo.
  return e.type.startsWith('reward.') ? ['dismiss'] : ['reprocess', 'dismiss'];
}
const viewEvent = (e: Prisma.integration_eventsGetPayload<{ include: { integration: true; customer: true } }>): IntegrationEventView => ({
  id: e.id, integration: { id: e.integration.id, name: e.integration.name }, eventId: e.event_id, type: e.type as IntegrationEventType, reference: e.reference, test: e.test, status: e.status as EventStatus, code: e.reason_code, reason: e.reason,
  amountCents: (e.payload as { data: { amountCents?: number } }).data.amountCents ?? null, customer: e.customer && { id: e.customer.id, name: e.customer.name }, customerHint: e.customer_hint, occurredAt: e.occurred_at.toISOString(), receivedAt: e.received_at.toISOString(),
  attempts: e.attempts, result: e.result as EventResult | null, actions: actionsOf(e),
});

@ApiTags('API de integração')
@ApiBearerAuth()
@Controller('integrations')
export class IntegrationApiController {
  constructor(@Inject(IntegrationsService) private readonly service: IntegrationsService) {}

  @Integration() @Doc('Receber um evento comercial. Repetir o mesmo id devolve o mesmo resultado. Com chave de teste, nada é gravado além do registro.', { body: integrationEvent })
  @Post('events') @HttpCode(200)
  receive(@Ctx() ctx: IntegrationCtx, @Body(new Zod(integrationEvent)) event: IntegrationEventInput) {
    const scope = EVENT_SCOPE[event.type];
    if (!ctx.scopes.has(scope)) throw new ApiException(403, 'SCOPE_REQUIRED', `Esta chave não tem a permissão ${scope}.`);
    return this.service.receive(ctx, event);
  }

  @Integration('customers.read') @Doc('Achar o cliente por código do cartão, telefone ou id, com saldos e recompensas', { body: integrationLookup })
  @Post('customers/lookup') @HttpCode(200)
  lookup(@Ctx() ctx: IntegrationCtx, @Body(new Zod(integrationLookup)) { customer }: z.output<typeof integrationLookup>) {
    return this.service.lookup(ctx, customer);
  }
}

const credentialView = (c: integration_credentials): Credential => {
  const now = new Date();
  return {
    id: c.id, test: c.test, prefix: c.prefix, scopes: c.scopes as IntegrationScope[], status: c.revoked_at && c.revoked_at <= now ? 'revoked' : c.expires_at && c.expires_at <= now ? 'expired' : 'active',
    expiresAt: iso(c.revoked_at ?? c.expires_at), lastUsedAt: iso(c.last_used_at), createdAt: c.created_at.toISOString(),
  };
};

@ApiTags('Integrações')
@Controller('tenant/integrations')
export class IntegrationsController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(IntegrationsService) private readonly service: IntegrationsService) {}

  private async views(tx: Tx, id?: string): Promise<IntegrationView[]> {
    const rows = await tx.integrations.findMany({ where: id ? { id } : { status: { not: 'archived' } }, include: { units: true, credentials: { orderBy: { created_at: 'desc' } } }, orderBy: { created_at: 'asc' } });
    const counts = await tx.integration_events.groupBy({ by: ['integration_id', 'status'], where: { test: false }, _count: true });
    const views: IntegrationView[] = [];
    for (const r of rows) {
      const of = (status: EventStatus) => counts.find((c) => c.integration_id === r.id && c.status === status)?._count ?? 0;
      const credentials = r.credentials.map(credentialView);
      const active = credentials.filter((c) => c.status === 'active');
      const last = await tx.integration_events.findFirst({ where: { integration_id: r.id, test: false, status: { not: 'dismissed' } }, orderBy: { received_at: 'desc' } });
      const adapter = ADAPTERS[r.type as IntegrationType];
      views.push({
        id: r.id, type: r.type as IntegrationType, name: r.name, status: r.status as IntegrationView['status'], allUnits: r.all_units, unitIds: r.units.map((u) => u.unit_id), lastEventAt: iso(r.last_event_at),
        health: !active.length ? 'disconnected' : last?.status === 'rejected' ? 'error' : last && active.some((c) => !c.test) ? 'live' : 'test',
        homologated: adapter.homologated, contractNote: adapter.note, credentials, counts: { processed: of('processed'), pending: of('pending'), rejected: of('rejected') },
      });
    }
    return views;
  }
  private async setUnits(tx: Tx, ctx: TenantCtx, id: string, scope: { allUnits: boolean; unitIds: string[] }) {
    const ids = scope.allUnits ? [] : [...new Set(scope.unitIds)];
    if (ctx.allUnits) {
      if ((await tx.units.count({ where: { id: { in: ids } } })) !== ids.length) throw invalid('unitIds', 'Unidade não encontrada');
    } else if (scope.allUnits) throw invalid('unitIds', 'Escolha entre as unidades em que você atua');
    else ids.forEach((unit) => assertUnit(ctx, unit));
    await tx.integration_units.deleteMany({ where: { integration_id: id } });
    await tx.integration_units.createMany({ data: ids.map((unit_id) => ({ tenant_id: ctx.tenantId, integration_id: id, unit_id })) });
  }
  private async find(tx: Tx, id: string) {
    const found = await tx.integrations.findUnique({ where: { id } });
    if (!found || found.status === 'archived') throw notFound('Integração');
    return found;
  }

  @Staff('integration.manage') @Doc('Integrações, chaves e situação')
  @Get()
  list(@Ctx() ctx: TenantCtx) {
    return this.db.tenant(ctx.tenantId, (tx) => this.views(tx));
  }

  @Requires('integrations')
  @Staff('integration.manage') @Doc('Criar integração. Ainda sem chave, não recebe nada.', { body: integrationInput })
  @Post()
  create(@Ctx() ctx: TenantCtx, @Body(new Zod(integrationInput)) body: z.output<typeof integrationInput>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      await assertRoom(tx, ctx.tenantId, 'integrations');
      const { id } = await tx.integrations.create({ data: { tenant_id: ctx.tenantId, type: body.type, name: body.name, all_units: body.allUnits } });
      await this.setUnits(tx, ctx, id, body);
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'integration.created', resource: 'integrations', resourceId: id, data: { type: body.type } });
      return (await this.views(tx, id))[0]!;
    });
  }

  @Staff('integration.manage') @Doc('Renomear, trocar unidades, pausar ou arquivar. Arquivar revoga as chaves.', { body: integrationUpdate })
  @Patch(':id')
  update(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(integrationUpdate)) body: z.output<typeof integrationUpdate>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      await this.find(tx, id);
      if (body.units) await this.setUnits(tx, ctx, id, body.units);
      await tx.integrations.update({ where: { id }, data: { ...(body.name && { name: body.name }), ...(body.status && { status: body.status }), ...(body.units && { all_units: body.units.allUnits }) } });
      const now = new Date();
      if (body.status === 'archived') await tx.integration_credentials.updateMany({ where: { integration_id: id, OR: [{ revoked_at: null }, { revoked_at: { gt: now } }] }, data: { revoked_at: now } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'integration.updated', resource: 'integrations', resourceId: id, data: { ...(body.status && { status: body.status }), fields: Object.keys(body) } });
      return (await this.views(tx, id))[0]!;
    });
  }

  @Requires('integrations')
  @Staff('integration.manage') @Doc('Gerar chave, nova ou em troca de outra. A chave aparece só nesta resposta.', { body: credentialInput })
  @Post(':id/credentials')
  async issue(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(credentialInput)) body: z.output<typeof credentialInput>): Promise<NewCredential> {
    await rateLimit(this.db, 'integration-credential', ctx.tenantId, 50, 86_400);
    const key = `ack_${body.test ? 'test' : 'live'}_${newToken()}`;
    return this.db.tenant(ctx.tenantId, async (tx) => {
      await this.find(tx, id);
      if (body.replaces) {
        const { count } = await tx.integration_credentials.updateMany({ where: { id: body.replaces, integration_id: id, test: body.test, revoked_at: null }, data: { revoked_at: new Date(Date.now() + body.overlapHours * 3_600_000) } });
        if (!count) throw notFound('Chave ativa');
      }
      const created = await tx.integration_credentials.create({
        data: { tenant_id: ctx.tenantId, integration_id: id, test: body.test, prefix: key.slice(0, 14), key_hash: sha256(key), scopes: [...new Set(body.scopes)], expires_at: body.expiresInDays ? new Date(Date.now() + body.expiresInDays * DAY) : null, created_by: ctx.staffId },
      });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'integration.key_created', resource: 'integration_credentials', resourceId: created.id, data: { integrationId: id, test: body.test, scopes: body.scopes, ...(body.replaces && { replaces: body.replaces }) } });
      return { ...credentialView(created), key };
    });
  }

  @Staff('integration.manage') @Doc('Revogar chave agora')
  @Post('credentials/:id/revoke') @HttpCode(200)
  revoke(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const now = new Date();
      const { count } = await tx.integration_credentials.updateMany({ where: { id, OR: [{ revoked_at: null }, { revoked_at: { gt: now } }] }, data: { revoked_at: now } });
      if (!count) throw notFound('Chave ativa');
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'integration.key_revoked', resource: 'integration_credentials', resourceId: id });
      return { ok: true };
    });
  }

  @Requires('integrations')
  @Staff('integration.manage', 'loyalty.issue') @Doc('Simular um evento pelo painel: calcula tudo e desfaz. Nada muda para o cliente.', { body: integrationEvent })
  @Post(':id/test') @HttpCode(200)
  async test(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(integrationEvent)) event: IntegrationEventInput) {
    await rateLimit(this.db, 'integration-test', ctx.staffId, 60, 600);
    return this.service.receive(await this.db.tenant(ctx.tenantId, (tx) => this.service.contextOf(tx, ctx, id, true)), event);
  }

  @Staff('integration.manage') @Doc('Eventos recebidos, do mais recente ao mais antigo', { query: eventQuery })
  @Get('events')
  events(@Ctx() ctx: TenantCtx, @Query(new Zod(eventQuery)) q: z.output<typeof eventQuery>): Promise<Page<IntegrationEventView>> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const rows = await tx.integration_events.findMany({
        where: { ...cursorFilter(q.cursor), ...(q.integrationId && { integration_id: q.integrationId }), ...(q.status && { status: q.status }), ...(q.test !== undefined && { test: q.test }) },
        orderBy: { id: 'desc' }, take: q.limit + 1, include: { integration: true, customer: true },
      });
      return page(rows, q.limit, viewEvent);
    });
  }

  @Staff('integration.manage', 'loyalty.issue') @Doc('Reprocessar evento parado, com ou sem escolher o cliente', { body: eventReprocess })
  @Post('events/:id/reprocess') @HttpCode(200)
  reprocess(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(eventReprocess)) body: z.output<typeof eventReprocess>) {
    return this.service.reprocess(ctx, id, body);
  }

  @Staff('integration.manage') @Doc('Descartar evento parado, com motivo', { body: eventDismiss })
  @Post('events/:id/dismiss') @HttpCode(200)
  dismiss(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(eventDismiss)) body: z.output<typeof eventDismiss>) {
    return this.service.dismiss(ctx, id, body);
  }
}

@ApiTags('Webhooks de saída')
@Controller('tenant/webhooks')
export class OutgoingWebhooksController {
  private readonly settings: ReturnType<typeof webhookSettings>;
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) env: Env) {
    this.settings = webhookSettings(env);
  }

  private check(url: string) {
    const problem = webhookUrlProblem(url, this.settings.local);
    if (problem) throw invalid('url', problem);
  }
  private newSecret(tenantId: string) {
    const secret = `whsec_${randomBytes(32).toString('base64url')}`;
    return { secret, sealed: seal(this.settings.credentialsKey, tenantId, secret) };
  }
  private async find(tx: Tx, id: string) {
    const found = await tx.webhook_endpoints.findUnique({ where: { id } });
    if (!found || found.status === 'archived') throw notFound('Webhook');
    return found;
  }

  @Staff('integration.manage') @Doc('Endereços que recebem eventos')
  @Get()
  list(@Ctx() ctx: TenantCtx): Promise<WebhookEndpoint[]> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const rows = await tx.webhook_endpoints.findMany({ where: { status: { not: 'archived' } }, orderBy: { created_at: 'asc' } });
      const counts = await tx.webhook_deliveries.groupBy({ by: ['endpoint_id', 'status'], where: { status: { in: ['pending', 'failed'] } }, _count: true });
      const of = (id: string, status: string) => counts.find((c) => c.endpoint_id === id && c.status === status)?._count ?? 0;
      return rows.map((r) => ({
        id: r.id, url: r.url, events: r.events as IntegrationEventType[], status: r.status as WebhookEndpoint['status'], previousSecretUntil: r.previous_until && r.previous_until > new Date() ? iso(r.previous_until) : null,
        lastSuccessAt: iso(r.last_success_at), lastErrorAt: iso(r.last_error_at), lastError: r.last_error, counts: { pending: of(r.id, 'pending'), failed: of(r.id, 'failed') },
      }));
    });
  }

  @Requires('webhooks')
  @Staff('integration.manage') @Doc('Cadastrar endereço. O segredo de assinatura aparece só nesta resposta.', { body: webhookInput })
  @Post()
  create(@Ctx() ctx: TenantCtx, @Body(new Zod(webhookInput)) body: z.output<typeof webhookInput>): Promise<NewWebhookSecret> {
    this.check(body.url);
    const { secret, sealed } = this.newSecret(ctx.tenantId);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT tenant_id FROM subscriptions WHERE tenant_id = ${ctx.tenantId}::uuid FOR UPDATE`;
      if ((await tx.webhook_endpoints.count({ where: { status: { not: 'archived' } } })) >= 10) throw conflict('TOO_MANY_WEBHOOKS', 'Use até 10 endereços.');
      const { id } = await tx.webhook_endpoints.create({ data: { tenant_id: ctx.tenantId, url: body.url, events: [...new Set(body.events)], secret: sealed } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'webhook.created', resource: 'webhook_endpoints', resourceId: id, data: { host: new URL(body.url).host, events: body.events } });
      return { id, secret };
    });
  }

  @Staff('integration.manage') @Doc('Alterar endereço ou eventos, pausar ou arquivar. Eventos ocorridos durante a pausa não são enviados depois.', { body: webhookUpdate })
  @Patch(':id')
  update(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(webhookUpdate)) body: z.output<typeof webhookUpdate>) {
    if (body.url) this.check(body.url);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      await this.find(tx, id);
      await tx.webhook_endpoints.update({ where: { id }, data: { ...(body.url && { url: body.url }), ...(body.events && { events: [...new Set(body.events)] }), ...(body.status && { status: body.status }) } });
      if (body.status === 'archived') await tx.webhook_deliveries.updateMany({ where: { endpoint_id: id, status: 'pending' }, data: { status: 'cancelled' } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'webhook.updated', resource: 'webhook_endpoints', resourceId: id, data: { ...(body.status && { status: body.status }), ...(body.url && { host: new URL(body.url).host }), ...(body.events && { events: body.events }) } });
      return { ok: true };
    });
  }

  @Staff('integration.manage') @Doc('Trocar o segredo. O anterior também assina por 24 horas.')
  @Post(':id/secret') @HttpCode(200)
  rotate(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string): Promise<NewWebhookSecret> {
    const { secret, sealed } = this.newSecret(ctx.tenantId);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const before = await this.find(tx, id);
      await tx.webhook_endpoints.update({ where: { id }, data: { secret: sealed, previous_secret: before.secret, previous_until: new Date(Date.now() + DAY) } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'webhook.secret_rotated', resource: 'webhook_endpoints', resourceId: id });
      return { id, secret };
    });
  }

  @Requires('webhooks')
  @Staff('integration.manage') @Doc('Enviar um evento de teste, webhook.ping')
  @Post(':id/ping') @HttpCode(202)
  async ping(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string) {
    await rateLimit(this.db, 'webhook-ping', ctx.tenantId, 30, 3600);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      if ((await this.find(tx, id)).status !== 'active') throw conflict('WEBHOOK_PAUSED', 'Retome o webhook antes de testar.');
      const now = new Date();
      const { id: deliveryId } = await tx.webhook_deliveries.create({ data: { tenant_id: ctx.tenantId, endpoint_id: id, event_id: crypto.randomUUID(), type: 'webhook.ping', payload: { message: 'Teste do Adapter Club' }, event_at: now } });
      return { deliveryId };
    });
  }

  @Staff('integration.manage') @Doc('Entregas, da mais recente à mais antiga', { query: deliveryQuery })
  @Get('deliveries')
  deliveries(@Ctx() ctx: TenantCtx, @Query(new Zod(deliveryQuery)) q: z.output<typeof deliveryQuery>): Promise<Page<WebhookDelivery>> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const rows = await tx.webhook_deliveries.findMany({ where: { ...cursorFilter(q.cursor), ...(q.endpointId && { endpoint_id: q.endpointId }), ...(q.status && { status: q.status }) }, orderBy: { id: 'desc' }, take: q.limit + 1 });
      return page(rows, q.limit, (d) => ({
        id: d.id, endpointId: d.endpoint_id, eventId: d.event_id, type: d.type, status: d.status as WebhookDelivery['status'], attempts: d.attempts, responseStatus: d.response_status, error: d.last_error, createdAt: d.created_at.toISOString(),
        deliveredAt: iso(d.delivered_at), nextAttemptAt: d.status === 'pending' ? iso(d.next_attempt_at) : null,
      }));
    });
  }

  @Staff('integration.manage') @Doc('Enviar de novo uma entrega que falhou. O id do evento é o mesmo.')
  @Post('deliveries/:id/retry') @HttpCode(200)
  retry(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const { count } = await tx.webhook_deliveries.updateMany({ where: { id, status: 'failed', endpoint: { status: { not: 'archived' } } }, data: { status: 'pending', attempts: 0, next_attempt_at: new Date() } });
      if (!count) throw conflict('NOT_FAILED', 'Só uma entrega que falhou pode ser reenviada.');
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'webhook.retried', resource: 'webhook_deliveries', resourceId: id });
      return { ok: true };
    });
  }
}
