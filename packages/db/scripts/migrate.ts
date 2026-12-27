import { applyMigrations, ensureAppLogin } from '../src/local.ts';

const ownerUrl = process.env.MIGRATION_DATABASE_URL;
const appUrl = process.env.DATABASE_URL;
if (!ownerUrl || !appUrl) throw new Error('Defina MIGRATION_DATABASE_URL e DATABASE_URL (veja .env.example).');

await applyMigrations(ownerUrl);
// Garante que o login de runtime exista e continue sem privilégio de ignorar o RLS.
const app = new URL(appUrl);
await ensureAppLogin(ownerUrl, decodeURIComponent(app.username), decodeURIComponent(app.password));
console.log('Migrations aplicadas.');
