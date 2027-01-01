/**
 * Planos e assinatura. O plano define recursos e limites; a assinatura define se a empresa pode operar.
 * Trocar de plano nunca apaga nada: só impede criar ou ligar o que passou do contratado.
 */
import {
  FEATURES, type Feature, LIMIT_LABEL, type Limit, LIMITS, type PlanLimits, SUBSCRIPTION_LABEL, SUBSCRIPTION_TRANSITIONS, type SubscriptionStatus, type Usage,
} from '@club/contracts';
import { type Db, type plans, Prisma, type subscriptions, type Tx } from '@club/db';
import { type Actor, audit, DomainConflict } from './index.ts';
import { sweep } from './monitoring.ts';
import { signPayload } from './webhooks.ts';

const DAY = 86_400_000;
const SYSTEM: Actor = { type: 'system', id: null, requestId: 'billing' };
export type Overrides = { features: Partial<Record<Feature, boolean>>; limits: PlanLimits };
export type Entitlements = { features: Set<Feature>; limits: PlanLimits };
export const overridesOf = (s: Pick<subscriptions, 'overrides'>): Overrides => ({ features: {}, limits: {}, ...(s.overrides as Partial<Overrides>) });

export function entitlements(s: Pick<subscriptions, 'overrides'> & { plan: Pick<plans, 'features' | 'limits'> }): Entitlements {
  const o = overridesOf(s);
  return { features: new Set(FEATURES.filter((f) => o.features[f] ?? s.plan.features.includes(f))), limits: { ...(s.plan.limits as PlanLimits), ...o.limits } };
}
export async function entitlementsOf(tx: Tx, tenantId: string): Promise<Entitlements> {
  return entitlements(await tx.subscriptions.findUniqueOrThrow({ where: { tenant_id: tenantId }, include: { plan: true } }));
}

/** Condição SQL para as rotinas. O alias `t` é a empresa. */
export const hasFeature = (f: Feature) => Prisma.sql`EXISTS (SELECT 1 FROM subscriptions s JOIN plans p ON p.id = s.plan_id
  WHERE s.tenant_id = t.id AND coalesce((s.overrides->'features'->>${f}::text)::boolean, ${f}::text = ANY(p.features)))`;

/** Toda empresa nasce com o plano padrão, em avaliação quando ele prevê uma. */
export async function startSubscription(tx: Tx, tenantId: string) {
  const plan = await tx.plans.findFirst({ where: { is_default: true } });
  if (!plan) throw new DomainConflict('NO_DEFAULT_PLAN', 'O cadastro de novas empresas está fechado no momento.');
  const trial = plan.trial_days > 0;
  await tx.subscriptions.create({ data: { tenant_id: tenantId, plan_id: plan.id, status: trial ? 'trial' : 'active', period_end: trial ? new Date(Date.now() + plan.trial_days * DAY) : null } });
  if (trial) await tx.tenants.update({ where: { id: tenantId }, data: { status: 'trial' } });
}

async function count(tx: Tx, tenantId: string, limit: Limit): Promise<number> {
  switch (limit) {
    case 'units': return tx.units.count({ where: { tenant_id: tenantId, status: 'active' } });
    case 'members': return tx.memberships.count({ where: { tenant_id: tenantId, status: { in: ['active', 'invited'] } } });
    case 'customers': return tx.tenant_customers.count({ where: { tenant_id: tenantId, anonymized_at: null } });
    case 'automations': return tx.automation_rules.count({ where: { tenant_id: tenantId, status: 'active' } });
    case 'integrations': return tx.integrations.count({ where: { tenant_id: tenantId, status: { not: 'archived' } } });
    case 'messagesPerMonth': {
      // Mês do calendário no fuso da empresa. Conta o que saiu, entregue ou não.
      const [row] = await tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM messages m JOIN tenants t ON t.id = m.tenant_id
        WHERE m.tenant_id = ${tenantId}::uuid AND coalesce(m.sent_at, m.attempted_at) >= date_trunc('month', now() AT TIME ZONE t.timezone) AT TIME ZONE t.timezone`;
      return row!.n;
    }
  }
}
export async function usageOf(tx: Tx, tenantId: string, { limits }: Entitlements): Promise<Usage[]> {
  const usage: Usage[] = [];
  for (const limit of LIMITS) usage.push({ limit, used: await count(tx, tenantId, limit), max: limits[limit] ?? null });
  return usage;
}

/** Quanto ainda cabe. Trava a assinatura quando há limite: pedidos simultâneos não passam juntos. */
export async function roomFor(tx: Tx, tenantId: string, limit: Limit): Promise<number> {
  if (((await entitlementsOf(tx, tenantId)).limits[limit] ?? null) === null) return Infinity;
  await tx.$queryRaw`SELECT tenant_id FROM subscriptions WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
  const max = (await entitlementsOf(tx, tenantId)).limits[limit] ?? null;
  return max === null ? Infinity : max - (await count(tx, tenantId, limit));
}
/** Chamar antes de criar ou ligar mais um. */
export async function assertRoom(tx: Tx, tenantId: string, limit: Limit) {
  if ((await roomFor(tx, tenantId, limit)) < 1) throw new DomainConflict('PLAN_LIMIT', `O limite do plano foi atingido: ${LIMIT_LABEL[limit].toLowerCase()}. Veja as opções em Assinatura.`);
}

// ---------- Estado ----------
/** Cancelada ou suspensa pela cobrança vira somente leitura. A suspensão feita pela plataforma não é desfeita aqui. */
export async function applyToTenant(tx: Tx, s: subscriptions, now: Date) {
  const tenant = await tx.tenants.findUniqueOrThrow({ where: { id: s.tenant_id } });
  if (tenant.status === 'closed' || tenant.suspended_by === 'platform') return;
  const blocked = s.status === 'suspended' || (s.status === 'cancelled' && (!s.period_end || s.period_end <= now));
  const status = blocked ? 'suspended' : s.status === 'trial' ? 'trial' : 'active';
  if (tenant.status !== status) await tx.tenants.update({ where: { id: tenant.id }, data: { status, suspended_by: blocked ? 'billing' : null } });
}

export async function lockSubscription(tx: Tx, tenantId: string) {
  await tx.$queryRaw`SELECT tenant_id FROM subscriptions WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
  return tx.subscriptions.findUniqueOrThrow({ where: { tenant_id: tenantId }, include: { plan: true } });
}
/** Única porta para mudar a assinatura: confere a transição, ajusta a empresa e registra. */
export async function changeSubscription(tx: Tx, tenantId: string, data: Omit<Prisma.subscriptionsUncheckedUpdateInput, 'status'> & { status?: SubscriptionStatus }, actor: Actor, about: Prisma.InputJsonObject) {
  const before = await lockSubscription(tx, tenantId);
  const from = before.status as SubscriptionStatus;
  const to = data.status ?? from;
  if (to !== from && !SUBSCRIPTION_TRANSITIONS[from].includes(to)) throw new DomainConflict('INVALID_TRANSITION', `A assinatura não pode passar de "${SUBSCRIPTION_LABEL[from]}" para "${SUBSCRIPTION_LABEL[to]}".`);
  const now = new Date();
  // A tolerância só existe enquanto há pagamento em atraso.
  const grace = to === 'overdue' ? (from === 'overdue' || from === 'pending') && before.grace_until ? before.grace_until : new Date(now.getTime() + before.plan.grace_days * DAY) : to === 'pending' ? before.grace_until : null;
  const after = await tx.subscriptions.update({ where: { tenant_id: tenantId }, data: { grace_until: grace, ...data } });
  await applyToTenant(tx, after, now);
  await audit(tx, actor, {
    tenantId, action: 'subscription.changed', resource: 'subscriptions', resourceId: tenantId,
    data: { before: { status: from, planId: before.plan_id }, after: { status: to, planId: after.plan_id }, ...about },
  });
  return after;
}

/** Vence avaliações e períodos, e suspende quando a tolerância acaba. */
export async function settleSubscriptions(db: Db, now = new Date()) {
  const { each, finish } = sweep();
  let changed = 0;
  await each((after, take) => db.system((tx) => tx.subscriptions.findMany({
    where: { tenant_id: { gt: after }, OR: [{ status: { in: ['trial', 'active', 'pending'] }, period_end: { lte: now } }, { status: { in: ['overdue', 'pending'] }, grace_until: { lte: now } }, { status: 'cancelled', period_end: { lte: now }, tenant: { status: { in: ['trial', 'active'] } } }] },
    select: { tenant_id: true }, orderBy: { tenant_id: 'asc' }, take,
  })), (s) => s.tenant_id, async ({ tenant_id }) => {
    changed += await db.system(async (tx) => {
      const s = await lockSubscription(tx, tenant_id);
      const ended = s.period_end !== null && s.period_end <= now;
      const graceOver = s.grace_until !== null && s.grace_until <= now;
      if ((s.status === 'overdue' || s.status === 'pending') && graceOver) await changeSubscription(tx, tenant_id, { status: 'suspended' }, SYSTEM, { reason: 'grace_ended' });
      else if ((s.status === 'trial' || s.status === 'active' || (s.status === 'pending' && !s.grace_until)) && ended) await changeSubscription(tx, tenant_id, { status: 'overdue' }, SYSTEM, { reason: 'period_ended' });
      else if (s.status === 'cancelled' && ended) await applyToTenant(tx, s, now);
      else return 0;
      return 1;
    });
  });
  finish();
  return changed;
}

// ---------- Cobrança ----------
export type BillingEvent = { id: string; type: 'payment.confirmed' | 'payment.pending' | 'payment.overdue' | 'subscription.cancelled'; occurredAt: string; reference: string; subscriptionRef?: string | undefined; periodStart?: string | undefined; periodEnd?: string | undefined };
/** Contrato do provedor de cobrança. Nenhum provedor real foi escolhido nem homologado. */
export type BillingProvider = { name: string; checkout(input: { reference: string; planName: string; priceCents: number | null }): Promise<{ url: string | null }> };

type BillingEnv = { BILLING_PROVIDER: 'off' | 'sandbox'; BILLING_WEBHOOK_SECRET?: string | undefined; API_URL: string };
/** Simulador: nada é cobrado. A confirmação volta pelo mesmo webhook assinado que um provedor usaria. */
export function billingFrom(env: BillingEnv): BillingProvider | null {
  if (env.BILLING_PROVIDER === 'off') return null;
  return {
    name: 'sandbox',
    checkout: ({ reference }) => {
      const confirm = async () => {
        await new Promise((r) => setTimeout(r, 800));
        const now = Date.now();
        const event: BillingEvent = { id: crypto.randomUUID(), type: 'payment.confirmed', occurredAt: new Date(now).toISOString(), reference, subscriptionRef: `sandbox-${reference}`, periodStart: new Date(now).toISOString(), periodEnd: new Date(now + 30 * DAY).toISOString() };
        const raw = JSON.stringify(event);
        await fetch(`${env.API_URL}/v1/webhooks/billing`, { method: 'POST', body: raw, headers: { 'Content-Type': 'application/json', 'Club-Signature': signPayload([env.BILLING_WEBHOOK_SECRET!], raw, now) } });
      };
      void confirm().catch(() => undefined);
      return Promise.resolve({ url: null });
    },
  };
}

/** Aplica um aviso de cobrança uma única vez. Aviso repetido ou mais antigo que o último aplicado não muda nada. */
export async function applyBillingEvent(db: Db, provider: string, e: BillingEvent): Promise<{ applied: boolean; reason?: string }> {
  return db.system(async (tx) => {
    const found = await tx.subscriptions.findFirst({ where: { OR: [{ checkout_ref: e.reference }, { provider, provider_ref: e.subscriptionRef ?? e.reference }] } });
    if (!found) return { applied: false, reason: 'unknown_reference' };
    const s = await lockSubscription(tx, found.tenant_id);
    const at = new Date(e.occurredAt);
    const fresh = await tx.billing_events.createMany({ data: { tenant_id: s.tenant_id, provider, event_id: e.id, type: e.type, applied: false, occurred_at: at }, skipDuplicates: true });
    if (!fresh.count) return { applied: false, reason: 'duplicate' };
    if (s.last_event_at && at < s.last_event_at) return { applied: false, reason: 'out_of_order' };
    const status = s.status as SubscriptionStatus;
    const about = { provider, event: e.type, eventId: e.id };
    const change = (data: Parameters<typeof changeSubscription>[2]) => changeSubscription(tx, s.tenant_id, { ...data, last_event_at: at }, SYSTEM, about);
    if (e.type === 'payment.confirmed') {
      const checkout = s.checkout_ref === e.reference;
      await change({
        status: 'active', provider, provider_ref: e.subscriptionRef ?? s.provider_ref, period_start: e.periodStart ? new Date(e.periodStart) : at, period_end: e.periodEnd ? new Date(e.periodEnd) : null,
        ...(checkout && { checkout_ref: null, pending_plan_id: null, ...(s.pending_plan_id && { plan_id: s.pending_plan_id }) }),
      });
    } else if (e.type === 'payment.pending') await change(status === 'overdue' ? { status: 'pending' } : {}); // Pagamento em análise não devolve acesso a quem já perdeu.
    else if (e.type === 'payment.overdue') await change(status === 'suspended' || status === 'cancelled' ? {} : { status: 'overdue' });
    else await change({ status: 'cancelled' });
    await tx.billing_events.update({ where: { provider_event_id: { provider, event_id: e.id } }, data: { applied: true } });
    return { applied: true };
  });
}
