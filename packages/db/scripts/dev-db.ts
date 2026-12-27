import path from 'node:path';
import { startLocalDatabase } from '../src/local.ts';

const port = Number(process.env.DEV_DB_PORT ?? 54329);
const db = await startLocalDatabase({ dir: path.resolve('.dev/postgres'), port, persistent: true });
console.log(`PostgreSQL local pronto na porta ${port} (dados em .dev/postgres). Ctrl+C encerra.`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => void db.stop().then(() => process.exit(0)));
}
setInterval(() => {}, 1 << 30);
