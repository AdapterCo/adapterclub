/**
 * Indicações: captura, associação, qualificação, pagamento e reversão.
 * Ordem de travas: indicado, depois quem indicou, depois a indicação. Quem indica entrou antes de quem foi indicado,
 * então a ordem é sempre do cadastro mais novo para o mais antigo e não forma ciclo.
 */
import { inScope, type ReferralBenefit, type ReferralLabels, type ReferralRules } from '@club/contracts';
import type { referral_rewards, referral_rules, referrals, tenant_customers, Tx } from '@club/db';
import { grantBenefit } from './benefits.ts';
import { type Actor, audit, emit, flag } from './index.ts';
import { lockAccount, reverseStamps } from './loyalty.ts';
import { lockCustomer, reverseEarning } from './value.ts';

const DAY = 86_400_000;
type FullReferral = referrals & { rule: referral_rules };
type Settled = 'referrer' | 'referred';
export const referralRulesOf = (r: { rules: unknown }) => r.rules as ReferralRules;
export const referralLabelsOf = (r: { labels: unknown }) => r.labels as ReferralLabels;

/** Versão mais recente das regras. Pausada, não aceita novas indicações, mas honra as já associadas. */
export const currentReferralRule = (tx: Tx) => tx.referral_rules.findFirst({ orderBy: { version: 'desc' } });

const log = (tx: Tx, actor: Actor, r: { id: string; tenant_id: string }, event: string, data: Record<string, string | number | null> = {}) =>
  audit(tx, actor, { tenantId: r.tenant_id, action: `referral.${event}`, resource: 'referrals', resourceId: r.id, data });

// ---------- Captura e associação ----------
/** Abrir o link só registra a intenção. Código inválido é ignorado em silêncio, para não ajudar a adivinhar códigos. */
export async function captureReferral(tx: Tx, tenantId: string, code: string, sessionId: string) {
  const rule = await currentReferralRule(tx);
  if (!rule?.active) return;
  const referrer = await tx.tenant_customers.findFirst({ where: { referral_code: code, status: 'active' } });
  if (!referrer) return;
  await tx.referrals.createMany({
    data: { tenant_id: tenantId, rule_id: rule.id, code, referrer_id: referrer.id, capture_session_id: sessionId }, skipDuplicates: true,
  });
}

const sameText = (a: string | null, b: string | null) => Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());
/** Sinais de que a mesma pessoa abriu outra conta. Coincidência rejeita a indicação e gera revisão, sem bloquear o cadastro. */
const samePerson = (a: tenant_customers, b: tenant_customers) =>
  sameText(a.email, b.email) || (sameText(a.name, b.name) && a.birth_date !== null && a.birth_date.getTime() === b.birth_date?.getTime());

/** Liga o novo cliente a quem indicou. Chamar uma vez, na transação do cadastro. */
export async function associateReferral(tx: Tx, referred: tenant_customers, input: { code: string; sessionId: string | undefined; phoneGuard: string }, actor: Actor): Promise<boolean> {
  const referrer = await tx.tenant_customers.findFirst({ where: { referral_code: input.code } });
  if (!referrer || referrer.id === referred.id) return false;
  const captured = input.sessionId
    ? await tx.referrals.findFirst({ where: { capture_session_id: input.sessionId, status: 'captured', referrer_id: referrer.id }, include: { rule: true } }) : null;
  const rule = captured?.rule ?? (await currentReferralRule(tx));
  if (!rule || (!captured && !rule.active)) return false;
  const now = new Date();
  let reason: string | null = null;
  if (referrer.status !== 'active') reason = 'referrer_inactive';
  else if (captured && now.getTime() - captured.created_at.getTime() > referralRulesOf(rule).windowDays * DAY) reason = 'window_expired';
  else if (samePerson(referrer, referred)) reason = 'self_referral';
  else if (await tx.tenant_customers.count({ where: { phone_guard: input.phoneGuard } })) reason = 'repeated_account';

  const data = { referred_id: referred.id, associated_at: now, status: reason ? ('rejected' as const) : ('associated' as const), reason, closed_at: reason ? now : null };
  const referral = captured
    ? await tx.referrals.update({ where: { id: captured.id }, data })
    : await tx.referrals.create({ data: { tenant_id: referred.tenant_id, rule_id: rule.id, code: input.code, referrer_id: referrer.id, ...data } });
  await emit(tx, referral.tenant_id, reason ? 'referral.rejected' : 'referral.associated', { referralId: referral.id });
  await log(tx, actor, referral, reason ? 'rejected' : 'associated', { reason });
  if (reason === 'self_referral' || reason === 'repeated_account') await flag(tx, referral.tenant_id, 'self_referral', { customerId: referrer.id, data: { referralId: referral.id, reason } });
  const today = await tx.referrals.count({ where: { referrer_id: referrer.id, associated_at: { gt: new Date(now.getTime() - DAY) } } });
  if (today >= 10) await flag(tx, referral.tenant_id, 'referral_burst', { customerId: referrer.id, data: { count: today } });
  return !reason;
}

// ---------- Qualificação ----------
/** Trava quem indicou e a indicação. O indicado já deve estar travado. Chamar antes de travar qualquer outra linha. */
async function lockReferral(tx: Tx, id: string): Promise<FullReferral> {
  const { referrer_id } = await tx.referrals.findUniqueOrThrow({ where: { id } });
  await lockCustomer(tx, referrer_id);
  await tx.$queryRaw`SELECT id FROM referrals WHERE id = ${id}::uuid FOR UPDATE`;
  return tx.referrals.findUniqueOrThrow({ where: { id }, include: { rule: true } });
}
/** Indicação do cliente que ainda espera a primeira visita ou compra. Espera também a loja confirmar o cliente: números inventados não rendem prêmio. */
export async function openReferral(tx: Tx, referredId: string) {
  const found = await tx.referrals.findFirst({ where: { referred_id: referredId, status: 'associated', referred: { confirmed_at: { not: null } } } });
  return found && lockReferral(tx, found.id);
}
/** Indicação que esta compra ou visita qualificou ou deixou pendente. */
export async function referralOfEvent(tx: Tx, eventId: string) {
  const found = await tx.referrals.findFirst({ where: { qualifying_event_id: eventId, status: { in: ['pending', 'qualified', 'rewarded'] } } });
  return found && lockReferral(tx, found.id);
}
/** Trava indicado, quem indicou e a indicação, para o worker e as ações da equipe. */
export async function lockWholeReferral(tx: Tx, id: string) {
  const found = await tx.referrals.findUnique({ where: { id } });
  if (!found) return null;
  if (found.referred_id) await lockCustomer(tx, found.referred_id);
  return lockReferral(tx, id);
}

export type QualifyingEvent = { type: 'visit' | 'purchase'; id: string; unitId: string; amountCents: number; withVisit: boolean };

export async function qualifyReferral(tx: Tx, referral: FullReferral | null, event: QualifyingEvent, actor: Actor, timezone: string) {
  if (referral?.status !== 'associated') return;
  const rules = referralRulesOf(referral.rule);
  const now = new Date();
  if (deadlineOf(referral) < now) return rejectReferral(tx, referral, 'qualification_expired', actor);
  const matches = rules.event === 'any' || rules.event === event.type || (rules.event === 'visit' && event.withVisit);
  if (!matches || !inScope(rules.units, event.unitId) || event.amountCents < rules.minPurchaseCents) return;
  const data = { qualifying_type: event.type, qualifying_event_id: event.id, unit_id: event.unitId };
  if (rules.holdDays) {
    await tx.referrals.update({ where: { id: referral.id }, data: { ...data, status: 'pending', pending_until: new Date(now.getTime() + rules.holdDays * DAY) } });
    await log(tx, actor, referral, 'pending', { eventId: event.id });
    return;
  }
  await settleReferral(tx, await tx.referrals.update({ where: { id: referral.id }, data, include: { rule: true } }), actor, timezone);
}
const deadlineOf = (r: FullReferral) => {
  const { qualifyDays } = referralRulesOf(r.rule);
  return qualifyDays ? new Date(r.associated_at!.getTime() + qualifyDays * DAY) : new Date(8.64e15);
};

/** Qualifica e paga. Cupom vem antes de recompensa: a mesma ordem de travas usada em compras e trocas. */
export async function settleReferral(tx: Tx, referral: FullReferral, actor: Actor, timezone: string) {
  const now = new Date();
  const rules = referralRulesOf(referral.rule);
  const labels = referralLabelsOf(referral.rule);
  await tx.referrals.update({ where: { id: referral.id }, data: { status: 'qualified', qualified_at: now } });
  await emit(tx, referral.tenant_id, 'referral.qualified', { referralId: referral.id });
  const order = ['coupon', 'reward'];
  const benefits = (['referrer', 'referred'] as const).map((who) => ({ who, benefit: rules[who] })).filter((b) => b.benefit.kind !== 'none')
    .sort((a, b) => (order.indexOf(a.benefit.kind) + 3) % 3 - ((order.indexOf(b.benefit.kind) + 3) % 3));
  for (const { who, benefit } of benefits) {
    const reward = await tx.referral_rewards.create({
      data: {
        tenant_id: referral.tenant_id, referral_id: referral.id, beneficiary: who, tenant_customer_id: who === 'referrer' ? referral.referrer_id : referral.referred_id!,
        kind: benefit.kind, amount: 'amount' in benefit ? benefit.amount : null, label: labels[who]!, status: 'issued',
      },
    });
    await pay(tx, referral, reward, who, benefit, rules, actor, timezone);
  }
  await finish(tx, referral, actor);
}

/** Tenta de novo os benefícios que não puderam ser concedidos. */
export async function retryReferral(tx: Tx, referral: FullReferral, actor: Actor, timezone: string) {
  const rules = referralRulesOf(referral.rule);
  for (const reward of await tx.referral_rewards.findMany({ where: { referral_id: referral.id, status: 'skipped' }, orderBy: { kind: 'asc' } })) {
    const who = reward.beneficiary as Settled;
    await tx.referral_rewards.update({ where: { id: reward.id }, data: { status: 'issued', reason: null } });
    await pay(tx, referral, reward, who, rules[who], rules, actor, timezone);
  }
  await finish(tx, referral, actor);
}

async function finish(tx: Tx, referral: FullReferral, actor: Actor) {
  const issued = await tx.referral_rewards.count({ where: { referral_id: referral.id, status: 'issued' } });
  if (issued && !referral.rewarded_at) {
    await tx.referrals.update({ where: { id: referral.id }, data: { status: 'rewarded', rewarded_at: new Date() } });
    await emit(tx, referral.tenant_id, 'referral.rewarded', { referralId: referral.id });
  }
  await log(tx, actor, referral, issued ? 'rewarded' : 'qualified', { issued });
}

async function pay(tx: Tx, referral: FullReferral, reward: referral_rewards, who: Settled, benefit: ReferralBenefit, rules: ReferralRules, actor: Actor, timezone: string) {
  const reason = (who === 'referrer' && (await overMonthlyLimit(tx, referral.referrer_id, reward.id, rules.maxPerMonth, timezone))) || (await grantBenefit(tx, benefit, {
    tenantId: referral.tenant_id, customerId: reward.tenant_customer_id, unitId: referral.unit_id, actor, reason: 'Indicação', key: `referral:${reward.id}`, origin: { referralRewardId: reward.id },
  }));
  if (reason) await tx.referral_rewards.update({ where: { id: reward.id }, data: { status: 'skipped', reason } });
}

async function overMonthlyLimit(tx: Tx, referrerId: string, rewardId: string, limit: number | null, timezone: string) {
  if (limit === null) return null;
  const [row] = await tx.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM referral_rewards WHERE tenant_customer_id = ${referrerId}::uuid AND beneficiary = 'referrer' AND status IN ('issued', 'kept') AND id <> ${rewardId}::uuid
      AND created_at >= date_trunc('month', now() AT TIME ZONE ${timezone}) AT TIME ZONE ${timezone}`;
  return row!.n >= limit ? 'monthly_limit' : null;
}

// ---------- Rejeição e reversão ----------
export async function rejectReferral(tx: Tx, referral: referrals, reason: string, actor: Actor) {
  await tx.referrals.update({ where: { id: referral.id }, data: { status: 'rejected', reason, closed_at: new Date() } });
  await emit(tx, referral.tenant_id, 'referral.rejected', { referralId: referral.id });
  await log(tx, actor, referral, 'rejected', { reason });
}

/** Desfaz por lançamentos compensatórios. O que o cliente já usou em cupom, recompensa ou cartão completo fica registrado como mantido. */
export async function reverseReferral(tx: Tx, referral: FullReferral, reason: string, actor: Actor) {
  const now = new Date();
  for (const reward of await tx.referral_rewards.findMany({ where: { referral_id: referral.id, status: 'issued' }, orderBy: { kind: 'asc' } })) {
    const undone = await undo(tx, referral, reward, reason, actor);
    await tx.referral_rewards.update({ where: { id: reward.id }, data: { status: undone ? 'reversed' : 'kept', reason: undone ? null : 'already_used', closed_at: now } });
  }
  await tx.referrals.update({ where: { id: referral.id }, data: { status: 'reversed', reason, closed_at: now } });
  await emit(tx, referral.tenant_id, 'referral.reversed', { referralId: referral.id });
  await log(tx, actor, referral, 'reversed', { reason });
}

const UNDO_REASON: Record<string, string> = { refunded: 'compra estornada', visit_cancelled: 'visita cancelada' };
async function undo(tx: Tx, referral: FullReferral, reward: referral_rewards, reason: string, actor: Actor): Promise<boolean> {
  const origin = { unitId: referral.unit_id!, actor, reason: `Indicação revertida: ${UNDO_REASON[reason] ?? reason}` };
  if (reward.kind === 'stamps') {
    const { reversed } = await reverseStamps(tx, { referral_reward_id: reward.id, type: 'bonus' }, origin);
    return reversed > 0;
  }
  if (reward.kind === 'points' || reward.kind === 'cashback') {
    const lot = await tx.benefit_lots.findFirstOrThrow({ where: { entry: { referral_reward_id: reward.id } }, include: { entry: true, account: true } });
    const account = await lockAccount(tx, referral.tenant_id, lot.account.program_id, reward.tenant_customer_id);
    await reverseEarning(tx, account, lot, Number(lot.granted), { ...origin, ruleVersion: lot.entry.rule_version, key: `reverse:referral:${reward.id}`, referralRewardId: reward.id });
    return true;
  }
  if (reward.kind === 'coupon') return (await tx.coupons.updateMany({ where: { referral_reward_id: reward.id, uses: 0 }, data: { status: 'inactive' } })).count > 0;
  const [grant] = await tx.reward_grants.updateManyAndReturn({ where: { referral_reward_id: reward.id, status: 'available' }, data: { status: 'cancelled', closed_at: new Date() } });
  if (grant) await tx.rewards.updateMany({ where: { id: grant.reward_id, stock: { not: null } }, data: { stock: { increment: 1 } } });
  return Boolean(grant);
}

/** Estorno da compra ou cancelamento da visita que qualificou. `remainingCents`: o que sobrou da compra. */
export async function refundReferral(tx: Tx, referral: FullReferral | null, remainingCents: number, actor: Actor, reason: 'refunded' | 'visit_cancelled' = 'refunded') {
  if (!referral || (remainingCents > 0 && remainingCents >= referralRulesOf(referral.rule).minPurchaseCents)) return;
  if (referral.status !== 'pending') return reverseReferral(tx, referral, reason, actor);
  // Nada foi pago ainda: outra compra dentro do prazo pode qualificar.
  await tx.referrals.update({ where: { id: referral.id }, data: { status: 'associated', qualifying_type: null, qualifying_event_id: null, unit_id: null, pending_until: null } });
  await log(tx, actor, referral, 'returned', { reason });
}
