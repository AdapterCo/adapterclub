/** Cópia do banco em uso, restauração em outro servidor e conferência. O pg_dump do VPS é ensaiado no CI. */
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { startLocalDatabase, type LocalDatabase } from '@club/db/local';
import { Db } from '@club/db';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { expireDue } from '../../apps/worker/src/jobs.ts';
import { type Api, ok, type Shop, startApi } from '../support.ts';

const verify = await readFile(path.resolve('infra/backup/verify.sql'), 'utf8');
const freePort = () => new Promise<number>((resolve) => {
  const server = createServer().listen(0, () => {
    const { port } = server.address() as { port: number };
    server.close(() => resolve(port));
  });
});
let api: Api;
let shop: Shop;
let base: string;
let restored: LocalDatabase | undefined;
let copy: pg.Client | undefined;

beforeAll(async () => {
  api = await startApi();
  shop = await api.shop('Recuperação');
  base = await mkdtemp(path.join(os.tmpdir(), 'adapter-club-restore-'));
});
afterAll(async () => {
  await copy?.end();
  await restored?.stop();
  await api.stop();
  await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

it('restaura uma cópia feita com o sistema em uso e retoma o que estava pendente', async () => {
  const member = await api.member(shop.code);
  const visit = (id: string) => shop.http.post('/tenant/visits', { customerId: id, unitId: shop.unitId });
  for (let i = 0; i < 5; i++) ok(await visit(member.cardId));
  const [grant] = await api.sql("SELECT id FROM reward_grants WHERE status = 'available'");
  ok(await shop.http.post('/tenant/redemptions/reserve', { grantId: grant.id, unitId: shop.unitId }));
  await api.sql("UPDATE redemptions SET expires_at = now() - interval '1 minute' WHERE status = 'reserved'");

  const [{ dir, name }] = await api.sql("SELECT current_setting('data_directory') AS dir, current_database() AS name");
  await api.sql("SELECT pg_backup_start('ensaio', true)");
  const during = Promise.all(Array.from({ length: 5 }, () => visit(member.cardId)));
  const target = path.join(base, 'pg');
  await cp(dir as string, target, { recursive: true, filter: (f) => !/postmaster\.(pid|opts)$/.test(f) });
  (await during).forEach(ok);
  const [{ label }] = await api.sql('SELECT labelfile AS label FROM pg_backup_stop(false)');
  // O registro de transações do período da cópia completa os arquivos lidos em momentos diferentes.
  await cp(path.join(dir as string, 'pg_wal'), path.join(target, 'pg_wal'), { recursive: true });
  await writeFile(path.join(target, 'backup_label'), label as string);

  restored = await startLocalDatabase({ dir: target, port: await freePort(), persistent: true });
  const at = (url: string) => url.replace(/\/[^/]*$/, `/${name}`);
  copy = new pg.Client({ connectionString: at(restored.ownerUrl) });
  await copy.connect();
  await copy.query(verify);
  const count = async (table: string) => [(await api.sql(`SELECT count(*)::int AS n FROM ${table}`))[0].n, (await copy!.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n] as const;
  for (const table of ['benefit_ledger', 'visits', 'audit_logs', 'outbox_events']) {
    const [original, recovered] = await count(table);
    expect(recovered, table).toBe(original);
  }

  // Depois de restaurar, o worker conclui o que ficou para trás, uma vez só.
  const db = new Db(at(restored.appUrl));
  expect((await expireDue(db)).reservations).toBe(1);
  expect((await expireDue(db)).reservations).toBe(0);
  await db.close();
  await copy.query(verify);
// Copia o servidor inteiro, com os bancos dos outros testes: 12 s sozinho, bem mais com a suíte em paralelo.
}, 120_000);

it('a conferência acusa saldo divergente, isolamento desligado e proteção removida', async () => {
  for (const [sql, message] of [
    ['UPDATE loyalty_accounts SET balance = balance + 1', /saldo diferente do extrato/],
    ['ALTER TABLE visits NO FORCE ROW LEVEL SECURITY', /sem isolamento.*visits/],
    ['ALTER TABLE benefit_ledger DISABLE TRIGGER ALL', /sem proteção.*benefit_ledger/],
    ['ALTER ROLE club_runtime BYPASSRLS', /ignora o isolamento.*club_runtime/],
  ] as const) {
    await copy!.query('BEGIN');
    await copy!.query(sql);
    await expect(copy!.query(verify), sql).rejects.toThrow(message);
    await copy!.query('ROLLBACK');
  }
  await copy!.query(verify);
});
