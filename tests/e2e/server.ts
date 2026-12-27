/** Sobe o sistema inteiro para o E2E: PostgreSQL real e vazio, API, worker e os dois apps Next compilados. */
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { loadEnv } from '@club/config';
import { Db } from '@club/db';
import { startLocalDatabase } from '@club/db/local';
import { createApp } from '../../apps/api/src/app.ts';
import { PORTS } from '../../playwright.config.ts';

const root = path.resolve(import.meta.dirname, '../..');
const url = (port: number) => `http://localhost:${port}`;
const run = path.join(os.tmpdir(), 'adapter-club-e2e', randomUUID());
const children: ChildProcess[] = [];

function next(name: 'admin' | 'card', ...args: string[]) {
  const cwd = path.join(root, 'apps', name);
  const cli = createRequire(path.join(cwd, 'package.json')).resolve('next/dist/bin/next');
  const child = spawn(process.execPath, [cli, ...args], {
    cwd, stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'production', NEXT_PUBLIC_API_URL: url(PORTS.api), NEXT_DIST_DIR: '.next-e2e' },
  });
  children.push(child);
  return child;
}
const finished = (child: ChildProcess) => new Promise<void>((resolve, reject) => child.once('exit', (code) => (code ? reject(new Error(`build falhou: ${code}`)) : resolve())));

const db = await startLocalDatabase({ dir: path.join(run, 'pg'), port: PORTS.db, persistent: false });
const env = {
  APP_ENV: 'test', LOG_LEVEL: 'error', DATABASE_URL: db.appUrl, API_URL: url(PORTS.api), ADMIN_URL: url(PORTS.admin), CARD_URL: url(PORTS.card),
  SESSION_SECRET: randomUUID() + randomUUID(), OTP_PROVIDER: 'dev', EMAIL_PROVIDER: 'dev', WHATSAPP_PROVIDER: 'dev', APPLE_WALLET_PROVIDER: 'dev', GOOGLE_WALLET_PROVIDER: 'dev', BILLING_PROVIDER: 'sandbox', BILLING_WEBHOOK_SECRET: 'test-billing-secret-'.repeat(2), WHATSAPP_APP_SECRET: 'test-app-secret-123', WHATSAPP_VERIFY_TOKEN: 'test-verify-token-123', STORAGE_DIR: path.join(run, 'files'),
};
const { app } = await createApp(loadEnv(env));
await app.listen(PORTS.api);
// Processo separado, como em produção. Sem REDIS_URL ele usa temporizadores.
children.push(spawn(process.execPath, ['--import', 'tsx', 'apps/worker/src/main.ts'], { cwd: root, stdio: 'inherit', env: { ...process.env, REDIS_URL: '', ...env } }));

const stop = async () => {
  for (const child of children) child.kill();
  await app.get(Db).close();
  await app.close();
  await db.stop();
  process.exit(0);
};
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => void stop());

await Promise.all([finished(next('card', 'build')), finished(next('admin', 'build'))]);
next('card', 'start', '-H', 'localhost', '-p', String(PORTS.card));
next('admin', 'start', '-H', 'localhost', '-p', String(PORTS.admin));
