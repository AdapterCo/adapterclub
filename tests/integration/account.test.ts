/** E-mail confirmado antes de publicar, troca de senha estando logado e segundo fator do proprietário. */
import { stepAt, totp } from '@club/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ADMIN, type Api, ok, type Owner, PASSWORD, startApi } from '../support.ts';

let api: Api;
beforeAll(async () => { api = await startApi(); });
afterAll(() => api.stop());

const login = async (email: string, password: string, on: Api = api) => {
  const http = on.http(ADMIN);
  return { http, status: (await http.post('/auth/staff/login', { email, password })).status };
};
const ready = async (label: string): Promise<Owner> => {
  const owner = await api.owner(label);
  await api.program(owner.http);
  ok(await owner.http.post('/tenant/branding/publish'));
  return owner;
};
const publish = (owner: Owner) => owner.http.post('/tenant/publication', { status: 'published' });

describe('e-mail da conta', () => {
  it('só publica depois de confirmar; o link vale uma vez e fica só em hash', async () => {
    const owner = await ready('Confirma');
    expect(ok(await owner.http.get('/auth/staff/me')).emailConfirmed).toBe(false);
    expect((await publish(owner)).body.code).toBe('EMAIL_NOT_CONFIRMED');
    const token = await api.emailLink(owner.email, 'email_confirm');
    expect(JSON.stringify(await api.sql('SELECT * FROM staff_tokens'))).not.toContain(token);
    const anon = api.http(ADMIN);
    // Um tipo de link não serve para o outro.
    expect((await anon.post('/auth/staff/password/reset', { token, password: 'senha-de-intruso-1' })).body.code).toBe('INVALID_LINK');
    const replies = await Promise.all([1, 2].map(() => anon.post('/auth/staff/email/confirm', { token })));
    expect(replies.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(ok(await owner.http.get('/auth/staff/me')).emailConfirmed).toBe(true);
    ok(await publish(owner));
    // Já confirmado: nada é enviado de novo e o endereço não muda por aqui.
    ok(await owner.http.post('/auth/staff/email/resend'));
    expect((await owner.http.post('/auth/staff/email/change', { email: 'outro@exemplo.test', password: PASSWORD })).body.code).toBe('EMAIL_CONFIRMED');
  });
  it('link vencido não confirma; recuperar a senha por e-mail também comprova o endereço', async () => {
    const owner = await api.owner('Vencido');
    const token = await api.emailLink(owner.email, 'email_confirm');
    await api.sql("UPDATE staff_tokens SET expires_at = now() - interval '1 second' WHERE purpose = 'email_confirm'");
    const anon = api.http(ADMIN);
    expect((await anon.post('/auth/staff/email/confirm', { token })).body.code).toBe('INVALID_LINK');
    ok(await anon.post('/auth/staff/password/forgot', { email: owner.email }));
    ok(await anon.post('/auth/staff/password/reset', { token: await api.emailLink(owner.email, 'password_reset'), password: 'senha-recuperada-1' }));
    expect((await api.sql('SELECT email_verified_at FROM staff_users WHERE login = $1', [owner.email]))[0].email_verified_at).not.toBeNull();
  });
  it('corrigir o e-mail exige a senha e cancela os links do endereço antigo', async () => {
    const owner = await api.owner('Errado');
    const other = await api.owner('Ocupado');
    const old = await api.emailLink(owner.email, 'email_confirm');
    const change = (email: string, password = PASSWORD) => owner.http.post('/auth/staff/email/change', { email, password });
    expect((await change('certo@exemplo.test', 'errada-errada')).body.fieldErrors).toHaveProperty('password');
    expect((await change(other.email)).body.fieldErrors).toHaveProperty('email');
    ok(await change('certo@exemplo.test'));
    expect((await api.http(ADMIN).post('/auth/staff/email/confirm', { token: old })).body.code).toBe('INVALID_LINK');
    await api.confirmEmail({ http: owner.http, email: 'certo@exemplo.test' });
    expect((await login('certo@exemplo.test', PASSWORD)).status).toBe(200);
    expect((await login(owner.email, PASSWORD)).status).toBe(401);
  });
  it('gerente publica se um proprietário já confirmou, e recebe o motivo se não', async () => {
    const owner = await ready('Gerente');
    const manager = await api.staff(owner.http, { role: 'manager', allUnits: true, permissions: [{ permission: 'tenant.manage', granted: true }] });
    const go = () => manager.http.post('/tenant/publication', { status: 'published' });
    expect((await go()).body).toMatchObject({ code: 'EMAIL_NOT_CONFIRMED', message: expect.stringContaining('proprietário') });
    await api.confirmEmail(owner);
    ok(await go());
  });
});

describe('troca de senha estando logado', () => {
  it('exige a atual, encerra as outras sessões e cancela links de recuperação', async () => {
    const owner = await api.owner('Troca');
    const other = (await login(owner.email, PASSWORD)).http;
    await api.emailLink(owner.email, 'email_confirm');
    ok(await other.post('/auth/staff/password/forgot', { email: owner.email }));
    const token = await api.emailLink(owner.email, 'password_reset');
    const change = (currentPassword: string, password: string) => owner.http.post('/auth/staff/password/change', { currentPassword, password });
    expect((await change('errada-errada', 'senha-nova-segura-1')).body.fieldErrors).toHaveProperty('currentPassword');
    expect((await change(PASSWORD, 'curta')).body.fieldErrors).toHaveProperty('password');
    expect((await change(PASSWORD, PASSWORD)).body.fieldErrors).toHaveProperty('password');
    expect((await other.get('/auth/staff/me')).status).toBe(200);
    ok(await change(PASSWORD, 'senha-nova-segura-1'));
    expect((await owner.http.get('/auth/staff/me')).status).toBe(200);
    expect((await other.get('/auth/staff/me')).status).toBe(401);
    expect((await api.http(ADMIN).post('/auth/staff/password/reset', { token, password: 'senha-do-link-123' })).body.code).toBe('INVALID_LINK');
    expect((await login(owner.email, PASSWORD)).status).toBe(401);
    expect((await login(owner.email, 'senha-nova-segura-1')).status).toBe(200);
    expect(JSON.stringify(await api.sql("SELECT * FROM audit_logs WHERE action = 'staff.password_changed'"))).not.toContain('senha-nova');
  });
  it('exige sessão e limita as tentativas', async () => {
    expect((await api.http(ADMIN).post('/auth/staff/password/change', { currentPassword: PASSWORD, password: 'senha-nova-segura-1' })).status).toBe(401);
    const owner = await api.owner('Tentativas');
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await owner.http.post('/auth/staff/password/change', { currentPassword: `tentativa-${i}`, password: 'senha-nova-segura-1' })).status;
    expect(last).toBe(429);
  });
});

describe('segundo fator do proprietário', () => {
  it('quando o ambiente exige, a empresa só abre com ele; equipe e cliente seguem normais', async () => {
    const strict = await startApi({ OWNER_MFA: 'required' });
    try {
      const http = strict.http(ADMIN);
      ok(await http.post('/auth/staff/register', { name: 'Dona', email: 'dona@exemplo.test', password: PASSWORD }));
      ok(await http.post('/tenants', { name: 'Loja Protegida', segment: 'Salão', unitName: 'Centro' }));
      expect(ok(await http.get('/auth/staff/me')).ownerNeedsMfa).toBe(true);
      for (const path of ['/tenant', '/tenant/customers', '/tenant/members']) expect((await http.get(path)).body.code, path).toBe('OWNER_MFA');
      expect((await http.post('/tenant/units', { name: 'Outra' })).body.code).toBe('OWNER_MFA');
      const { secret } = ok(await http.post('/auth/staff/mfa/setup', { password: PASSWORD }));
      ok(await http.post('/auth/staff/mfa/enable', { code: totp(secret, stepAt(Date.now())) }));
      expect(ok(await http.get('/auth/staff/me')).ownerNeedsMfa).toBe(false);
      ok(await http.get('/tenant'));
      const attendant = await strict.staff(http, { role: 'attendant', allUnits: true });
      expect(ok(await attendant.http.get('/auth/staff/me')).ownerNeedsMfa).toBe(false);
      ok(await attendant.http.get('/tenant'));
    } finally {
      await strict.stop();
    }
  });
});
