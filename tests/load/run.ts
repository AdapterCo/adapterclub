/**
 * Carga sobre a API real, em processo separado, com PostgreSQL real e uma empresa grande.
 * Uso: pnpm test:load [clientes=20000] [segundos=12]
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_POINTS_RULES, DEFAULT_STAMP_RULES, SEGMENT_TEMPLATES } from '@club/contracts';
import { startLocalDatabase } from '@club/db/local';
import pg from 'pg';

const CUSTOMERS = Number(process.argv[2] ?? 20_000);
const SECONDS = Number(process.argv[3] ?? 12);
const PORTS = { db: 55732, api: 4300 };
const ADMIN = 'http://admin.test';
const CARD = 'http://card.test';
const BASE = `http://127.0.0.1:${PORTS.api}/v1`;
const dir = await mkdtemp(path.join(os.tmpdir(), 'adapter-club-load-'));
const db = await startLocalDatabase({ dir: path.join(dir, 'pg'), port: PORTS.db, persistent: false });
const sql = new pg.Client({ connectionString: db.ownerUrl });
await sql.connect();
let server: ChildProcess | undefined;

type Call = { cookie: string; origin: string; method: string; url: string; body?: unknown };
async function call({ cookie, origin, method, url, body }: Call): Promise<{ status: number; body: any; cookie: string | undefined }> {
  const res = await fetch(BASE + url, { method, headers: { Origin: origin, Cookie: cookie, 'Idempotency-Key': randomUUID(), ...(body !== undefined && { 'Content-Type': 'application/json' }) }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  const text = await res.text();
  return { status: res.status, body: text && JSON.parse(text), cookie: res.headers.getSetCookie()[0]?.split(';')[0] };
}
const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0;
const pick = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)]!;

try {
  server = spawn(process.execPath, ['--import', 'tsx', 'apps/api/src/main.ts'], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, APP_ENV: 'test', LOG_LEVEL: 'error', DATABASE_URL: db.appUrl, REDIS_URL: '', API_PORT: String(PORTS.api), API_URL: 'http://api.test', ADMIN_URL: ADMIN, CARD_URL: CARD, SESSION_SECRET: randomUUID() + randomUUID(), OTP_PROVIDER: 'dev', EMAIL_PROVIDER: 'dev', WHATSAPP_PROVIDER: 'off', STORAGE_DIR: path.join(dir, 'files') },
  });
  for (let i = 0; ; i++) {
    if (await fetch(`${BASE}/health/ready`).then((r) => r.ok, () => false)) break;
    if (i > 100) throw new Error('A API não respondeu.');
    await new Promise((r) => setTimeout(r, 200));
  }

  // ---------- Empresa criada pela própria API ----------
  const registered = await call({ cookie: '', origin: ADMIN, method: 'POST', url: '/auth/staff/register', body: { name: 'Carga', email: 'carga@exemplo.test', password: 'senha-ficticia-123' } });
  const owner = registered.cookie!;
  await sql.query('UPDATE staff_users SET email_verified_at = now()');
  const as = async (method: string, url: string, body?: unknown) => {
    const r = await call({ cookie: owner, origin: ADMIN, method, url, ...(body !== undefined && { body }) });
    if (r.status >= 300) throw new Error(`${method} ${url}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const { id: tenant } = await as('POST', '/tenants', { name: 'Loja Carga', segment: 'Barbearia', unitName: 'Centro' });
  const unit = (await as('GET', '/tenant/units'))[0].id as string;
  const reward = await as('POST', '/tenant/rewards', { kind: 'service', name: 'Corte' });
  const stamp = await as('POST', '/tenant/programs', { type: 'stamp', name: 'Carimbos', rewardId: reward.id, rules: { ...DEFAULT_STAMP_RULES, target: 10, minIntervalMinutes: 0 } });
  const points = await as('POST', '/tenant/programs', { type: 'points', name: 'Pontos', rules: DEFAULT_POINTS_RULES });
  for (const p of [stamp, points]) await as('POST', `/tenant/programs/${p.id}/publish`, {});
  await as('POST', '/tenant/branding/publish', {});
  await as('POST', '/tenant/publication', { status: 'published' });
  const code = ((await as('GET', '/tenant/capture-link')).url as string).split('/c/')[1]!;

  // ---------- Volume: histórico de 18 meses, coerente com os saldos ----------
  const began = Date.now();
  const at = (seed: string) => `now() - make_interval(mins => (abs(hashtext(${seed})::bigint) % 777600)::int)`;
  await sql.query("SET session_replication_role = 'replica'");
  await sql.query(`
    CREATE TEMP TABLE g AS SELECT i, gen_random_uuid() AS person, gen_random_uuid() AS customer, gen_random_uuid() AS stamp, gen_random_uuid() AS cycle, gen_random_uuid() AS points, 1 + i % 9 AS progress FROM generate_series(1, ${CUSTOMERS}) i;
    INSERT INTO customers (id) SELECT person FROM g;
    INSERT INTO customer_contacts (id, customer_id, channel, value, verified_at) SELECT gen_random_uuid(), person, 'phone', '+55119' || (20000000 + i), now() FROM g;
    INSERT INTO tenant_customers (id, tenant_id, customer_id, name, phone, joined_at, last_activity_at) SELECT customer, '${tenant}', person, 'Cliente ' || i, '+55119' || (20000000 + i), now() - interval '18 months', ${at("'a' || i")} FROM g;
    INSERT INTO consents (id, tenant_id, tenant_customer_id, purpose, channel, notice_version, source) SELECT gen_random_uuid(), '${tenant}', customer, 'marketing', 'whatsapp', 1, 'signup' FROM g WHERE i % 2 = 0;
    INSERT INTO visits (id, tenant_id, unit_id, tenant_customer_id, occurred_at) SELECT gen_random_uuid(), '${tenant}', '${unit}', customer, ${at("'v' || i || ':' || n")} FROM g CROSS JOIN generate_series(1, 10) n;
    INSERT INTO purchases (id, tenant_id, unit_id, tenant_customer_id, gross_cents, eligible_cents, net_cents, status, created_at, expires_at, confirmed_at) SELECT gen_random_uuid(), '${tenant}', '${unit}', customer, 5000 + i % 9000, 5000, 5000 + i % 9000, 'confirmed', t, t, t FROM (SELECT i, customer, ${at("'p' || i || ':' || n")} AS t FROM g CROSS JOIN generate_series(1, 5) n) x;
    INSERT INTO loyalty_accounts (id, tenant_id, program_id, tenant_customer_id, balance) SELECT stamp, '${tenant}', '${stamp.id}', customer, progress FROM g;
    INSERT INTO stamp_cycles (id, tenant_id, account_id, program_version_id, number, progress, target) SELECT cycle, '${tenant}', stamp, (SELECT id FROM program_versions WHERE program_id = '${stamp.id}'), 1, progress, 10 FROM g;
    INSERT INTO benefit_ledger (id, tenant_id, account_id, unit_id, type, quantity, cycle_id, rule_version, idempotency_key, actor_type, created_at) SELECT gen_random_uuid(), '${tenant}', stamp, '${unit}', 'issue', 1, cycle, 1, 'carga:s:' || i || ':' || n, 'staff', ${at("'l' || i || ':' || n")} FROM g CROSS JOIN LATERAL generate_series(1, progress) n;
    INSERT INTO loyalty_accounts (id, tenant_id, program_id, tenant_customer_id, balance) SELECT points, '${tenant}', '${points.id}', customer, 300 FROM g;
    CREATE TEMP TABLE e AS SELECT gen_random_uuid() AS id, points, i, n FROM g CROSS JOIN generate_series(1, 3) n;
    INSERT INTO benefit_ledger (id, tenant_id, account_id, unit_id, type, quantity, rule_version, idempotency_key, actor_type, created_at) SELECT id, '${tenant}', points, '${unit}', 'issue', 100, 1, 'carga:p:' || i || ':' || n, 'staff', ${at("'q' || i || ':' || n")} FROM e;
    INSERT INTO benefit_lots (id, tenant_id, account_id, ledger_entry_id, granted, remaining) SELECT gen_random_uuid(), '${tenant}', points, id, 100, 100 FROM e;`);

  // Sessões prontas: a carga mede a operação, não o login.
  const session = () => { const token = randomBytes(32).toString('base64url'); return { token, hash: createHash('sha256').update(token).digest('hex') }; };
  const staff: string[] = [];
  for (let i = 0; i < 60; i++) {
    const [id, s] = [randomUUID(), session()];
    await sql.query("INSERT INTO staff_users (id, login, name, status) VALUES ($1, $2, 'Atendente', 'active')", [id, `at-${i}@exemplo.test`]);
    await sql.query("INSERT INTO memberships (id, tenant_id, staff_id, role, all_units, status) VALUES (gen_random_uuid(), $1, $2, 'manager', true, 'active')", [tenant, id]);
    await sql.query("INSERT INTO auth_sessions (id, staff_id, active_tenant_id, token_hash, expires_at, absolute_expires_at) VALUES (gen_random_uuid(), $1, $2, $3, now() + interval '1 day', now() + interval '1 day')", [id, tenant, s.hash]);
    staff.push(`club_staff=${s.token}`);
  }
  const people = (await sql.query<{ person: string; customer: string; phone: string }>("SELECT person, customer, '+55119' || (20000000 + i) AS phone FROM g ORDER BY random() LIMIT 2000")).rows;
  const holders: { cookie: string; card: string }[] = [];
  for (const p of people.slice(0, 200)) {
    const s = session();
    await sql.query("INSERT INTO auth_sessions (id, customer_id, token_hash, expires_at, absolute_expires_at) VALUES (gen_random_uuid(), $1, $2, now() + interval '1 day', now() + interval '1 day')", [p.person, s.hash]);
    holders.push({ cookie: `club_customer=${s.token}`, card: p.customer });
  }
  await sql.query("SET session_replication_role = 'origin'");
  await sql.query('ANALYZE');
  const size = (await sql.query('SELECT pg_size_pretty(pg_database_size(current_database())) AS s')).rows[0].s as string;
  console.log(`Base: ${CUSTOMERS} clientes, ${CUSTOMERS * 10} visitas, ${CUSTOMERS * 5} compras, ${size}. Criada em ${Math.round((Date.now() - began) / 1000)} s.`);

  // ---------- Mistura de uso ----------
  const kinds: [string, number, () => Call][] = [
    ['Página pública', 20, () => ({ cookie: '', origin: CARD, method: 'GET', url: `/public/establishments/${code}` })],
    ['Cartão do cliente', 30, () => { const h = pick(holders); return { cookie: h.cookie, origin: CARD, method: 'GET', url: `/me/cards/${h.card}` }; }],
    ['Identificar por telefone', 8, () => ({ cookie: pick(staff), origin: ADMIN, method: 'POST', url: '/tenant/customers/identify', body: { phone: pick(people).phone } })],
    ['Perfil no atendimento', 12, () => ({ cookie: pick(staff), origin: ADMIN, method: 'GET', url: `/tenant/customers/${pick(people).customer}` })],
    ['Registrar visita', 14, () => ({ cookie: pick(staff), origin: ADMIN, method: 'POST', url: '/tenant/visits', body: { customerId: pick(people).customer, unitId: unit } })],
    ['Abrir compra', 10, () => ({ cookie: pick(staff), origin: ADMIN, method: 'POST', url: '/tenant/purchases', body: { customerId: pick(people).customer, unitId: unit, grossCents: 5000 } })],
    ['Lista de clientes', 6, () => ({ cookie: pick(staff), origin: ADMIN, method: 'GET', url: '/tenant/customers' })],
  ];
  const wheel = kinds.flatMap(([name, weight, make]) => Array.from({ length: weight }, () => ({ name, make })));
  let failed = 0;
  for (const users of [10, 40]) {
    const times = new Map<string, number[]>();
    const errors = new Map<string, number>();
    const until = Date.now() + SECONDS * 1000;
    const note = (what: string) => errors.set(what, (errors.get(what) ?? 0) + 1);
    await Promise.all(Array.from({ length: users }, async () => {
      while (Date.now() < until) {
        const { name, make } = pick(wheel);
        const started = performance.now();
        const r = await call(make()).catch((e: Error) => ({ status: 0, body: { code: e.name } }));
        times.set(name, [...(times.get(name) ?? []), performance.now() - started]);
        if (r.status >= 300 || !r.status) note(`${name}: ${r.status} ${r.body?.code}`);
      }
    }));
    const all = [...times.values()].flat().sort((a, b) => a - b);
    console.log(`\n${users} pessoas ao mesmo tempo, sem pausa: ${Math.round(all.length / SECONDS)} requisições/s, p95 ${Math.round(percentile(all, 0.95))} ms`);
    console.table(Object.fromEntries([...times].map(([name, list]) => { const s = list.sort((a, b) => a - b); return [name, { total: s.length, p50: Math.round(percentile(s, 0.5)), p95: Math.round(percentile(s, 0.95)), p99: Math.round(percentile(s, 0.99)) }]; })));
    if (errors.size) console.table(Object.fromEntries(errors));
    // Conflito e limite são respostas corretas; falha é erro do servidor ou queda.
    for (const [what, n] of errors) if (/: (0|5\d\d) /.test(what)) failed += n;
  }

  // ---------- Consultas pesadas, uma por vez ----------
  const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
  const range = `from=${day(89)}&to=${day(0)}`;
  const heavy: [string, string, string, unknown?][] = [
    ['Visão geral, 90 dias', 'GET', `/tenant/reports/overview?${range}`], ['Desempenho, 90 dias', 'GET', `/tenant/reports/performance?${range}`], ['Benefícios, 90 dias', 'GET', `/tenant/reports/benefits?${range}`],
    ['Retenção', 'GET', '/tenant/reports/retention'], ['Busca por nome', 'GET', '/tenant/customers?q=cliente%201999'],
    ...SEGMENT_TEMPLATES.map((t): [string, string, string, unknown] => [`Segmento ${t.name}`, 'POST', '/tenant/segments/preview', { filter: t.filter }]),
  ];
  const table: Record<string, unknown> = {};
  for (const [name, method, url, body] of heavy) {
    const list: number[] = [];
    let status = 0;
    for (let i = 0; i < 3; i++) {
      const started = performance.now();
      status = (await call({ cookie: owner, origin: ADMIN, method, url, ...(body !== undefined && { body }) })).status;
      list.push(performance.now() - started);
    }
    if (status >= 300) failed++;
    table[name] = { status, mediana: Math.round(list.sort((a, b) => a - b)[1]!), pior: Math.round(list[2]!) };
  }
  console.log('\nConsultas pesadas (ms)');
  console.table(table);

  await sql.query(await readFile('infra/backup/verify.sql', 'utf8'));
  console.log('Saldos, extrato e isolamento conferidos depois da carga.');
  if (failed) throw new Error(`${failed} falhas do servidor durante a carga.`);
} finally {
  server?.kill();
  await sql.end();
  await db.stop();
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
