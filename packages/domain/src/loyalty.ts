/** Motor de carimbos. Toda função recebe a transação aberta de quem chama. */
import { type CardProgram, type Grant, inScope, type StampRules, summarizeStampRules, type UnitScope, type VisitResult } from '@club/contracts';
import type { loyalty_accounts, program_type, program_versions, programs, reward_grants, rewards, stamp_cycles, tenant_customers, Tx, visits } from '@club/db';
import { type Actor, DomainConflict, emit } from './index.ts';

export type LiveVersion = program_versions & { program: programs };
export type RewardSnapshot = { name: string; description: string; terms: string; kind: string; value: number | null; version: number };
type Source = { type: 'issue' | 'adjust' | 'bonus'; unitId: string | null; visitId?: string; referralRewardId?: string; automationRunId?: string; reason?: string; keyPrefix: string; actor: Actor };

export const rulesOf = (v: { rules: unknown }) => v.rules as StampRules;
/** Congelada na publicação: editar o catálogo não muda cartões em andamento nem recompensas conquistadas. */
export const snapshotReward = (r: rewards): RewardSnapshot =>
  ({ name: r.name, description: r.description, terms: r.terms, kind: r.kind, value: r.value, version: r.version });
export const rewardOf = (v: { reward_snapshot: unknown }) => v.reward_snapshot as RewardSnapshot;
const iso = (d: Date | null) => d?.toISOString() ?? null;
const addDays = (from: Date, days: number | null) => (days ? new Date(from.getTime() + days * 86_400_000) : null);

/** Versões vigentes dos programas publicados, do mais antigo ao mais novo. */
export async function liveVersions(tx: Tx, types: program_type[] = ['stamp']): Promise<LiveVersion[]> {
  const versions = await tx.program_versions.findMany({
    where: { published_at: { not: null }, program: { status: 'published', type: { in: types } } },
    include: { program: true },
  });
  return versions.filter((v) => v.version === v.program.current_version)
    .sort((a, b) => a.program.published_at!.getTime() - b.program.published_at!.getTime());
}

/** Cria se preciso e trava a conta: serializa toda mudança de saldo do cliente no programa. */
export async function lockAccount(tx: Tx, tenantId: string, programId: string, customerId: string): Promise<loyalty_accounts> {
  const key = { tenant_id: tenantId, program_id: programId, tenant_customer_id: customerId };
  await tx.loyalty_accounts.createMany({ data: key, skipDuplicates: true });
  await tx.$queryRaw`SELECT id FROM loyalty_accounts
    WHERE tenant_id = ${tenantId}::uuid AND program_id = ${programId}::uuid AND tenant_customer_id = ${customerId}::uuid FOR UPDATE`;
  return tx.loyalty_accounts.findUniqueOrThrow({ where: { tenant_id_program_id_tenant_customer_id: key } });
}

/** Fecha o cartão vencido com lançamento compensatório. A conta deve estar travada. */
export async function expireCycle(tx: Tx, cycle: stamp_cycles & { version: program_versions }, unitId: string | null, actor: Actor) {
  if (cycle.progress > 0) {
    await tx.benefit_ledger.create({
      data: {
        tenant_id: cycle.tenant_id, account_id: cycle.account_id, unit_id: unitId, type: 'expire', quantity: -cycle.progress,
        cycle_id: cycle.id, rule_version: cycle.version.version, idempotency_key: `expire:${cycle.id}`, actor_type: 'system', actor_id: null,
      },
    });
    await tx.loyalty_accounts.update({
      where: { id: cycle.account_id }, data: { balance: { decrement: cycle.progress }, projection_version: { increment: 1 } },
    });
  }
  await tx.stamp_cycles.update({ where: { id: cycle.id }, data: { status: 'expired', progress: 0, closed_at: new Date() } });
  await emit(tx, cycle.tenant_id, 'cycle.expired', { cycleId: cycle.id, stamps: cycle.progress, by: actor.type });
}

async function openCycle(tx: Tx, account: loyalty_accounts, unitId: string | null, actor: Actor) {
  const cycle = await tx.stamp_cycles.findFirst({ where: { account_id: account.id, status: 'open' }, include: { version: true } });
  if (cycle?.expires_at && cycle.expires_at <= new Date()) {
    await expireCycle(tx, cycle, unitId, actor);
    return null;
  }
  return cycle;
}

/** Acrescenta carimbos, fecha cartões completos e concede recompensas. A conta deve estar travada. */
export async function addStamps(tx: Tx, account: loyalty_accounts, live: LiveVersion, quantity: number, source: Source) {
  const now = new Date();
  let cycle = await openCycle(tx, account, source.unitId, source.actor);
  let remaining = quantity;
  let sequence = 0;
  let rewardsEarned = 0;
  const entry = {
    tenant_id: account.tenant_id, account_id: account.id, unit_id: source.unitId, visit_id: source.visitId ?? null,
    referral_reward_id: source.referralRewardId ?? null, automation_run_id: source.automationRunId ?? null, reason: source.reason ?? null, actor_type: source.actor.type, actor_id: source.actor.id,
  };

  while (remaining > 0) {
    if (!cycle) {
      const [last, completed] = await Promise.all([
        tx.stamp_cycles.findFirst({ where: { account_id: account.id }, orderBy: { number: 'desc' } }),
        tx.stamp_cycles.count({ where: { account_id: account.id, status: 'completed' } }),
      ]);
      const rules = rulesOf(live);
      if (completed && !rules.repeatable) break;
      cycle = await tx.stamp_cycles.create({
        data: {
          tenant_id: account.tenant_id, account_id: account.id, program_version_id: live.id, number: (last?.number ?? 0) + 1,
          target: rules.target, started_at: now, expires_at: addDays(now, rules.cycleValidityDays),
        },
        include: { version: true },
      });
    }
    const rules = rulesOf(cycle.version);
    const add = Math.min(remaining, cycle.target - cycle.progress);
    await tx.benefit_ledger.create({
      data: { ...entry, type: source.type, quantity: add, cycle_id: cycle.id, rule_version: cycle.version.version, idempotency_key: `${source.keyPrefix}:${sequence++}` },
    });
    const progress = cycle.progress + add;
    remaining -= add;
    if (progress < cycle.target) {
      await tx.stamp_cycles.update({ where: { id: cycle.id }, data: { progress } });
      await tx.loyalty_accounts.update({ where: { id: account.id }, data: { balance: { increment: add }, projection_version: { increment: 1 } } });
      break;
    }
    // Completou: consome os carimbos do cartão e concede o direito, na mesma transação.
    await tx.benefit_ledger.create({
      data: { ...entry, type: 'cycle_complete', quantity: -cycle.target, cycle_id: cycle.id, rule_version: cycle.version.version, idempotency_key: `complete:${cycle.id}` },
    });
    await tx.loyalty_accounts.update({ where: { id: account.id }, data: { balance: { decrement: cycle.progress }, projection_version: { increment: 1 } } });
    await tx.stamp_cycles.update({ where: { id: cycle.id }, data: { progress, status: 'completed', closed_at: now } });
    const grant = await tx.reward_grants.create({
      data: {
        tenant_id: account.tenant_id, tenant_customer_id: account.tenant_customer_id, reward_id: cycle.version.reward_id!,
        program_version_id: cycle.version.id, cycle_id: cycle.id, expires_at: addDays(now, rules.rewardValidityDays),
        reward_snapshot: rewardOf(cycle.version),
      },
    });
    await emit(tx, account.tenant_id, 'reward.earned', { grantId: grant.id, customerId: account.tenant_customer_id });
    rewardsEarned++;
    if (rules.excess === 'discard') remaining = 0;
    cycle = null;
  }
  const current = await tx.stamp_cycles.findFirst({ where: { account_id: account.id, status: 'open' } });
  return {
    rewardsEarned, exhausted: sequence === 0,
    progress: current?.progress ?? 0, target: current?.target ?? rulesOf(live).target,
  };
}

/** Retira carimbos do cartão aberto. Não desfaz cartão completo nem recompensa conquistada. */
export async function removeStamps(tx: Tx, account: loyalty_accounts, quantity: number, source: Source) {
  const cycle = await openCycle(tx, account, source.unitId, source.actor);
  if (!cycle || cycle.progress < quantity) {
    throw new DomainConflict('INSUFFICIENT_BALANCE', `O cartão atual tem ${cycle?.progress ?? 0} carimbo(s). Não é possível retirar ${quantity}.`);
  }
  await tx.benefit_ledger.create({
    data: {
      tenant_id: account.tenant_id, account_id: account.id, unit_id: source.unitId, type: 'adjust', quantity: -quantity, cycle_id: cycle.id,
      rule_version: cycle.version.version, reason: source.reason ?? null, idempotency_key: `${source.keyPrefix}:0`,
      actor_type: source.actor.type, actor_id: source.actor.id,
    },
  });
  await tx.stamp_cycles.update({ where: { id: cycle.id }, data: { progress: { decrement: quantity } } });
  await tx.loyalty_accounts.update({ where: { id: account.id }, data: { balance: { decrement: quantity }, projection_version: { increment: 1 } } });
  return { rewardsEarned: 0, exhausted: false, progress: cycle.progress - quantity, target: cycle.target };
}

/**
 * Uma operação só emite em mais de um programa se todos permitirem acumular.
 * Os programas entram do mais antigo ao mais novo; o primeiro elegível na unidade tem preferência.
 */
export function stackingGate() {
  let open: boolean | null = null;
  return (rules: { allowStacking: boolean }) => {
    const allowed = open === null || (open && rules.allowStacking);
    open ??= rules.allowStacking;
    return allowed;
  };
}
export const STACKING_SKIPPED = 'Não acumula com outro programa.';

/** Quantos carimbos a visita pode dar, ou o motivo para não dar nenhum. */
async function visitLimit(tx: Tx, customer: tenant_customers, accountId: string, rules: StampRules, timezone: string) {
  const now = Date.now();
  if (now - customer.joined_at.getTime() < rules.minMembershipDays * 86_400_000) return 'Cliente ainda não completou o tempo mínimo de cadastro.';
  if (rules.minIntervalMinutes) {
    // Carimbo estornado não conta: a venda corrigida precisa poder carimbar de novo.
    const recent = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM benefit_ledger e
      WHERE e.account_id = ${accountId}::uuid AND e.type = 'issue' AND e.created_at > ${new Date(now - rules.minIntervalMinutes * 60_000)}
        AND NOT EXISTS (SELECT 1 FROM benefit_ledger r WHERE r.tenant_id = e.tenant_id AND r.idempotency_key = 'reverse:stamp:' || e.id) LIMIT 1`;
    if (recent.length) return 'Já houve carimbo dentro do intervalo mínimo entre visitas.';
  }
  if (rules.maxStampsPerDay === null) return rules.stampsPerVisit;
  const left = rules.maxStampsPerDay - (await issuedToday(tx, accountId, timezone));
  return left <= 0 ? 'Limite de carimbos por dia atingido.' : Math.min(left, rules.stampsPerVisit);
}
/** Emitido hoje, menos o que já foi estornado dessas mesmas emissões. */
export async function issuedToday(tx: Tx, accountId: string, timezone: string) {
  const [today] = await tx.$queryRaw<{ total: number }[]>`
    SELECT coalesce(sum(e.quantity + coalesce(r.quantity, 0) - coalesce(l.reversed, 0)), 0)::float8 AS total FROM benefit_ledger e
    LEFT JOIN benefit_ledger r ON r.tenant_id = e.tenant_id AND r.idempotency_key = 'reverse:stamp:' || e.id
    LEFT JOIN benefit_lots l ON l.tenant_id = e.tenant_id AND l.ledger_entry_id = e.id
    WHERE e.account_id = ${accountId}::uuid AND e.type = 'issue'
      AND e.created_at >= date_trunc('day', now() AT TIME ZONE ${timezone}) AT TIME ZONE ${timezone}`;
  return today!.total;
}

type StampOutcome = VisitResult['programs'][number];
/** Carimbos de uma visita em um programa. Nulo: a unidade não participa. O cliente deve estar travado. */
export async function stampVisit(tx: Tx, live: LiveVersion, customer: tenant_customers, visit: visits, timezone: string, actor: Actor): Promise<StampOutcome> {
  const rules = rulesOf(live);
  const result: StampOutcome = { programId: live.program_id, name: live.program.name, stamps: 0, progress: 0, target: rules.target, rewardsEarned: 0, skipped: null };
  const account = await lockAccount(tx, visit.tenant_id, live.program_id, customer.id);
  const limit = await visitLimit(tx, customer, account.id, rules, timezone);
  if (typeof limit === 'string') result.skipped = limit;
  else {
    const outcome = await addStamps(tx, account, live, limit, { type: 'issue', unitId: visit.unit_id, visitId: visit.id, keyPrefix: `visit:${visit.id}:${account.id}`, actor });
    Object.assign(result, { progress: outcome.progress, target: outcome.target, rewardsEarned: outcome.rewardsEarned });
    if (outcome.exhausted) result.skipped = 'O cliente já completou este cartão, que não se repete.';
    else {
      const issued = await tx.benefit_ledger.aggregate({ where: { visit_id: visit.id, account_id: account.id, type: 'issue' }, _sum: { quantity: true } });
      result.stamps = Number(issued._sum.quantity);
    }
  }
  if (result.skipped) {
    const open = await tx.stamp_cycles.findFirst({ where: { account_id: account.id, status: 'open' } });
    if (open) Object.assign(result, { progress: open.progress, target: open.target });
  }
  return result;
}
export const accruesAt = (live: LiveVersion, unitId: string) => inScope((live.rules as StampRules).accrualUnits, unitId);

/** Desfaz os carimbos de uma visita ou indicação. Cartão já completo e recompensa conquistada não mudam. */
export async function reverseStamps(tx: Tx, where: { visit_id: string; type: 'issue' } | { referral_reward_id: string; type: 'bonus' }, origin: { unitId: string; purchaseId?: string; reason: string; actor: Actor }) {
  let reversed = 0;
  let kept = 0;
  const entries = await tx.benefit_ledger.findMany({ where, orderBy: { id: 'asc' } });
  for (const e of entries) {
    await tx.$queryRaw`SELECT id FROM loyalty_accounts WHERE id = ${e.account_id}::uuid FOR UPDATE`;
    const cycle = await tx.stamp_cycles.findUniqueOrThrow({ where: { id: e.cycle_id! } });
    if (cycle.status === 'completed') kept += Number(e.quantity);
    const amount = cycle.status === 'open' ? Math.min(cycle.progress, Number(e.quantity)) : 0;
    if (!amount) continue;
    await tx.benefit_ledger.create({
      data: {
        tenant_id: e.tenant_id, account_id: e.account_id, unit_id: origin.unitId, type: 'reverse', quantity: -amount, cycle_id: cycle.id, purchase_id: origin.purchaseId ?? null,
        referral_reward_id: e.referral_reward_id, rule_version: e.rule_version, reason: origin.reason, idempotency_key: `reverse:stamp:${e.id}`, actor_type: origin.actor.type, actor_id: origin.actor.id,
      },
    });
    await tx.stamp_cycles.update({ where: { id: cycle.id }, data: { progress: { decrement: amount } } });
    await tx.loyalty_accounts.update({ where: { id: e.account_id }, data: { balance: { decrement: amount }, projection_version: { increment: 1 } } });
    reversed += amount;
  }
  return { reversed, kept };
}

// ---------- Leitura ----------
const expired = (d: Date | null) => Boolean(d && d <= new Date());

export async function cardPrograms(tx: Tx, customerId: string): Promise<CardProgram[]> {
  const [versions, accounts] = await Promise.all([
    liveVersions(tx),
    tx.loyalty_accounts.findMany({ where: { tenant_customer_id: customerId }, include: { cycles: { where: { status: 'open' }, include: { version: true } } } }),
  ]);
  return versions.map((v) => {
    const open = accounts.find((a) => a.program_id === v.program_id)?.cycles[0];
    const cycle = open && !expired(open.expires_at) ? open : undefined;
    // O cartão em andamento mostra as regras com que começou.
    const version = cycle?.version ?? v;
    const rules = rulesOf(version);
    const reward = rewardOf(version);
    return {
      id: v.program_id, name: v.program.name, status: v.program.status, target: rules.target, summary: summarizeStampRules(rules, reward.name),
      reward: { name: reward.name, description: reward.description, terms: reward.terms },
      progress: cycle?.progress ?? 0, cycleNumber: cycle?.number ?? 0, cycleExpiresAt: iso(cycle?.expires_at ?? null),
    };
  });
}

type FullGrant = reward_grants & { version: program_versions | null };
/** Condições de resgate. Direito ganho por indicação sempre exige o código do cliente e segue as unidades da recompensa. */
export const grantRules = (g: FullGrant): Pick<StampRules, 'requireCustomerCode' | 'redemptionUnits'> =>
  g.version ? rulesOf(g.version) : { requireCustomerCode: true, redemptionUnits: (g.reward_snapshot as { units: UnitScope }).units };
export function toGrant(g: FullGrant): Grant {
  const snapshot = rewardOf(g);
  const overdue = expired(g.expires_at) && (g.status === 'available' || g.status === 'reserved');
  return {
    id: g.id, rewardName: snapshot.name, terms: snapshot.terms, status: overdue ? 'expired' : g.status,
    grantedAt: g.granted_at.toISOString(), expiresAt: iso(g.expires_at), requiresCode: grantRules(g).requireCustomerCode,
  };
}
export async function customerGrants(tx: Tx, customerId: string) {
  const rows = await tx.reward_grants.findMany({
    // Troca cancelada devolveu os pontos: não é um direito que o cliente teve.
    where: { tenant_customer_id: customerId, NOT: { points_cost: { not: null }, status: 'cancelled' } },
    include: { version: true }, orderBy: { granted_at: 'desc' }, take: 50,
  });
  return rows.map(toGrant);
}
