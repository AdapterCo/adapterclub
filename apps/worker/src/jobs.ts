/** Rotinas do worker. Todas são idempotentes e podem rodar em paralelo ou após reinício. */
import type { Db } from '@club/db';
import { type Actor, emit, expireCycle, expireLots, fanOut, lockCustomer, lockWholeReferral, referralRulesOf, rejectReferral, releaseStale, runPendingExports, settleReferral } from '@club/domain';

const actor: Actor = { type: 'system', id: null, requestId: 'worker' };
const BATCH = 200;

/** Libera reservas vencidas e encerra direitos, cartões, pontos e cashback vencidos. */
export async function expireDue(db: Db) {
  const now = new Date();
  const due = await db.system(async (tx) => ({
    reservations: await tx.redemptions.findMany({ where: { status: 'reserved', expires_at: { lte: now }, grant: { points_cost: null } }, take: BATCH, select: { id: true, grant_id: true, tenant_id: true } }),
    purchases: await tx.purchases.findMany({ where: { status: 'open', expires_at: { lte: now } }, take: BATCH, select: { tenant_customer_id: true, tenant_id: true } }),
    exchanges: await tx.redemptions.findMany({
      where: { status: 'reserved', expires_at: { lte: now }, grant: { points_cost: { not: null } } }, take: BATCH, select: { tenant_customer_id: true, tenant_id: true },
    }),
    cycles: await tx.stamp_cycles.findMany({ where: { status: 'open', expires_at: { lte: now } }, take: BATCH, select: { id: true, account_id: true, tenant_id: true } }),
  }));

  let reservations = 0;
  for (const r of due.reservations) {
    await db.tenant(r.tenant_id, async (tx) => {
      // Mesma ordem de lock da API (direito primeiro): confirma ou expira, nunca os dois.
      await tx.$queryRaw`SELECT id FROM reward_grants WHERE id = ${r.grant_id}::uuid FOR UPDATE`;
      const expired = await tx.redemptions.updateMany({ where: { id: r.id, status: 'reserved', expires_at: { lte: now } }, data: { status: 'expired', closed_at: now } });
      if (!expired.count) return;
      await tx.reward_grants.updateMany({ where: { id: r.grant_id, status: 'reserved' }, data: { status: 'available' } });
      await emit(tx, r.tenant_id, 'reward.reservation_expired', { redemptionId: r.id, grantId: r.grant_id });
      reservations++;
    });
  }

  // Compras abertas e trocas por pontos: a mesma rotina que a API usa, com o cliente travado.
  const stale = new Map([...due.purchases, ...due.exchanges].map((r) => [r.tenant_customer_id, r.tenant_id]));
  let released = 0;
  for (const [customerId, tenantId] of stale) {
    released += await db.tenant(tenantId, async (tx) => {
      await lockCustomer(tx, customerId);
      return releaseStale(tx, customerId);
    });
  }

  // Depois das reservas: o que elas seguravam e já venceu entra nesta mesma passada.
  const lots = await db.system((tx) => tx.$queryRaw<{ account_id: string; tenant_id: string; customer_id: string }[]>`
    SELECT DISTINCT l.account_id, l.tenant_id, a.tenant_customer_id AS customer_id FROM benefit_lots l JOIN loyalty_accounts a ON a.id = l.account_id
    WHERE l.expires_at <= now() AND l.remaining > l.reserved LIMIT ${BATCH}`);
  let balances = 0;
  for (const l of lots) {
    await db.tenant(l.tenant_id, async (tx) => {
      await lockCustomer(tx, l.customer_id);
      const account = await tx.loyalty_accounts.findUniqueOrThrow({ where: { id: l.account_id }, include: { program: true } });
      if (await expireLots(tx, account, account.program.current_version!)) balances++;
    });
  }

  let cycles = 0;
  for (const c of due.cycles) {
    await db.tenant(c.tenant_id, async (tx) => {
      await tx.$queryRaw`SELECT id FROM loyalty_accounts WHERE id = ${c.account_id}::uuid FOR UPDATE`;
      const cycle = await tx.stamp_cycles.findUnique({ where: { id: c.id }, include: { version: true } });
      if (cycle?.status !== 'open') return;
      await expireCycle(tx, cycle, null, actor);
      cycles++;
    });
  }

  // Depois das reservas: um direito vencido que estava reservado já voltou a "available".
  const grants = await db.system(async (tx) => {
    // Trava antes de atualizar: com `limit`, o Prisma não reconfere a situação depois de esperar outra instância.
    const free = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM reward_grants WHERE status = 'available' AND expires_at <= ${now} ORDER BY id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`;
    const expired = await tx.reward_grants.updateManyAndReturn({ where: { id: { in: free.map((g) => g.id) } }, data: { status: 'expired', closed_at: now } });
    for (const g of expired) await emit(tx, g.tenant_id, 'reward.expired', { grantId: g.id, customerId: g.tenant_customer_id });
    return expired.length;
  });
  return { reservations, cycles, grants, released, balances };
}

/** Paga indicações cujo prazo de devolução terminou e encerra as que não tiveram visita nem compra a tempo. */
export async function settleReferrals(db: Db) {
  const due = await db.system((tx) => tx.$queryRaw<{ id: string; tenant_id: string; timezone: string }[]>`
    SELECT f.id, f.tenant_id, t.timezone FROM referrals f JOIN referral_rules r ON r.id = f.rule_id JOIN tenants t ON t.id = f.tenant_id
    WHERE (f.status = 'pending' AND f.pending_until <= now())
      OR (f.status = 'associated' AND f.associated_at + make_interval(days => (r.rules->>'qualifyDays')::int) <= now()) LIMIT ${BATCH}`);
  let settled = 0;
  let expired = 0;
  for (const d of due) {
    await db.tenant(d.tenant_id, async (tx) => {
      const referral = await lockWholeReferral(tx, d.id);
      const now = new Date();
      if (referral?.status === 'pending' && referral.pending_until! <= now) {
        await settleReferral(tx, referral, actor, d.timezone);
        settled++;
      } else if (referral?.status === 'associated') {
        const { qualifyDays } = referralRulesOf(referral.rule);
        if (!qualifyDays || referral.associated_at!.getTime() + qualifyDays * 86_400_000 > now.getTime()) return;
        await rejectReferral(tx, referral, 'qualification_expired', actor);
        expired++;
      }
    });
  }
  return { settled, expired };
}

export const exportPending = runPendingExports;

export type Enqueue = (queue: string, event: { id: string; tenantId: string; type: string; payload: unknown }) => Promise<void>;
export type Subscriptions = Record<string, string[]>;
const MAX_ATTEMPTS = 10;

/**
 * Entrega eventos da outbox às filas assinantes, no mínimo uma vez: o consumidor deduplica pelo id.
 * Evento sem assinante é só marcado como publicado. As entregas de webhook nascem aqui, na mesma transação.
 */
export async function relayOutbox(db: Db, subscriptions: Subscriptions, enqueue: Enqueue) {
  return db.system(async (tx) => {
    const events = await tx.$queryRaw<{ id: string; tenant_id: string; type: string; payload: unknown; attempts: number; created_at: Date }[]>`
      SELECT id, tenant_id, type, payload, attempts, created_at FROM outbox_events
      WHERE status = 'pending' AND available_at <= now() ORDER BY created_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`;
    let published = 0;
    let failed = 0;
    for (const e of events) {
      // Um erro do PostgreSQL invalida a transação: sem o ponto de retorno, um evento ruim travaria a fila de todas as empresas.
      await tx.$executeRaw`SAVEPOINT outbox_event`;
      try {
        await fanOut(tx, e);
        for (const queue of subscriptions[e.type] ?? []) await enqueue(queue, { id: e.id, tenantId: e.tenant_id, type: e.type, payload: e.payload });
        await tx.outbox_events.update({ where: { id: e.id }, data: { status: 'published', published_at: new Date() } });
        await tx.$executeRaw`RELEASE SAVEPOINT outbox_event`;
        published++;
      } catch (error) {
        await tx.$executeRaw`ROLLBACK TO SAVEPOINT outbox_event`;
        const attempts = e.attempts + 1;
        await tx.outbox_events.update({
          where: { id: e.id },
          data: {
            attempts, last_error: (error as Error).name, status: attempts >= MAX_ATTEMPTS ? 'failed' : 'pending',
            available_at: new Date(Date.now() + Math.min(2 ** attempts, 3600) * 1000),
          },
        });
        failed++;
      }
    }
    return { published, failed };
  });
}

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

/**
 * Aparelho que digitou um número já cadastrado ganha uma identidade vazia, à espera da liberação da loja.
 * Sem cartão, contato nem pedido aberto depois de 30 dias, ela não serve para nada: ao voltar, a pessoa recebe outra.
 */
const dropIdleDevices = (db: Db) => db.system(async (tx) => {
  const idle = await tx.$queryRaw<{ id: string }[]>`
    SELECT c.id FROM customers c WHERE c.created_at <= ${daysAgo(30)}
      AND NOT EXISTS (SELECT 1 FROM tenant_customers t WHERE t.customer_id = c.id)
      AND NOT EXISTS (SELECT 1 FROM customer_contacts k WHERE k.customer_id = c.id)
      AND NOT EXISTS (SELECT 1 FROM device_requests r WHERE r.customer_id = c.id)
    ORDER BY c.id LIMIT 1000 FOR UPDATE SKIP LOCKED`;
  const ids = idle.map((c) => c.id);
  await tx.auth_sessions.deleteMany({ where: { customer_id: { in: ids } } });
  return (await tx.customers.deleteMany({ where: { id: { in: ids } } })).count;
});

/** Retenção curta de dados técnicos. Prazos sujeitos à política aprovada (docs/security). */
export async function cleanup(db: Db): Promise<Record<string, number>> {
  const devices = await dropIdleDevices(db);
  return db.system(async (tx) => {
    const now = new Date();
    const results = {
      rateLimits: await tx.rate_limits.deleteMany({ where: { expires_at: { lte: now } } }),
      otp: await tx.otp_challenges.deleteMany({ where: { expires_at: { lte: daysAgo(1) } } }),
      codes: await tx.identification_codes.deleteMany({ where: { expires_at: { lte: daysAgo(1) } } }),
      deviceRequests: await tx.device_requests.deleteMany({ where: { expires_at: { lte: daysAgo(1) } } }),
      sessions: await tx.auth_sessions.deleteMany({ where: { expires_at: { lte: daysAgo(30) } } }),
      staffTokens: await tx.staff_tokens.deleteMany({ where: { expires_at: { lte: daysAgo(30) } } }),
      // Arquivo exportado tem dados pessoais: some ao vencer. O registro do pedido fica.
      exports: await tx.export_jobs.updateMany({ where: { status: 'ready', expires_at: { lte: now } }, data: { status: 'expired', content: null } }),
      openedReferrals: await tx.referrals.deleteMany({ where: { status: 'captured', created_at: { lte: daysAgo(400) } } }),
      capture: await tx.capture_sessions.deleteMany({ where: { created_at: { lte: daysAgo(400) } } }),
      idempotency: await tx.idempotency_records.deleteMany({ where: { created_at: { lte: daysAgo(30) } } }),
      // A Meta reenvia por até 7 dias: depois disso a deduplicação não é mais necessária.
      webhooks: await tx.webhook_events.deleteMany({ where: { received_at: { lte: daysAgo(30) } } }),
      // O aparelho já recebeu a versão sem validade; o identificador dele não serve para mais nada.
      walletDevices: await tx.wallet_devices.deleteMany({ where: { pass: { status: 'inactive', updated_at: { lte: daysAgo(30) } } } }),
      deliveries: await tx.webhook_deliveries.deleteMany({ where: { OR: [{ status: 'delivered', created_at: { lte: daysAgo(30) } }, { created_at: { lte: daysAgo(90) } }] } }),
      integrationTests: await tx.integration_events.deleteMany({ where: { test: true, received_at: { lte: daysAgo(30) } } }),
      outbox: await tx.outbox_events.deleteMany({ where: { status: 'published', published_at: { lte: daysAgo(30) } } }),
    };
    return { ...Object.fromEntries(Object.entries(results).map(([k, v]) => [k, v.count])), devices };
  });
}
