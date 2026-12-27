import { randomUUID } from 'node:crypto';
import { loadEnv } from '@club/config';
import { stepAt, totp, withHeartbeat } from '@club/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../apps/api/src/app.ts';
import { Db } from '@club/db';
import { ADMIN, type Api, Http, ok, type Owner, PASSWORD, startApi } from '../support.ts';

let api: Api;
beforeAll(async () => { api = await startApi(); });
afterAll(() => api.stop());

/** Código do intervalo atual, liberando o uso repetido dentro do teste. */
async function fresh(secret: string) {
  await api.sql('UPDATE staff_mfa SET last_step = 0');
  return totp(secret, stepAt(Date.now()));
}
async function protect(owner: Owner) {
  const { secret } = ok(await owner.http.post('/auth/staff/mfa/setup', { password: PASSWORD }));
  const { recoveryCodes } = ok(await owner.http.post('/auth/staff/mfa/enable', { code: await fresh(secret) }));
  return { secret: secret as string, recoveryCodes: recoveryCodes as string[] };
}
const login = (email: string, code?: string) => new Http(api.base, ADMIN).post('/auth/staff/login', { email, password: PASSWORD, ...(code && { code }) });

describe('verificação em duas etapas', () => {
  it('segue o vetor oficial da RFC 6238', () => {
    expect(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', stepAt(59_000))).toBe('287082');
    expect(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', stepAt(1_111_111_109_000))).toBe('081804');
  });

  it('exige senha para começar, encerra as outras sessões e guarda só dados cifrados', async () => {
    const owner = await api.owner('MFA');
    const other = new Http(api.base, ADMIN);
    ok(await other.post('/auth/staff/login', { email: owner.email, password: PASSWORD }));
    expect((await owner.http.post('/auth/staff/mfa/setup', { password: 'errada-errada' })).status).toBe(422);
    const { secret, recoveryCodes } = await protect(owner);
    expect(recoveryCodes).toHaveLength(8);
    expect((await other.get('/auth/staff/me')).status).toBe(401);
    expect((await owner.http.get('/auth/staff/me')).status).toBe(200);
    const [row] = await api.sql('SELECT secret, recovery FROM staff_mfa m JOIN staff_users s ON s.id = m.staff_id WHERE s.login = $1', [owner.email]);
    expect(JSON.stringify(row)).not.toContain(secret);
    expect(JSON.stringify(row)).not.toContain(recoveryCodes[0]!.replace('-', ''));
    const logs = JSON.stringify(await api.sql("SELECT * FROM audit_logs WHERE action LIKE 'staff.mfa%'"));
    expect(logs).toContain('staff.mfa_enabled');
    expect(logs).not.toContain(secret);
  });

  it('só senha não entra; o mesmo código não vale duas vezes, nem em paralelo', async () => {
    const owner = await api.owner('MFA login');
    const { secret, recoveryCodes } = await protect(owner);
    const refused = await login(owner.email);
    expect(refused).toMatchObject({ status: 401, body: { code: 'MFA_REQUIRED' } });
    expect(refused.headers.getSetCookie()).toEqual([]);
    const code = await fresh(secret);
    const tries = await Promise.all([1, 2, 3].map(() => login(owner.email, code)));
    expect(tries.filter((r) => r.status === 200)).toHaveLength(1);
    const used = await Promise.all([1, 2].map(() => login(owner.email, recoveryCodes[0])));
    expect(used.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(ok(await owner.http.get('/auth/staff/mfa'))).toEqual({ enabled: true, recoveryLeft: 7 });
  });

  it('limita tentativas de código', async () => {
    const owner = await api.owner('MFA limite');
    await protect(owner);
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) statuses.push((await owner.http.post('/auth/staff/mfa/recovery-codes', { code: 'zzzzzzzzzz' })).status);
    expect(statuses.at(-1)).toBe(429);
  });

  it('convite aceito por conta protegida também pede o código', async () => {
    const [guest, host] = [await api.owner('Convidado'), await api.owner('Anfitrião')];
    const { secret } = await protect(guest);
    ok(await host.http.post('/tenant/members', { email: guest.email, role: 'attendant', allUnits: true, unitIds: [] }));
    const token = (api.messages.last(guest.email) as { link: string }).link.split('#')[1];
    const http = new Http(api.base, ADMIN);
    expect(await http.post('/auth/staff/invite/accept', { token, password: PASSWORD })).toMatchObject({ status: 401, body: { code: 'MFA_REQUIRED' } });
    ok(await http.post('/auth/staff/invite/accept', { token, password: PASSWORD, code: await fresh(secret) }));
  });

  it('desliga só com senha e código', async () => {
    const owner = await api.owner('MFA desligar');
    const { recoveryCodes } = await protect(owner);
    expect((await owner.http.post('/auth/staff/mfa/disable', { password: PASSWORD, code: '000000' })).status).toBe(401);
    expect((await login(owner.email)).body.code).toBe('MFA_REQUIRED');
    ok(await owner.http.post('/auth/staff/mfa/disable', { password: PASSWORD, code: recoveryCodes[1] }));
    ok(await login(owner.email));
  });
});

describe('staging', () => {
  const METRICS_TOKEN = 'token-de-metricas-ficticio-0123456789';
  let staging: Awaited<ReturnType<typeof createApp>>['app'];
  let base: string;
  let owner: Owner;
  beforeAll(async () => {
    owner = await api.owner('Plataforma');
    await api.sql('UPDATE staff_users SET is_platform_admin = true WHERE login = $1', [owner.email]);
    // Só o que muda em staging para estas regras; os demais testes já cobrem o resto.
    ({ app: staging } = await createApp({ ...api.env, APP_ENV: 'staging', METRICS_TOKEN }));
    await staging.listen(0);
    base = `http://127.0.0.1:${(staging.getHttpServer().address() as { port: number }).port}/v1`;
  });
  afterAll(async () => {
    await staging.get(Db).close();
    await staging.close();
  });

  it('a administração exige segundo fator e só ela lê o simulador', async () => {
    const http = new Http(base, ADMIN);
    ok(await http.post('/auth/staff/login', { email: owner.email, password: PASSWORD }));
    expect(ok(await http.get('/auth/staff/me')).platformNeedsMfa).toBe(true);
    expect(await http.get('/platform/summary')).toMatchObject({ status: 403, body: { code: 'PLATFORM_MFA' } });
    const { secret } = await (async () => {
      const setup = ok(await http.post('/auth/staff/mfa/setup', { password: PASSWORD }));
      ok(await http.post('/auth/staff/mfa/enable', { code: totp(setup.secret, stepAt(Date.now())) }));
      return setup as { secret: string };
    })();
    expect(secret).toHaveLength(32);
    ok(await http.get('/platform/summary'));

    const phone = api.newPhone();
    const customer = new Http(base, api.env.CARD_URL);
    ok(await customer.post('/auth/customer/otp/request', { phone }));
    expect((await customer.get(`/dev/messages?to=${encodeURIComponent(phone)}`)).status).toBe(404);
    expect((await customer.get(`/platform/simulated-messages?to=${encodeURIComponent(phone)}`)).status).toBe(401);
    const { message } = ok(await http.get(`/platform/simulated-messages?to=${encodeURIComponent(phone)}`));
    ok(await customer.post('/auth/customer/otp/verify', { phone, code: message.code }));
    const logs = JSON.stringify(await api.sql("SELECT * FROM audit_logs WHERE action = 'platform.simulator_read'"));
    expect(logs).toContain('found');
    expect(logs).not.toContain(message.code);
    expect(logs).not.toContain(phone);
  });

  it('métricas exigem a chave e não levam dados pessoais nem ids', async () => {
    const get = (token?: string) => fetch(`${base}/health/metrics`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    expect((await get()).status).toBe(401);
    expect((await get('errada')).status).toBe(401);
    expect((await fetch(`${api.base}/health/metrics`)).status).toBe(404);
    await expect(withHeartbeat(api.db, 'teste', () => Promise.reject(new Error('+5511999990000')))).rejects.toThrow();
    await withHeartbeat(api.db, 'teste-ok', () => Promise.resolve());
    await fetch(`${base}/public/establishments/CODIGO123456`);
    const text = await (await get(METRICS_TOKEN)).text();
    expect(text).toContain('route="/v1/public/establishments/:code');
    expect(text).toContain('club_queue_pending{queue="outbox"}');
    expect(text).toContain('club_worker_failing{job="teste"} 1');
    expect(text).toContain('club_worker_last_success_age_seconds{job="teste-ok"}');
    for (const secret of ['CODIGO123456', '+5511', owner.email, owner.tenantId]) expect(text).not.toContain(secret);
  });

  it('staging e produção recusam configuração fraca', () => {
    const env = { APP_ENV: 'staging', DATABASE_URL: 'postgres://x', REDIS_URL: 'redis://x', API_URL: 'https://a.test', ADMIN_URL: 'https://b.test', CARD_URL: 'https://c.test', SESSION_SECRET: randomUUID() + randomUUID(), CREDENTIALS_KEY: randomUUID() + randomUUID(), OTP_PROVIDER: 'dev', EMAIL_PROVIDER: 'dev' };
    expect(loadEnv(env).APP_ENV).toBe('staging');
    expect(() => loadEnv({ ...env, METRICS_TOKEN: 'curto' })).toThrow(/METRICS_TOKEN/);
    expect(() => loadEnv({ ...env, APP_ENV: 'production' })).toThrow(/OTP_PROVIDER[\s\S]*EMAIL_PROVIDER/);
  });
});

it('auditoria da empresa mostra o nome de quem agiu', async () => {
  const owner = await api.owner('Auditoria');
  const { items } = ok(await owner.http.get('/tenant/audit'));
  expect(items[0]).toMatchObject({ actorType: 'staff', actorName: 'Dono Auditoria' });
});
