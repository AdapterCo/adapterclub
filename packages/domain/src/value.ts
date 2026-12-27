/**
 * Motor de pontos e cashback: lotes com vencimento, reserva, consumo, estorno e débito.
 * Quem chama abre a transação e trava o cliente com `lockCustomer` antes de qualquer outra linha.
 * Invariantes por conta: soma(ledger) = balance - debt e soma(lots.remaining) = balance.
 */
import { summarizeValueRules, type ValueBalance, type ValueRules, type ValueType } from '@club/contracts';
import type { allocation_type, benefit_lots, ledger_type, loyalty_accounts, program_versions, programs, purchases, redemptions, tenant_customers, Tx } from '@club/db';
import { type Actor, DomainConflict, emit } from './index.ts';

const DAY = 86_400_000;
export const RETURN_GRACE_DAYS = 30;
const SYSTEM: Actor = { type: 'system', id: null, requestId: 'expiry' };

export const valueRulesOf = (v: { rules: unknown }) => v.rules as ValueRules;
export const isValue = (type: string): type is ValueType => type === 'points' || type === 'cashback';
const sum = (rows: bigint[]) => rows.reduce((a, b) => a + b, 0n);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

/**
 * Primeira trava de toda operação de benefício. A ordem única (cliente, conta, demais linhas) evita deadlock
 * entre visita, compra, troca e worker. NO KEY não bloqueia inserções que só referenciam o cliente.
 */
export async function lockCustomer(tx: Tx, id: string): Promise<tenant_customers | null> {
  await tx.$queryRaw`SELECT id FROM tenant_customers WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
  return tx.tenant_customers.findUnique({ where: { id } });
}

export type Origin = {
  unitId: string | null; actor: Actor; ruleVersion: number; purchaseId?: string; redemptionId?: string; referralRewardId?: string; automationRunId?: string; reason?: string; key: string;
};
type Hold = { purchase_id: string } | { redemption_id: string };

function post(tx: Tx, account: loyalty_accounts, type: ledger_type, quantity: bigint, o: Origin) {
  return tx.benefit_ledger.create({
    data: {
      tenant_id: account.tenant_id, account_id: account.id, unit_id: o.unitId, type, quantity, rule_version: o.ruleVersion, idempotency_key: o.key,
      purchase_id: o.purchaseId ?? null, redemption_id: o.redemptionId ?? null, referral_reward_id: o.referralRewardId ?? null, automation_run_id: o.automationRunId ?? null, reason: o.reason ?? null, actor_type: o.actor.type, actor_id: o.actor.id,
    },
  });
}
const project = (tx: Tx, accountId: string, balance: bigint, debt = 0n) => tx.loyalty_accounts.update({
  where: { id: accountId }, data: { balance: { increment: balance }, debt: { increment: debt }, projection_version: { increment: 1 } },
});
const allocate = (tx: Tx, lot: benefit_lots, type: allocation_type, amount: bigint, link: { ledger_entry_id?: string; purchase_id?: string | null; redemption_id?: string | null } = {}) =>
  tx.benefit_allocations.createMany({ data: { tenant_id: lot.tenant_id, lot_id: lot.id, type, amount, ...link } });

/** Lotes com saldo, do vencimento mais próximo ao mais distante. */
async function openLots(tx: Tx, accountId: string) {
  const lots = await tx.benefit_lots.findMany({ where: { account_id: accountId, remaining: { gt: 0 } }, orderBy: { id: 'asc' } });
  return lots.sort((a, b) => (a.expires_at?.getTime() ?? Infinity) - (b.expires_at?.getTime() ?? Infinity) || (a.id < b.id ? -1 : 1));
}
const free = (l: benefit_lots) => l.remaining - l.reserved;
const usable = (l: benefit_lots, now: Date) => l.available_at <= now && (!l.expires_at || l.expires_at > now);

/** Baixa lotes vencidos. Parte presa em reserva ativa só vence quando a reserva é liberada. */
export async function expireLots(tx: Tx, account: loyalty_accounts, ruleVersion: number) {
  const now = new Date();
  let expired = 0n;
  for (const lot of await openLots(tx, account.id)) {
    const amount = free(lot);
    if (!lot.expires_at || lot.expires_at > now || amount === 0n) continue;
    const entry = await post(tx, account, 'expire', -amount, { unitId: null, actor: SYSTEM, ruleVersion, key: `expire:lot:${lot.id}:${lot.remaining}` });
    await tx.benefit_lots.update({ where: { id: lot.id }, data: { remaining: { decrement: amount }, expired: { increment: amount } } });
    await allocate(tx, lot, 'expire', amount, { ledger_entry_id: entry.id });
    expired += amount;
  }
  if (expired) {
    await project(tx, account.id, -expired);
    await emit(tx, account.tenant_id, 'benefit.expired', { accountId: account.id, amount: Number(expired) });
  }
  return expired;
}

/** Usa saldo livre para quitar débito de estorno. Saldo e débito caem juntos: o extrato não muda. */
async function settleDebt(tx: Tx, accountId: string) {
  let { debt } = await tx.loyalty_accounts.findUniqueOrThrow({ where: { id: accountId } });
  for (const lot of debt ? await openLots(tx, accountId) : []) {
    const amount = min(debt, free(lot));
    if (!amount) continue;
    await tx.benefit_lots.update({ where: { id: lot.id }, data: { remaining: { decrement: amount } } });
    await allocate(tx, lot, 'debt', amount);
    await project(tx, accountId, -amount, -amount);
    debt -= amount;
  }
}

export async function credit(
  tx: Tx, account: loyalty_accounts, type: 'issue' | 'adjust' | 'restore' | 'bonus', amount: number, origin: Origin,
  window: { holdDays?: number; validityDays?: number | null; expiresAt?: Date | null },
) {
  const start = new Date(Date.now() + (window.holdDays ?? 0) * DAY);
  const expires = window.expiresAt !== undefined ? window.expiresAt : window.validityDays ? new Date(start.getTime() + window.validityDays * DAY) : null;
  const entry = await post(tx, account, type, BigInt(amount), origin);
  const lot = await tx.benefit_lots.create({
    data: {
      tenant_id: account.tenant_id, account_id: account.id, ledger_entry_id: entry.id, purchase_id: type === 'issue' ? (origin.purchaseId ?? null) : null,
      granted: amount, remaining: amount, available_at: start, expires_at: expires,
    },
  });
  await project(tx, account.id, BigInt(amount));
  await settleDebt(tx, account.id);
  return lot;
}

/** Reserva pelo vencimento mais próximo. Devolve o primeiro vencimento: a reserva não pode durar mais que ele. */
export async function reserveCredit(tx: Tx, account: loyalty_accounts, amount: number, hold: Hold) {
  const now = new Date();
  const lots = (await openLots(tx, account.id)).filter((l) => usable(l, now));
  if (sum(lots.map(free)) < BigInt(amount)) throw new DomainConflict('INSUFFICIENT_BALANCE', 'Saldo disponível insuficiente.');
  let left = BigInt(amount);
  let firstExpiry: Date | null = null;
  for (const lot of lots) {
    const take = min(left, free(lot));
    if (!take) continue;
    await tx.benefit_lots.update({ where: { id: lot.id }, data: { reserved: { increment: take } } });
    await allocate(tx, lot, 'reserve', take, hold);
    firstExpiry ??= lot.expires_at;
    left -= take;
    if (!left) break;
  }
  return firstExpiry;
}

const held = (tx: Tx, hold: Hold) => tx.benefit_allocations.findMany({ where: { ...hold, type: 'reserve' }, include: { lot: { include: { account: true } } } });

/** Chamar uma única vez, ao encerrar a compra ou o resgate que segurava o saldo. */
async function releaseCredit(tx: Tx, hold: Hold) {
  const rows = await held(tx, hold);
  for (const { lot, amount } of rows) {
    await tx.benefit_lots.update({ where: { id: lot.id }, data: { reserved: { decrement: amount } } });
    await allocate(tx, lot, 'release', amount, hold);
  }
  const account = rows[0]?.lot.account;
  if (!account) return;
  const last = await tx.benefit_ledger.findFirstOrThrow({ where: { account_id: account.id }, orderBy: { id: 'desc' } });
  await expireLots(tx, account, last.rule_version);
  await settleDebt(tx, account.id);
}

export async function consumeCredit(tx: Tx, hold: Hold, origin: Origin) {
  const rows = await held(tx, hold);
  const amount = sum(rows.map((r) => r.amount));
  if (!rows[0]) return;
  const { account } = rows[0].lot;
  const entry = await post(tx, account, 'redeem', -amount, origin);
  for (const row of rows) {
    await tx.benefit_lots.update({ where: { id: row.lot_id }, data: { reserved: { decrement: row.amount }, remaining: { decrement: row.amount } } });
    await allocate(tx, row.lot, 'consume', row.amount, { ...hold, ledger_entry_id: entry.id });
  }
  await project(tx, account.id, -amount);
}

/** Retira saldo livre: primeiro do lote indicado, depois do vencimento mais próximo. Devolve o que faltou. */
async function takeFree(tx: Tx, account: loyalty_accounts, amount: bigint, entryId: string, type: 'reverse' | 'adjust', firstLot?: string) {
  let left = amount;
  const lots = (await openLots(tx, account.id)).sort((a, b) => Number(b.id === firstLot) - Number(a.id === firstLot));
  for (const lot of lots) {
    const take = min(left, free(lot));
    if (!take) continue;
    await tx.benefit_lots.update({ where: { id: lot.id }, data: { remaining: { decrement: take } } });
    await allocate(tx, lot, type, take, { ledger_entry_id: entryId });
    left -= take;
  }
  return left;
}

export async function debitAdjustment(tx: Tx, account: loyalty_accounts, amount: number, origin: Origin) {
  const total = sum((await openLots(tx, account.id)).map(free));
  if (total < BigInt(amount)) throw new DomainConflict('INSUFFICIENT_BALANCE', 'O saldo livre do cliente é menor que o ajuste.');
  const entry = await post(tx, account, 'adjust', -BigInt(amount), origin);
  await takeFree(tx, account, BigInt(amount), entry.id, 'adjust');
  await project(tx, account.id, -BigInt(amount));
}

/**
 * Reverte o benefício gerado por uma compra até o acumulado `target`. O que já venceu não é cobrado de novo.
 * O que já foi usado vira débito, quitado só com créditos futuros.
 */
export async function reverseEarning(tx: Tx, account: loyalty_accounts, lot: benefit_lots, target: number, origin: Origin) {
  const goal = min(BigInt(target), lot.granted - lot.expired);
  const amount = goal - lot.reversed;
  if (amount <= 0n) return { amount: 0, debt: 0 };
  const entry = await post(tx, account, 'reverse', -amount, origin);
  const missing = await takeFree(tx, account, amount, entry.id, 'reverse', lot.id);
  await tx.benefit_lots.update({ where: { id: lot.id }, data: { reversed: { increment: amount } } });
  await project(tx, account.id, -(amount - missing), missing);
  return { amount: Number(amount), debt: Number(missing) };
}

/** Devolve cashback usado em uma compra estornada, com ao menos 30 dias para usar de novo. */
export async function restoreCredit(tx: Tx, purchase: purchases, amount: number, origin: Origin) {
  const used = await tx.benefit_allocations.findMany({ where: { purchase_id: purchase.id, type: 'consume' }, include: { lot: { include: { account: true } } } });
  const grace = Date.now() + RETURN_GRACE_DAYS * DAY;
  const expiresAt = used.some((u) => !u.lot.expires_at) ? null : new Date(Math.max(grace, ...used.map((u) => u.lot.expires_at!.getTime())));
  await credit(tx, used[0]!.lot.account, 'restore', amount, origin, { expiresAt });
}

// ---------- Encerramento de reservas ----------
/** Libera cashback e cupom de uma compra aberta. O cliente deve estar travado e a compra, aberta. */
export async function closeOpenPurchase(tx: Tx, purchase: purchases, status: 'cancelled' | 'expired') {
  const now = new Date();
  await tx.purchases.update({ where: { id: purchase.id }, data: { status, closed_at: now } });
  await releaseCredit(tx, { purchase_id: purchase.id });
  const usage = await tx.coupon_usages.findFirst({ where: { purchase_id: purchase.id, status: 'reserved' } });
  if (usage) await releaseCoupon(tx, usage, status);
  await emit(tx, purchase.tenant_id, `purchase.${status}`, { purchaseId: purchase.id });
}

export async function releaseCoupon(tx: Tx, usage: { id: string; coupon_id: string; campaign_id: string }, status: 'cancelled' | 'expired' | 'reverted') {
  await tx.coupon_usages.update({ where: { id: usage.id }, data: { status, closed_at: new Date() } });
  // Mesma ordem da reserva: campanha antes do código.
  await tx.coupon_campaigns.update({ where: { id: usage.campaign_id }, data: { uses: { decrement: 1 } } });
  await tx.coupons.update({ where: { id: usage.coupon_id }, data: { uses: { decrement: 1 } } });
}

/** Desfaz a reserva de uma troca por pontos: devolve pontos e estoque e cancela o direito. */
export async function closeReservedExchange(tx: Tx, redemption: redemptions, status: 'cancelled' | 'expired') {
  const now = new Date();
  await tx.redemptions.update({ where: { id: redemption.id }, data: { status, closed_at: now } });
  const grant = await tx.reward_grants.update({ where: { id: redemption.grant_id }, data: { status: 'cancelled', closed_at: now } });
  await tx.rewards.updateMany({ where: { id: grant.reward_id, stock: { not: null } }, data: { stock: { increment: 1 } } });
  await releaseCredit(tx, { redemption_id: redemption.id });
  await emit(tx, redemption.tenant_id, `reward.exchange_${status}`, { redemptionId: redemption.id });
}

/** Encerra o que venceu e o worker ainda não tratou, para não travar saldo do cliente. Cliente travado. */
export async function releaseStale(tx: Tx, customerId: string) {
  const due = { tenant_customer_id: customerId, expires_at: { lte: new Date() } };
  const purchases = await tx.purchases.findMany({ where: { ...due, status: 'open' } });
  for (const p of purchases) await closeOpenPurchase(tx, p, 'expired');
  const exchanges = await tx.redemptions.findMany({ where: { ...due, status: 'reserved', grant: { points_cost: { not: null } } } });
  for (const r of exchanges) await closeReservedExchange(tx, r, 'expired');
  return purchases.length + exchanges.length;
}

// ---------- Leitura ----------
const iso = (d: Date) => d.toISOString();
type WithVersion = programs & { versions: program_versions[] };

/** Saldos do cliente. Programa pausado continua aparecendo enquanto houver saldo ou débito. */
export async function customerBalances(tx: Tx, customerId: string): Promise<ValueBalance[]> {
  const all: WithVersion[] = await tx.programs.findMany({
    where: { type: { in: ['points', 'cashback'] }, current_version: { not: null } }, include: { versions: { where: { published_at: { not: null } } } }, orderBy: { published_at: 'asc' },
  });
  const accounts = await tx.loyalty_accounts.findMany({ where: { tenant_customer_id: customerId, program_id: { in: all.map((p) => p.id) } }, include: { lots: { where: { remaining: { gt: 0 } } } } });
  const now = new Date();
  return all.flatMap((p): ValueBalance[] => {
    const account = accounts.find((a) => a.program_id === p.id);
    const live = p.status === 'published';
    const valid = (account?.lots ?? []).filter((l) => !l.expires_at || l.expires_at > now);
    if (!live && !valid.length && !account?.debt) return [];
    const rules = valueRulesOf(p.versions.find((v) => v.version === p.current_version)!);
    const ready = valid.filter((l) => l.available_at <= now);
    const next = ready.filter((l) => l.expires_at && free(l) > 0n).sort((a, b) => a.expires_at!.getTime() - b.expires_at!.getTime())[0];
    return [{
      id: p.id, type: p.type as ValueType, name: p.name, summary: summarizeValueRules(rules), live,
      available: Number(sum(ready.map(free))), pending: Number(sum(valid.filter((l) => l.available_at > now).map(free))), reserved: Number(sum(valid.map((l) => l.reserved))),
      debt: Number(account?.debt ?? 0n), nextExpiry: next ? { amount: Number(free(next)), at: iso(next.expires_at!) } : null,
      minRedeem: rules.minRedeem, maxUseBps: 'maxUseBps' in rules ? rules.maxUseBps : null, requiresCode: rules.requireCustomerCode, redemptionUnits: rules.redemptionUnits,
    }];
  });
}
