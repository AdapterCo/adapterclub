import { loadEnv } from '@club/config';
import { Db } from '@club/db';
import { writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { channelFrom, deliverWebhooks, dispatchMessages, queueNotifications, recoverStuck, runAutomations, runCampaigns, settleSubscriptions, syncTemplates, syncWallets, walletsFrom, webhookSettings, withHeartbeat } from '@club/domain';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { pino } from 'pino';
import { cleanup, type Enqueue, expireDue, exportPending, relayOutbox, settleReferrals, type Subscriptions } from './jobs.ts';

const env = loadEnv();
const log = pino({ level: env.LOG_LEVEL });
const db = new Db(env.DATABASE_URL, 8);
const channel = channelFrom(env);
const wallets = walletsFrom(env);
const SECOND = 1000;

// Filas externas assinam aqui. Campanhas, automações, carteiras e webhooks não dependem de fila: leem o próprio banco.
const subscriptions: Subscriptions = {};
let enqueue: Enqueue = () => Promise.resolve();

const jobs: Record<string, { every: number; run: () => Promise<unknown> }> = {
  relay: { every: 5 * SECOND, run: () => relayOutbox(db, subscriptions, (queue, event) => enqueue(queue, event)) },
  expire: { every: 60 * SECOND, run: () => expireDue(db) },
  referrals: { every: 60 * SECOND, run: () => settleReferrals(db) },
  exports: { every: 60 * SECOND, run: () => exportPending(db) },
  cleanup: { every: 3600 * SECOND, run: () => cleanup(db) },
  automations: { every: 30 * SECOND, run: () => runAutomations(db) },
  notifications: { every: 30 * SECOND, run: () => queueNotifications(db) },
  campaigns: { every: 10 * SECOND, run: () => runCampaigns(db) },
  wallets: { every: 5 * SECOND, run: () => syncWallets(db, wallets) },
  webhooks: { every: 5 * SECOND, run: () => deliverWebhooks(db, webhookSettings(env)) },
  subscriptions: { every: 60 * SECOND, run: () => settleSubscriptions(db) },
  ...(channel && {
    dispatch: { every: 5 * SECOND, run: async () => ({ recovered: await recoverStuck(db), ...(await dispatchMessages(db, channel)) }) },
    templates: { every: 60 * SECOND, run: () => syncTemplates(db, channel) },
  }),
};
/** Conferido pela verificação de saúde do container: só muda quando uma rotina termina bem. */
const alive = path.join(os.tmpdir(), 'club-worker-alive');
const execute = async (name: string) => {
  const result = await withHeartbeat(db, name, jobs[name]!.run);
  writeFileSync(alive, '');
  return result;
};
const failed = (job: string | undefined, e: Error & { code?: string }) => log.error({ job, name: e.name, code: e.code }, 'job falhou');

/** Com Redis: várias réplicas dividem o trabalho. */
async function startQueues(url: string) {
  const connection = new Redis(url, { maxRetriesPerRequest: null });
  connection.on('error', (e) => log.warn({ name: e.name }, 'Redis indisponível'));
  const queues = new Map([...new Set(Object.values(subscriptions).flat())].map((name) => [name, new Queue(name, { connection })]));
  enqueue = async (queue, event) => {
    await queues.get(queue)!.add(event.type, event, { jobId: event.id, attempts: 5, backoff: { type: 'exponential', delay: 2000 } });
  };
  const maintenance = new Queue('maintenance', { connection });
  // Agendadores com id fixo: reiniciar ou ter várias réplicas não duplica execuções. Os que saíram do código são removidos.
  for (const { key } of await maintenance.getJobSchedulers()) if (!jobs[key]) await maintenance.removeJobScheduler(key);
  for (const [name, { every }] of Object.entries(jobs)) await maintenance.upsertJobScheduler(name, { every }, { name });
  // Um envio lento não segura vencimentos nem indicações.
  const worker = new Worker('maintenance', async (job) => (jobs[job.name] ? execute(job.name) : undefined), { connection, concurrency: 5, removeOnComplete: { count: 100 }, removeOnFail: { count: 1000 } });
  worker.on('completed', (job, result: unknown) => log.debug({ job: job.name, result }, 'job concluído'));
  worker.on('failed', (job, e) => failed(job?.name, e));
  return async () => {
    await worker.close();
    await Promise.all([maintenance.close(), ...[...queues.values()].map((q) => q.close())]);
    connection.disconnect();
  };
}

/** Sem Redis, só em desenvolvimento e teste (packages/config exige Redis nos demais): as mesmas rotinas em temporizadores. */
function startTimers() {
  const running = new Map<string, Promise<void>>();
  const tick = (name: string) => {
    if (running.has(name)) return;
    running.set(name, execute(name).then((result) => log.debug({ job: name, result }, 'job concluído'), (e: Error) => failed(name, e)).finally(() => running.delete(name)));
  };
  const timers = Object.entries(jobs).map(([name, { every }]) => {
    tick(name);
    return setInterval(() => tick(name), env.APP_ENV === 'test' ? Math.min(every, 2 * SECOND) : every);
  });
  return async () => {
    timers.forEach(clearInterval);
    await Promise.all(running.values());
  };
}

const close = env.REDIS_URL ? await startQueues(env.REDIS_URL) : startTimers();
log.info({ mode: env.REDIS_URL ? 'redis' : 'local', whatsapp: env.WHATSAPP_PROVIDER, appleWallet: env.APPLE_WALLET_PROVIDER, googleWallet: env.GOOGLE_WALLET_PROVIDER }, 'Worker pronto');
for (const [wallet, problem] of Object.entries(wallets.problems)) if (problem) log.error({ wallet, problem }, 'carteira desligada: credencial com problema');

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await close();
  await db.close();
}
process.on('SIGTERM', () => void stop());
process.on('SIGINT', () => void stop());
