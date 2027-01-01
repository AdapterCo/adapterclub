/** Assinatura da empresa e administração da plataforma: planos, situação, suporte, filas e auditoria. */
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type AuditEntry, type Billing, billingCheckout, type ChannelState, type Feature, type Page, type Plan, planInput, type PlanLimits, planUpdate, platformAuditQuery, type PlatformOperations, platformStatus, type PlatformSummary, type PlatformTenant,
  type PlatformTenantDetail, platformTenantQuery, queueRetry, simulatedMessage, type SubscriptionStatus, subscriptionUpdate, supportAccess,
} from '@club/contracts';
import { Db, type plans, type Prisma, type Tx } from '@club/db';
import { applyBillingEvent, applyToTenant, billingFrom, type BillingProvider, changeSubscription, entitlements, lockSubscription, overridesOf, queueStates, usageOf, verifyPayload, type Wallets } from '@club/domain';
import type { Request } from 'express';
import { z } from 'zod';
import { Ctx, Platform, Staff, type StaffSessionCtx, type TenantCtx, Webhook, WhileSuspended } from './access.ts';
import { DevMessenger, Messenger } from './adapters.ts';
import { ApiException, audit, conflict, cursorFilter, Doc, ENV, type Env, Id, invalid, iso, notFound, page, rateLimit, Zod } from './core.ts';
import { WALLETS } from './wallets.ts';

const DAY = 86_400_000;
export const BILLING = Symbol('BILLING');
export const billingProvider = { provide: BILLING, useFactory: (env: Env) => billingFrom(env), inject: [ENV] };

const toPlan = (p: plans): Plan => ({
  id: p.id, name: p.name, description: p.description, priceCents: p.price_cents === null ? null : Number(p.price_cents), status: p.status as Plan['status'], isDefault: p.is_default, features: p.features as Feature[],
  limits: p.limits as PlanLimits, trialDays: p.trial_days, graceDays: p.grace_days,
});

@ApiTags('Assinatura')
@Controller('tenant/billing')
export class BillingController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(BILLING) private readonly provider: BillingProvider | null) {}

  @Staff('billing.manage') @Doc('Plano, uso e assinatura')
  @Get()
  get(@Ctx() ctx: TenantCtx): Promise<Billing> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const s = await tx.subscriptions.findUniqueOrThrow({ where: { tenant_id: ctx.tenantId }, include: { plan: true, pending_plan: true } });
      const rights = entitlements(s);
      // Sem cobrança ligada, a troca é combinada com a plataforma: não há o que escolher aqui.
      const plans = this.provider ? await tx.plans.findMany({ where: { status: 'active' }, orderBy: [{ price_cents: 'asc' }, { name: 'asc' }] }) : [];
      return {
        plan: toPlan(s.plan), status: s.status as SubscriptionStatus, periodStart: s.period_start.toISOString(), periodEnd: iso(s.period_end), graceUntil: iso(s.grace_until), features: [...rights.features],
        usage: await usageOf(tx, ctx.tenantId, rights), provider: this.provider ? 'sandbox' : 'off', pendingPlan: s.pending_plan && { id: s.pending_plan.id, name: s.pending_plan.name }, plans: plans.map(toPlan),
      };
    });
  }

  @WhileSuspended()
  @Staff('billing.manage') @Doc('Contratar ou renovar um plano. O plano só muda quando o provedor confirma. Hoje só existe o simulador.', { body: billingCheckout })
  @Post('checkout') @HttpCode(202)
  async checkout(@Ctx() ctx: TenantCtx, @Body(new Zod(billingCheckout)) { planId }: z.output<typeof billingCheckout>) {
    const { provider } = this;
    if (!provider) throw conflict('BILLING_OFF', 'A contratação pelo painel ainda não está disponível. Fale com a plataforma.');
    await rateLimit(this.db, 'checkout', ctx.tenantId, 20, 3600);
    const reference = crypto.randomUUID();
    const plan = await this.db.tenant(ctx.tenantId, async (tx) => {
      const chosen = await tx.plans.findUnique({ where: { id: planId } });
      if (chosen?.status !== 'active') throw invalid('planId', 'Este plano não está disponível');
      await lockSubscription(tx, ctx.tenantId);
      await tx.subscriptions.update({ where: { tenant_id: ctx.tenantId }, data: { pending_plan_id: planId, checkout_ref: reference } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'billing.checkout_started', resource: 'subscriptions', resourceId: ctx.tenantId, data: { planId, provider: provider.name } });
      return toPlan(chosen);
    });
    const { url } = await provider.checkout({ reference, planName: plan.name, priceCents: plan.priceCents });
    return { url, simulated: provider.name === 'sandbox' };
  }
}

const instant = z.iso.datetime({ offset: true }).optional();
const billingEvent = z.object({
  id: z.string().min(1).max(100), type: z.enum(['payment.confirmed', 'payment.pending', 'payment.overdue', 'subscription.cancelled']), occurredAt: z.iso.datetime({ offset: true }), reference: z.string().min(1).max(100),
  subscriptionRef: z.string().min(1).max(100).optional(), periodStart: instant, periodEnd: instant,
});

@ApiTags('Webhooks')
@Controller('webhooks/billing')
export class BillingWebhookController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env, @Inject(BILLING) private readonly provider: BillingProvider | null) {}

  /** Assinatura com instante: fora de 5 minutos é recusada. Dentro deles, o id do evento impede aplicar de novo. */
  @Webhook() @Doc('Avisos do provedor de cobrança, assinados')
  @Post() @HttpCode(200)
  receive(@Req() req: Request) {
    const raw: unknown = req.body;
    const secret = this.env.BILLING_WEBHOOK_SECRET;
    if (!this.provider || !secret || !Buffer.isBuffer(raw) || !verifyPayload(secret, raw.toString('utf8'), req.header('club-signature'))) throw new ApiException(401, 'INVALID_SIGNATURE', 'Assinatura inválida.');
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new ApiException(400, 'INVALID_PAYLOAD', 'Conteúdo inválido.');
    }
    return applyBillingEvent(this.db, this.provider.name, new Zod(billingEvent).transform(payload));
  }
}

const tenantInclude = { _count: { select: { units: true, customers: true, memberships: true } }, subscription: { include: { plan: true } } } satisfies Prisma.tenantsInclude;
const toTenant = (t: Prisma.tenantsGetPayload<{ include: typeof tenantInclude }>): PlatformTenant => ({
  id: t.id, name: t.name, status: t.status, suspendedBy: t.suspended_by as PlatformTenant['suspendedBy'], publicationStatus: t.publication_status, createdAt: t.created_at.toISOString(), counts: t._count,
  plan: { id: t.subscription!.plan.id, name: t.subscription!.plan.name }, subscription: t.subscription!.status as SubscriptionStatus, periodEnd: iso(t.subscription!.period_end),
});

@ApiTags('Plataforma')
@Controller('platform')
export class PlatformController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env, @Inject(WALLETS) private readonly wallets: Wallets, @Inject(Messenger) private readonly messenger: Messenger) {}

  private simulates() {
    return this.env.EMAIL_PROVIDER === 'dev' || this.env.OTP_PROVIDER === 'dev';
  }

  @Platform() @Doc('Indicadores somados de todas as empresas')
  @Get('summary')
  summary(): Promise<PlatformSummary> {
    return this.db.system(async (tx) => {
      const since = new Date(Date.now() - 30 * DAY);
      const tenants = await tx.tenants.groupBy({ by: ['status'], _count: true });
      const subscriptions = await tx.subscriptions.groupBy({ by: ['status'], _count: true });
      return {
        tenants: Object.fromEntries(tenants.map((t) => [t.status, t._count])), subscriptions: Object.fromEntries(subscriptions.map((s) => [s.status, s._count])),
        customers: await tx.tenant_customers.count({ where: { anonymized_at: null } }), visits30: await tx.visits.count({ where: { cancelled_at: null, occurred_at: { gte: since } } }), purchases30: await tx.purchases.count({ where: { confirmed_at: { gte: since } } }),
      };
    });
  }

  // ---------- Empresas ----------
  @Platform() @Doc('Empresas, com plano, assinatura e contagens, sem dados pessoais', { query: platformTenantQuery })
  @Get('tenants')
  async tenants(@Query(new Zod(platformTenantQuery)) q: z.output<typeof platformTenantQuery>): Promise<Page<PlatformTenant>> {
    const rows = await this.db.system((tx) => tx.tenants.findMany({
      where: { ...cursorFilter(q.cursor), ...(q.q && { name: { contains: q.q, mode: 'insensitive' } }), ...(q.status && { status: q.status }), ...(q.subscription && { subscription: { status: q.subscription } }) },
      orderBy: { id: 'desc' }, take: q.limit + 1, include: tenantInclude,
    }));
    return page(rows, q.limit, toTenant);
  }

  private async channels(tx: Tx, id: string): Promise<PlatformTenantDetail['channels']> {
    const connection = await tx.messaging_connections.findUnique({ where: { tenant_id: id } });
    const whatsapp: ChannelState = connection?.status !== 'active' ? 'disconnected' : connection.last_error ? 'error' : connection.provider === 'cloud' ? 'live' : 'test';
    const list: PlatformTenantDetail['channels'] = [{ name: 'WhatsApp', state: whatsapp, homologated: false }];
    for (const [key, name] of [['apple', 'Apple Wallet'], ['google', 'Google Wallet']] as const) {
      const wallet = this.wallets[key];
      const failing = wallet && (await tx.wallet_passes.count({ where: { tenant_id: id, provider: key, status: 'active', last_error: { not: null } } })) > 0;
      list.push({ name, state: this.wallets.problems[key] || failing ? 'error' : !wallet ? 'disconnected' : wallet.simulated ? 'test' : 'live', homologated: false });
    }
    const live = await tx.integration_events.findFirst({ where: { tenant_id: id, test: false }, orderBy: { received_at: 'desc' } });
    const keys = await tx.integration_credentials.count({ where: { tenant_id: id, revoked_at: null, integration: { status: 'active' } } });
    list.push({ name: 'PDV, loja virtual e API', state: !keys ? 'disconnected' : live?.status === 'rejected' ? 'error' : live ? 'live' : 'test', homologated: false });
    const endpoints = await tx.webhook_endpoints.findMany({ where: { tenant_id: id, status: 'active' } });
    list.push({ name: 'Webhooks', state: !endpoints.length ? 'disconnected' : endpoints.some((e) => e.last_error) ? 'error' : endpoints.some((e) => e.last_success_at) ? 'live' : 'test', homologated: true });
    return list;
  }

  @Platform() @Doc('Uma empresa: plano, uso, canais e atividade, sem dados de clientes')
  @Get('tenants/:id')
  detail(@Ctx() ctx: StaffSessionCtx, @Param('id', Id) id: string): Promise<PlatformTenantDetail> {
    return this.db.system(async (tx) => {
      const t = await tx.tenants.findUnique({ where: { id }, include: tenantInclude });
      if (!t) throw notFound('Empresa');
      const rights = entitlements(t.subscription!);
      const since = new Date(Date.now() - 30 * DAY);
      const last = await tx.tenant_customers.aggregate({ where: { tenant_id: id }, _max: { last_activity_at: true } });
      const support = await tx.support_accesses.findFirst({ where: { tenant_id: id, staff_id: ctx.staffId, ended_at: null, expires_at: { gt: new Date() } } });
      return {
        ...toTenant(t), segment: t.segment, timezone: t.timezone, graceUntil: iso(t.subscription!.grace_until), overrides: overridesOf(t.subscription!), features: [...rights.features], usage: await usageOf(tx, id, rights),
        activity: { visits30: await tx.visits.count({ where: { tenant_id: id, cancelled_at: null, occurred_at: { gte: since } } }), purchases30: await tx.purchases.count({ where: { tenant_id: id, confirmed_at: { gte: since } } }), lastActivityAt: iso(last._max.last_activity_at) },
        channels: await this.channels(tx, id), support: support && { id: support.id, reason: support.reason, expiresAt: support.expires_at.toISOString() },
      };
    });
  }

  @Platform() @Doc('Suspender, reativar ou encerrar uma empresa. Nenhum dado é apagado.', { body: platformStatus })
  @Patch('tenants/:id/status')
  status(@Ctx() ctx: StaffSessionCtx, @Param('id', Id) id: string, @Body(new Zod(platformStatus)) body: z.output<typeof platformStatus>) {
    return this.db.system(async (tx) => {
      const tenant = await tx.tenants.findUnique({ where: { id } });
      if (!tenant) throw notFound('Empresa');
      const s = await lockSubscription(tx, id);
      if (body.status === 'active') {
        await tx.tenants.update({ where: { id }, data: { status: 'active', suspended_by: null } });
        // Assinatura suspensa continua bloqueando: reativar aqui não substitui a regularização.
        await applyToTenant(tx, s, new Date());
      } else await tx.tenants.update({ where: { id }, data: { status: body.status, suspended_by: body.status === 'suspended' ? 'platform' : null } });
      const { status } = await tx.tenants.findUniqueOrThrow({ where: { id } });
      await audit(tx, ctx.actor, { tenantId: id, action: 'platform.tenant_status', resource: 'tenants', resourceId: id, data: { before: tenant.status, after: status, reason: body.reason } });
      return { id, status };
    });
  }

  @Platform() @Doc('Mudar plano, situação, vencimento ou recursos liberados para uma empresa', { body: subscriptionUpdate })
  @Patch('tenants/:id/subscription')
  subscription(@Ctx() ctx: StaffSessionCtx, @Param('id', Id) id: string, @Body(new Zod(subscriptionUpdate)) body: z.output<typeof subscriptionUpdate>) {
    return this.db.system(async (tx) => {
      const tenant = await tx.tenants.findUnique({ where: { id } });
      if (!tenant) throw notFound('Empresa');
      if (body.planId && !(await tx.plans.count({ where: { id: body.planId, status: 'active' } }))) throw invalid('planId', 'Este plano não está disponível');
      let periodEnd: Date | null | undefined = body.periodEnd as null | undefined;
      if (body.periodEnd) [periodEnd] = (await tx.$queryRaw<{ at: Date }[]>`SELECT (${body.periodEnd}::date + 1)::timestamp AT TIME ZONE ${tenant.timezone} AS at`).map((r) => r.at);
      const before = await lockSubscription(tx, id);
      const status = body.status ?? before.status;
      const end = periodEnd === undefined ? before.period_end : periodEnd;
      if (['trial', 'active'].includes(status) && end && end <= new Date()) throw invalid('periodEnd', 'Escolha uma data futura ou deixe sem vencimento');
      if (status === 'trial' && !end) throw invalid('periodEnd', 'Informe quando a avaliação termina');
      await changeSubscription(tx, id, {
        ...(body.planId && { plan_id: body.planId }), ...(body.status && { status: body.status }), ...(periodEnd !== undefined && { period_end: periodEnd }), ...(body.overrides && { overrides: body.overrides }),
      }, ctx.actor, { reason: body.reason, ...(body.overrides && { overrides: body.overrides }) });
      return { ok: true };
    });
  }

  // ---------- Suporte ----------
  @Platform() @Doc('Abrir consulta de suporte: só leitura, com motivo e prazo, registrada na auditoria da empresa', { body: supportAccess })
  @Post('tenants/:id/support-access')
  async openSupport(@Ctx() ctx: StaffSessionCtx, @Param('id', Id) id: string, @Body(new Zod(supportAccess)) body: z.output<typeof supportAccess>) {
    const access = await this.db.system(async (tx) => {
      const tenant = await tx.tenants.findUnique({ where: { id } });
      if (!tenant || tenant.status === 'closed') throw notFound('Empresa');
      if (await tx.memberships.count({ where: { tenant_id: id, staff_id: ctx.staffId } })) throw conflict('ALREADY_MEMBER', 'Você já faz parte da equipe desta empresa.');
      await tx.support_accesses.updateMany({ where: { tenant_id: id, staff_id: ctx.staffId, ended_at: null }, data: { ended_at: new Date() } });
      const created = await tx.support_accesses.create({ data: { tenant_id: id, staff_id: ctx.staffId, reason: body.reason, expires_at: new Date(Date.now() + body.minutes * 60_000) } });
      await audit(tx, ctx.actor, { tenantId: id, action: 'support.opened', resource: 'support_accesses', resourceId: created.id, data: { reason: body.reason, minutes: body.minutes } });
      return created;
    });
    await this.db.client.auth_sessions.update({ where: { id: ctx.sessionId }, data: { active_tenant_id: id } });
    return { id: access.id, expiresAt: access.expires_at.toISOString() };
  }

  @Platform() @Doc('Encerrar minha consulta de suporte')
  @Post('tenants/:id/support-access/end') @HttpCode(200)
  async endSupport(@Ctx() ctx: StaffSessionCtx, @Param('id', Id) id: string) {
    await this.db.system(async (tx) => {
      const closed = await tx.support_accesses.updateManyAndReturn({ where: { tenant_id: id, staff_id: ctx.staffId, ended_at: null }, data: { ended_at: new Date() } });
      for (const a of closed) await audit(tx, ctx.actor, { tenantId: id, action: 'support.closed', resource: 'support_accesses', resourceId: a.id });
    });
    await this.db.client.auth_sessions.updateMany({ where: { id: ctx.sessionId, active_tenant_id: id }, data: { active_tenant_id: null } });
    return { ok: true };
  }

  // ---------- Planos ----------
  @Platform() @Doc('Planos, inclusive arquivados')
  @Get('plans')
  plans(): Promise<Plan[]> {
    return this.db.system(async (tx) => (await tx.plans.findMany({ orderBy: [{ status: 'asc' }, { created_at: 'asc' }], include: { _count: { select: { subscriptions: true } } } })).map((p) => ({ ...toPlan(p), tenants: p._count.subscriptions })));
  }

  private async save(run: () => Promise<plans>): Promise<Plan> {
    try {
      return toPlan(await run());
    } catch (e) {
      throw (e as { code?: string }).code === 'P2002' ? invalid('name', 'Já existe um plano com este nome') : e;
    }
  }

  @Platform() @Doc('Criar plano. Preço e limites são decisão comercial: não há valores de fábrica.', { body: planInput })
  @Post('plans')
  createPlan(@Ctx() ctx: StaffSessionCtx, @Body(new Zod(planInput)) b: z.output<typeof planInput>) {
    return this.save(() => this.db.system(async (tx) => {
      const plan = await tx.plans.create({ data: { name: b.name, description: b.description, price_cents: b.priceCents, features: b.features, limits: b.limits, trial_days: b.trialDays, grace_days: b.graceDays } });
      await audit(tx, ctx.actor, { action: 'plan.created', resource: 'plans', resourceId: plan.id, data: { ...b } });
      return plan;
    }));
  }

  @Platform() @Doc('Alterar plano. Vale na hora para quem está nele: nada é apagado, só o que é novo fica limitado.', { body: planUpdate })
  @Patch('plans/:id')
  updatePlan(@Ctx() ctx: StaffSessionCtx, @Param('id', Id) id: string, @Body(new Zod(planUpdate)) b: z.output<typeof planUpdate>) {
    return this.save(() => this.db.system(async (tx) => {
      await tx.$queryRaw`SELECT id FROM plans ORDER BY id FOR UPDATE`;
      const before = await tx.plans.findUnique({ where: { id } });
      if (!before) throw notFound('Plano');
      if (b.status === 'archived' && before.is_default) throw conflict('DEFAULT_PLAN', 'Defina outro plano como padrão antes de arquivar este.');
      if (b.isDefault && (b.status ?? before.status) !== 'active') throw conflict('PLAN_ARCHIVED', 'Reative o plano antes de torná-lo padrão.');
      if (b.isDefault) await tx.plans.updateMany({ where: { is_default: true }, data: { is_default: false } });
      const plan = await tx.plans.update({
        where: { id },
        data: {
          ...(b.name !== undefined && { name: b.name }), ...(b.description !== undefined && { description: b.description }), ...(b.priceCents !== undefined && { price_cents: b.priceCents }), ...(b.features && { features: b.features }),
          ...(b.limits && { limits: b.limits }), ...(b.trialDays !== undefined && { trial_days: b.trialDays }), ...(b.graceDays !== undefined && { grace_days: b.graceDays }), ...(b.status && { status: b.status }), ...(b.isDefault && { is_default: true }),
        },
      });
      await audit(tx, ctx.actor, { action: 'plan.updated', resource: 'plans', resourceId: id, data: { ...b } });
      return plan;
    }));
  }

  // ---------- Operação ----------
  @Platform() @Doc('Filas e provedores, sem conteúdo dos itens')
  @Get('operations')
  operations(): Promise<PlatformOperations> {
    return this.db.system(async (tx) => {
      const queues = (await queueStates(tx)).map(({ oldest, ...q }) => ({ ...q, oldestPending: iso(oldest) }));
      const jobs = await tx.worker_heartbeats.findMany({ orderBy: { job: 'asc' } });
      const { env } = this;
      return {
        queues, simulatedMessages: this.simulates(),
        jobs: jobs.map((j) => ({ name: j.job, lastSuccessAt: iso(j.last_success_at), lastFailureAt: iso(j.last_failure_at), error: j.last_error })),
        providers: [
          { name: 'Código de acesso', mode: env.OTP_PROVIDER, homologated: false }, { name: 'E-mail', mode: env.EMAIL_PROVIDER, homologated: false }, { name: 'WhatsApp', mode: env.WHATSAPP_PROVIDER, homologated: false },
          { name: 'Apple Wallet', mode: env.APPLE_WALLET_PROVIDER, homologated: false }, { name: 'Google Wallet', mode: env.GOOGLE_WALLET_PROVIDER, homologated: false }, { name: 'Cobrança', mode: env.BILLING_PROVIDER, homologated: false },
        ],
      };
    });
  }

  @Platform() @Doc('Simulador: última mensagem a um contato fictício. Só existe sem provedor real, para testar em staging.', { query: simulatedMessage })
  @Get('simulated-messages')
  async simulated(@Ctx() ctx: StaffSessionCtx, @Query(new Zod(simulatedMessage)) { to }: z.output<typeof simulatedMessage>) {
    if (!this.simulates()) throw notFound('Simulador');
    const message = (this.messenger as DevMessenger).last(to) ?? null;
    // O contato e o código não vão para a auditoria.
    await this.db.system((tx) => audit(tx, ctx.actor, { action: 'platform.simulator_read', resource: 'messages', data: { found: Boolean(message) } }));
    return { message };
  }

  @Platform() @Doc('Colocar de volta na fila o que falhou. Mensagens não entram: repetir poderia mandar em dobro.', { body: queueRetry })
  @Post('operations/retry') @HttpCode(200)
  retry(@Ctx() ctx: StaffSessionCtx, @Body(new Zod(queueRetry)) { queue }: z.output<typeof queueRetry>) {
    return this.db.system(async (tx) => {
      const now = new Date();
      const { count } = queue === 'outbox' ? await tx.outbox_events.updateMany({ where: { status: 'failed' }, data: { status: 'pending', attempts: 0, available_at: now } })
        : queue === 'webhooks' ? await tx.webhook_deliveries.updateMany({ where: { status: 'failed', endpoint: { status: 'active' } }, data: { status: 'pending', attempts: 0, next_attempt_at: now } })
          : await tx.export_jobs.updateMany({ where: { status: 'failed' }, data: { status: 'pending', error: null } });
      await audit(tx, ctx.actor, { action: 'platform.queue_retried', resource: queue, data: { count } });
      return { count };
    });
  }

  @Platform() @Doc('Auditoria da plataforma e, com tenantId, de uma empresa', { query: platformAuditQuery })
  @Get('audit')
  audit(@Query(new Zod(platformAuditQuery)) q: z.output<typeof platformAuditQuery>): Promise<Page<AuditEntry>> {
    return this.db.system(async (tx) => {
      const rows = await tx.audit_logs.findMany({ where: { ...cursorFilter(q.cursor), ...(q.tenantId ? { tenant_id: q.tenantId } : { actor_type: 'platform' }) }, orderBy: { id: 'desc' }, take: q.limit + 1 });
      const names = new Map((await tx.tenants.findMany({ where: { id: { in: rows.flatMap((r) => r.tenant_id ?? []) } }, select: { id: true, name: true } })).map((t) => [t.id, t.name]));
      return page(rows, q.limit, (a) => ({
        // O conteúdo dos registros da empresa pode citar clientes: a plataforma vê só o que ela mesma fez.
        id: a.id, at: a.created_at.toISOString(), actorType: a.actor_type, action: a.action, resource: a.resource, resourceId: a.resource_id, data: a.actor_type === 'platform' ? a.data : null, tenant: a.tenant_id ? { id: a.tenant_id, name: names.get(a.tenant_id) ?? '' } : null,
      }));
    });
  }
}
