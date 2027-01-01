import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
  it('quem erra a senha em outra rede não tranca o dono', async () => {
    const { email } = await api.owner('Trancada');
    // Dez erros, como se viessem de outra rede; o dono está nesta.
    const { loginLimit } = await import('../../apps/api/src/core.ts');
    for (let i = 0; i < 10; i++) await loginLimit(api.db, email, '203.0.113.7');
    await expect(loginLimit(api.db, email, '203.0.113.7')).rejects.toMatchObject({ status: 429 });
    ok(await api.http(ADMIN).post('/auth/staff/login', { email, password: PASSWORD }));
    // Espalhar por muitas redes ainda encontra um limite.
    const spread = Array.from({ length: 100 }, (_, i) => loginLimit(api.db, email, `198.51.100.${i}`));
    expect((await Promise.allSettled(spread)).filter((r) => r.status === 'rejected').length).toBeGreaterThan(0);
  });
  it('trocar a senha invalida os outros links enviados, mesmo usados ao mesmo tempo', async () => {
    const { email } = await api.owner('Links');
    const http = api.http(ADMIN);
    const link = async () => {
      const before = api.messages.last(email);
      ok(await http.post('/auth/staff/password/forgot', { email }));
      await vi.waitFor(() => expect(api.messages.last(email)).not.toBe(before), 5_000);
      const m = api.messages.last(email);
      return m?.purpose === 'password_reset' ? m.link.split('#')[1]! : '';
    };
    const reset = (token: string, password: string) => http.post('/auth/staff/password/reset', { token, password });
    const [old, recent] = [await link(), await link()];
    expect(old).not.toBe(recent);
    ok(await reset(recent, 'senha-nova-do-dono-1'));
    expect((await reset(old, 'senha-de-outra-pessoa')).body.code).toBe('INVALID_LINK');
    ok(await http.post('/auth/staff/login', { email, password: 'senha-nova-do-dono-1' }));
    const pair = [await link(), await link()];
    const replies = await Promise.all(pair.map((t, i) => reset(t, `senha-simultanea-${i}`)));
    expect(replies.map((r) => r.status).sort()).toEqual([200, 400]);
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
    expect((await anon.post('/auth/staff/password/forgot', { email: owner.email })).status).toBe(202);
    // O envio acontece depois da resposta.
    const message = await vi.waitFor(() => { const m = api.messages.last(owner.email); if (!m) throw new Error('sem e-mail'); return m; });
    const token = message.channel === 'email' ? message.link.split('#')[1] : '';
    expect(api.messages.last('ninguem@exemplo.test')).toBeUndefined();
    ok(await anon.post('/auth/staff/password/reset', { token, password: 'nova-senha-ficticia' }));
    expect((await anon.post('/auth/staff/password/reset', { token, password: 'outra-senha-ficticia' })).body.code).toBe('INVALID_LINK');
    expect((await owner.http.get('/auth/staff/me')).status).toBe(401);
    ok(await anon.post('/auth/staff/login', { email: owner.email, password: 'nova-senha-ficticia' }));
  });
  it('falha do e-mail não muda a resposta da recuperação', async () => {
    const down = await startApi({ EMAIL_PROVIDER: 'smtp', SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', SMTP_USER: 'usuario', SMTP_PASSWORD: 'senha', EMAIL_FROM: 'Adapter Club <nao-responda@exemplo.test>' });
    const owner = await down.owner('Sem e-mail');
    const ask = (email: string) => down.http(ADMIN).post('/auth/staff/password/forgot', { email });
    const [known, unknown] = [await ask(owner.email), await ask('ninguem@exemplo.test')];
    expect([known.status, known.body]).toEqual([202, unknown.body]);
    await vi.waitFor(async () => expect(await down.sql('SELECT 1 FROM staff_tokens')).toHaveLength(1));
    await down.stop();
  });
});

describe('cadastro da equipe', () => {
  const person = (extra: object = {}) => ({ name: 'Nova Atendente', email: `nova-${randomUUID().slice(0, 8)}@exemplo.test`, password: 'senha-inicial-123', role: 'attendant', allUnits: true, ...extra });

  it('a pessoa entra na hora, sem convite nem e-mail', async () => {
    const body = person();
    expect(ok(await shop.http.post('/tenant/members', body)).newAccount).toBe(true);
    expect(api.messages.last(body.email)).toBeUndefined();
    const http = api.http(ADMIN);
    ok(await http.post('/auth/staff/login', { email: body.email, password: body.password }));
    expect(ok(await http.get('/auth/staff/me'))).toMatchObject({ name: 'Nova Atendente', active: { tenantId: shop.tenantId, role: 'attendant' } });
    expect((await shop.http.post('/tenant/members', body)).body.code).toBe('ALREADY_MEMBER');
    const [log] = await api.sql("SELECT row_to_json(a)::text AS row FROM audit_logs a WHERE action = 'member.created'");
    expect(log.row).not.toContain(body.password);
    expect((await shop.http.post('/tenant/members', person({ password: 'curta' }))).body.fieldErrors).toHaveProperty('password');
  });
  it('conta que já existe só entra com a senha atual, que não muda', async () => {
    const other = await api.owner('Outra empresa');
    const add = (password: string) => shop.http.post('/tenant/members', person({ email: other.email, password }));
    expect(await add('senha-escolhida-pelo-dono')).toMatchObject({ status: 409, body: { code: 'EMAIL_IN_USE' } });
    expect(ok(await shop.http.get('/tenant/members')).some((m: any) => m.email === other.email)).toBe(false);
    expect(ok(await add(PASSWORD)).newAccount).toBe(false);
    const http = api.http(ADMIN);
    expect((await http.post('/auth/staff/login', { email: other.email, password: 'senha-escolhida-pelo-dono' })).status).toBe(401);
    ok(await http.post('/auth/staff/login', { email: other.email, password: PASSWORD }));
    const me = ok(await http.get('/auth/staff/me'));
    expect(me.tenants).toHaveLength(2);
    expect(me.name).toBe('Dono Outra empresa');
  });
  it('não serve para descobrir senhas', async () => {
    const other = await api.owner('Alvo');
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await shop.http.post('/tenant/members', person({ email: other.email, password: `tentativa-numero-${i}` }))).status);
    expect(statuses.at(-1)).toBe(429);
  });
  it('cadastro simultâneo do mesmo e-mail cria uma pessoa só', async () => {
    const body = person();
    const replies = await Promise.all([1, 2, 3].map(() => shop.http.post('/tenant/members', body)));
    expect(replies.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(ok(await shop.http.get('/tenant/members')).filter((m: any) => m.email === body.email)).toHaveLength(1);
  });
  it('um cadastro espera o outro terminar antes de conferir a equipe', async () => {
    const body = person();
    await api.sql('BEGIN');
    // Faz o papel de um cadastro em andamento na mesma empresa.
    await api.sql('SELECT id FROM tenants WHERE id = $1 FOR NO KEY UPDATE', [shop.tenantId]);
    const pending = Promise.all([1, 2].map(() => shop.http.post('/tenant/members', body)));
    try {
      await vi.waitFor(async () => expect(await api.sql("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).toHaveLength(2), 5_000);
    } finally {
      await api.sql('COMMIT');
    }
    expect((await pending).map((r) => r.status).sort()).toEqual([201, 409]);
  });
  it('convite antigo não aceito é concluído pelo cadastro', async () => {
    const body = person();
    const [staff] = await api.sql('INSERT INTO staff_users (id, login, name, updated_at) VALUES (gen_random_uuid(), $1, $1, now()) RETURNING id', [body.email]);
    await api.sql("INSERT INTO memberships (id, tenant_id, staff_id, role, status, updated_at) VALUES (gen_random_uuid(), $1, $2, 'attendant', 'invited', now())", [shop.tenantId, staff.id]);
    ok(await shop.http.post('/tenant/members', body));
    ok(await api.http(ADMIN).post('/auth/staff/login', { email: body.email, password: body.password }));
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
