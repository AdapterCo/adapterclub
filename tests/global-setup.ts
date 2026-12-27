import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { startLocalDatabase } from '@club/db/local';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    ownerUrl: string;
    appUrl: string;
  }
}

const freePort = () => new Promise<number>((resolve) => {
  const server = createServer().listen(0, () => {
    const { port } = server.address() as { port: number };
    server.close(() => resolve(port));
  });
});

/** Um servidor PostgreSQL real por execução. Cada arquivo de teste clona o banco migrado. */
export default async function setup(project: TestProject) {
  const base = await mkdtemp(path.join(os.tmpdir(), 'adapter-club-test-'));
  const db = await startLocalDatabase({ dir: path.join(base, 'pg'), port: await freePort(), persistent: false });
  project.provide('ownerUrl', db.ownerUrl);
  project.provide('appUrl', db.appUrl);
  return async () => {
    await db.stop();
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
}
