/** PostgreSQL real para desenvolvimento e testes, sem Docker. Nunca usado em produção. */
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const run = promisify(execFile);

export type LocalDatabase = { ownerUrl: string; appUrl: string; stop: () => Promise<void> };

export async function applyMigrations(ownerUrl: string) {
  const cli = path.join(path.dirname(createRequire(import.meta.url).resolve('prisma/package.json')), 'build/index.js');
  await run(process.execPath, [cli, 'migrate', 'deploy'], {
    cwd: root,
    env: { ...process.env, MIGRATION_DATABASE_URL: ownerUrl },
  });
}

/** Cria o login de runtime, membro de club_app (sem BYPASSRLS). */
export async function ensureAppLogin(ownerUrl: string, user: string, password: string) {
  const client = new pg.Client({ connectionString: ownerUrl });
  await client.connect();
  try {
    const exists = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [user]);
    const id = client.escapeIdentifier(user);
    const verb = exists.rowCount ? 'ALTER' : 'CREATE';
    await client.query(`${verb} ROLE ${id} LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD ${client.escapeLiteral(password)}`);
    await client.query(`GRANT club_app TO ${id}`);
  } finally {
    await client.end();
  }
}

export async function startLocalDatabase(opts: { dir: string; port: number; persistent: boolean }): Promise<LocalDatabase> {
  const server = new EmbeddedPostgres({
    databaseDir: opts.dir,
    port: opts.port,
    user: 'club_owner',
    password: 'club_owner',
    persistent: opts.persistent,
    initdbFlags: ['--encoding=UTF8', '--locale=C', ...(opts.persistent ? [] : ['--no-sync'])],
    // Fuso diferente de UTC de propósito: revela datas gravadas sem fuso.
    postgresFlags: ['-c', 'timezone=America/Sao_Paulo'],
    onLog: () => {},
    onError: (e) => {
      if (e) console.error(e);
    },
  });
  const fresh = !existsSync(path.join(opts.dir, 'PG_VERSION'));
  if (fresh) await server.initialise();
  await server.start();
  if (fresh) await server.createDatabase('adapter_club');
  const ownerUrl = `postgresql://club_owner:club_owner@localhost:${opts.port}/adapter_club`;
  await applyMigrations(ownerUrl);
  await ensureAppLogin(ownerUrl, 'club_runtime', 'club_runtime');
  return {
    ownerUrl,
    appUrl: `postgresql://club_runtime:club_runtime@localhost:${opts.port}/adapter_club`,
    stop: () => server.stop(),
  };
}
