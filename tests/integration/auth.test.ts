import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Api, ADMIN, CARD, ok, PASSWORD, type Shop, startApi } from '../support.ts';

let api: Api;
let shop: Shop;
beforeAll(async () => {
  api = await startApi();
  shop = await api.shop('Auth');
});
afterAll(() => api.stop());

const otpFor = (phone: string) => {
  const m = api.messages.last(phone);
  return m?.purpose === 'otp' ? m.code : '';
};
const wrongCode = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

describe('CSRF e CORS', () => {
  it('recusa mutação sem Origin, de origem estranha ou do frontend errado', async () => {
    const cookie = shop.http.cookie('club_staff')!;
    for (const origin of [null, 'https://malicioso.test', CARD]) {
      const http = api.http(origin);
      http.cookie('club_staff', cookie);
      expect((await http.patch('/tenant', { name: 'Trocada' })).body.code).toBe('INVALID_ORIGIN');
    }
  });
  it('CORS só libera as origens configuradas', async () => {
    const preflight = (origin: string) => fetch(`${api.base}/tenant`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'PATCH' } });
    expect((await preflight(ADMIN)).headers.get('access-control-allow-origin')).toBe(ADMIN);
    expect((await preflight('https://malicioso.test')).headers.get('access-control-allow-origin')).toBeNull();
  });
  it('cookie de sessão é HttpOnly, SameSite e sem Domain', async () => {
    const res = await fetch(`${api.base}/auth/staff/login`, {
      method: 'POST', headers: { Origin: ADMIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: shop.email, password: PASSWORD }),
    });
    const [cookie] = res.headers.getSetCookie();
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).not.toMatch(/Domain/);
  });
});

describe('operador', () => {
  it('responde igual para senha errada e conta inexistente', async () => {
    const http = api.http(ADMIN);
    const wrong = await http.post('/auth/staff/login', { email: shop.email, password: 'errada' });
    const missing = await http.post('/auth/staff/login', { email: 'ninguem@exemplo.test', password: 'errada' });
    expect(wrong.status).toBe(401);
    expect({ ...wrong.body, requestId: '' }).toEqual({ ...missing.body, requestId: '' });
  });
  it('bloqueia força bruta por conta', async () => {
    const http = api.http(ADMIN);
    const statuses = [];
    for (let i = 0; i < 11; i++) statuses.push((await http.post('/auth/staff/login', { email: 'alvo@exemplo.test', password: 'errada' })).status);
    expect(statuses.at(-1)).toBe(429);
  });
  it('logout revoga a sessão no servidor', async () => {
    const { http } = await api.owner('Logout');
    const token = http.cookie('club_staff')!;
    ok(await http.post('/auth/staff/logout'));
    http.cookie('club_staff', token);
    expect((await http.get('/auth/staff/me')).status).toBe(401);
  });
  it('refresh rotaciona; reuso tardio do token antigo revoga tudo', async () => {
    const { http } = await api.owner('Refresh');
    const old = http.cookie('club_staff')!;
    ok(await http.post('/auth/staff/refresh'));
    const current = http.cookie('club_staff')!;
    expect(current).not.toBe(old);
    ok(await http.get('/auth/staff/me'));
    const thief = api.http(ADMIN);
    thief.cookie('club_staff', old);
    expect((await thief.get('/auth/staff/me')).status).toBe(401);
    await api.sql(`UPDATE auth_sessions SET rotated_at = now() - interval '1 minute'`);
    expect((await thief.post('/auth/staff/refresh')).status).toBe(401);
    expect((await http.get('/auth/staff/me')).status).toBe(401);
  });
  it('recuperação de senha: resposta uniforme, uso único e encerra sessões', async () => {
    const owner = await api.owner('Senha');
    const anon = api.http(ADMIN);
    expect((await anon.post('/auth/staff/password/forgot', { email: 'ninguem@exemplo.test' })).status).toBe(202);
    expect(api.messages.last('ninguem@exemplo.test')).toBeUndefined();
    expect((await anon.post('/auth/staff/password/forgot', { email: owner.email })).status).toBe(202);
    const message = api.messages.last(owner.email)!;
    const token = message.channel === 'email' ? message.link.split('#')[1] : '';
    ok(await anon.post('/auth/staff/password/reset', { token, password: 'nova-senha-ficticia' }));
    expect((await anon.post('/auth/staff/password/reset', { token, password: 'outra-senha-ficticia' })).body.code).toBe('INVALID_LINK');
    expect((await owner.http.get('/auth/staff/me')).status).toBe(401);
    ok(await anon.post('/auth/staff/login', { email: owner.email, password: 'nova-senha-ficticia' }));
  });
  it('convite de quem já tem conta exige a senha atual e não a substitui', async () => {
    const other = await api.owner('Convidada');
    ok(await shop.http.post('/tenant/members', { email: other.email, role: 'attendant', allUnits: true }));
    const message = api.messages.last(other.email)!;
    const token = message.channel === 'email' ? message.link.split('#')[1] : '';
    const http = api.http(ADMIN);
    expect((await http.post('/auth/staff/invite/accept', { token, name: 'Golpe', password: 'senha-do-atacante' })).status).toBe(401);
    ok(await http.post('/auth/staff/invite/accept', { token, password: PASSWORD }));
    expect((await http.post('/auth/staff/invite/accept', { token, password: PASSWORD })).body.code).toBe('INVALID_LINK');
    const me = ok(await http.get('/auth/staff/me'));
    expect(me.tenants).toHaveLength(2);
    expect(me.active).toMatchObject({ tenantId: shop.tenantId, role: 'attendant' });
  });
});

describe('cliente (OTP)', () => {
  it('código só em hash, uso único e com limite de tentativas', async () => {
    const phone = api.newPhone();
    const http = api.http(CARD);
    ok(await http.post('/auth/customer/otp/request', { phone }));
    const code = otpFor(phone);
    const [row] = await api.sql('SELECT * FROM otp_challenges WHERE contact = $1', [phone]);
    expect(JSON.stringify(row)).not.toContain(code);
    for (let i = 0; i < 5; i++) expect((await http.post('/auth/customer/otp/verify', { phone, code: wrongCode(code) })).status).toBe(401);
    expect((await http.post('/auth/customer/otp/verify', { phone, code })).status).toBe(401);

    ok(await http.post('/auth/customer/otp/request', { phone }));
    ok(await http.post('/auth/customer/otp/verify', { phone, code: otpFor(phone) }));
    expect((await api.http(CARD).post('/auth/customer/otp/verify', { phone, code: otpFor(phone) })).status).toBe(401);
  });
  it('tentativas paralelas não passam do limite', async () => {
    const phone = api.newPhone();
    ok(await api.http(CARD).post('/auth/customer/otp/request', { phone }));
    const bad = wrongCode(otpFor(phone));
    await Promise.all(Array.from({ length: 12 }, () => api.http(CARD).post('/auth/customer/otp/verify', { phone, code: bad })));
    const [row] = await api.sql('SELECT attempts FROM otp_challenges WHERE contact = $1', [phone]);
    expect(row.attempts).toBe(5);
  });
  it('código vencido é recusado e pedidos em excesso são limitados', async () => {
    const phone = api.newPhone();
    const http = api.http(CARD);
    ok(await http.post('/auth/customer/otp/request', { phone }));
    await api.sql(`UPDATE otp_challenges SET expires_at = now() - interval '1 second' WHERE contact = $1`, [phone]);
    expect((await http.post('/auth/customer/otp/verify', { phone, code: otpFor(phone) })).status).toBe(401);
    let last = 0;
    for (let i = 0; i < 5; i++) last = (await http.post('/auth/customer/otp/request', { phone })).status;
    expect(last).toBe(429);
  });
  it('resposta não revela se o telefone tem cadastro', async () => {
    const member = await api.member(shop.code);
    const known = await api.http(CARD).post('/auth/customer/otp/request', { phone: member.phone });
    const unknown = await api.http(CARD).post('/auth/customer/otp/request', { phone: api.newPhone() });
    expect(known).toMatchObject({ status: unknown.status, body: unknown.body });
  });
});

describe('superfície da API', () => {
  it('toda rota declara acesso e aparece no OpenAPI', async () => {
    const paths = Object.keys(api.document.paths);
    for (const p of ['/v1/auth/staff/login', '/v1/public/establishments/{code}/join', '/v1/tenant/visits', '/v1/tenant/redemptions/{id}/confirm', '/v1/me/cards/{id}/identification']) {
      expect(paths).toContain(p);
    }
    const visit = api.document.paths['/v1/tenant/visits']!.post!;
    expect(JSON.stringify(visit.requestBody)).toContain('customerId');
    // Sem sessão, tudo que não é público responde 401.
    const open = ['/v1/wallet/logos/', '/v1/wallet/apple/v1/', '/v1/auth/', '/v1/public/', '/v1/health/', '/v1/files/', '/v1/dev/'];
    const anon = api.http(null);
    for (const [path, methods] of Object.entries(api.document.paths)) {
      if (!methods.get || open.some((p) => path.startsWith(p))) continue;
      const url = path.replace('/v1', '').replaceAll(/\{\w+\}/g, '00000000-0000-4000-8000-000000000000');
      expect((await anon.get(url)).status, path).toBe(401);
    }
  });
  it('erros seguem o formato padrão com requestId', async () => {
    const r = await shop.http.post('/tenant/units', { name: '' });
    expect(r.status).toBe(422);
    expect(r.body).toMatchObject({ code: 'VALIDATION', fieldErrors: { name: expect.any(String) } });
    expect(r.body.requestId).toBe(r.headers.get('x-request-id'));
    expect((await api.http(null).get('/nao-existe')).body.code).toBe('HTTP_404');
  });
  it('saúde responde sem segredos', async () => {
    expect(ok(await api.http(null).get('/health/ready'))).toEqual({ status: 'ok', checks: { database: 'ok' } });
  });
});
