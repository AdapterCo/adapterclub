/** Situação das filas e das rotinas, usada pela administração, pelas métricas e pelo worker. */
import type { QueueName } from '@club/contracts';
import { type Db, Prisma, type Tx } from '@club/db';

const QUEUES: { name: QueueName; table: string; pending: string; failed: string; at: string; retryable: boolean }[] = [
  { name: 'outbox', table: 'outbox_events', pending: "status = 'pending'", failed: "status = 'failed'", at: 'created_at', retryable: true },
  { name: 'webhooks', table: 'webhook_deliveries', pending: "status = 'pending'", failed: "status = 'failed'", at: 'created_at', retryable: true },
  { name: 'messages', table: 'messages', pending: "status IN ('pending', 'sending')", failed: "status = 'failed' AND created_at > now() - interval '7 days'", at: 'created_at', retryable: false },
  { name: 'integrationEvents', table: 'integration_events', pending: "status = 'pending' AND NOT test", failed: "status = 'rejected' AND NOT test", at: 'received_at', retryable: false },
  { name: 'wallets', table: 'wallet_passes', pending: 'due_at <= now() AND last_error IS NULL', failed: 'last_error IS NOT NULL', at: 'due_at', retryable: false },
  { name: 'exports', table: 'export_jobs', pending: "status IN ('pending', 'running')", failed: "status = 'failed'", at: 'created_at', retryable: true },
];

export async function queueStates(tx: Tx) {
  const states: { name: QueueName; pending: number; failed: number; oldest: Date | null; retryable: boolean }[] = [];
  for (const q of QUEUES) {
    const [row] = await tx.$queryRaw<{ pending: number; failed: number; oldest: Date | null }[]>`
      SELECT count(*) FILTER (WHERE ${Prisma.raw(q.pending)})::int AS pending, count(*) FILTER (WHERE ${Prisma.raw(q.failed)})::int AS failed, min(${Prisma.raw(q.at)}) FILTER (WHERE ${Prisma.raw(q.pending)}) AS oldest FROM ${Prisma.raw(q.table)}`;
    states.push({ name: q.name, ...row!, retryable: q.retryable });
  }
  return states;
}

/** Executa a rotina e registra o resultado. A falha do registro não esconde a da rotina. */
export async function withHeartbeat<T>(db: Db, job: string, run: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const save = (data: { last_success_at: Date } | { last_failure_at: Date; last_error: string }) => {
    const row = { ...data, duration_ms: Math.round(performance.now() - started) };
    return db.client.worker_heartbeats.upsert({ where: { job }, create: { job, ...row }, update: row });
  };
  let result: T;
  try {
    result = await run();
  } catch (e) {
    const { name, code } = e as Error & { code?: string };
    // Só tipo e código: a mensagem pode citar dados pessoais.
    await save({ last_failure_at: new Date(), last_error: [name, code].filter(Boolean).join(' ').slice(0, 100) }).catch(() => {});
    throw e;
  }
  await save({ last_success_at: new Date() });
  return result;
}
