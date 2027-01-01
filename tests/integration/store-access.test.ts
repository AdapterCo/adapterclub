/** Entrada sem código por mensagem: o aparelho é a identidade e a loja confirma o celular. */
import { randomUUID } from 'node:crypto';
import { DEFAULT_REFERRAL_RULES } from '@club/contracts';
import { dispatchMessages, SimulatedWhatsApp } from '@club/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cleanup } from '../../apps/worker/src/jobs.ts';
import { type Api, CARD, type Http, ok, type Shop, startApi } from '../support.ts';

let api: Api;
let shop: Shop;
beforeAll(async () => {
  api = await startApi({ OTP_PROVIDER: 'off' });
  shop = await api.shop('Sem código');
});
afterAll(() => api.stop());

const join = (http: Http, code: string, phone: string, extra: Record<string, unknown> = {}) => http.post(`/public/establishments/${code}/join`, { name: 'Pessoa Nova', phone, acceptTerms: true, ...extra });
const newcomer = async (s: Shop = shop, phone = api.newPhone(), extra: Record<string, unknown> = {}) => {
  const http = api.http(CARD);
  const { cardId } = ok(await join(http, s.code, phone, extra));
  return { http, phone, cardId: cardId as string };
};
const codeOf = async (c: { http: Http; cardId: string }): Promise<string> => ok(await c.http.get(`/me/cards/${c.cardId}/identification`)).code;
const confirm = async (c: { http: Http; cardId: string }, s: Shop = shop) => ok(await s.http.post(`/tenant/customers/${c.cardId}/confirm`, { customerCode: await codeOf(c) }));
const visit = (cardId: string, s: Shop = shop) => s.http.post('/tenant/visits', { customerId: cardId, unitId: s.unitId });
const ask = (http: Http, phone: string, s: Shop = shop) => http.post('/me/device-requests', { code: s.code, phone });
const identify = (code: string, s: Shop = shop) => s.http.post('/tenant/customers/identify', { code });

describe('entrar sem código', () => {
  it('abre o cartão na hora, sem confirmar o celular, e não envia nada', async () => {
    expect(ok(await api.http(CARD).get('/auth/customer/access'))).toEqual({ phoneCode: false });
    const c = await newcomer();
    expect(ok(await c.http.get(`/me/cards/${c.cardId}`))).toMatchObject({ confirmed: false, name: 'Pessoa Nova' });
    expect(ok(await join(c.http, shop.code, c.phone))).toEqual({ cardId: c.cardId, created: false, referred: false });
    expect(api.messages.last(c.phone)).toBeUndefined();
    for (const path of ['request', 'verify']) expect((await api.http(CARD).post(`/auth/customer/otp/${path}`, { phone: c.phone, code: '123456' })).status).toBe(404);
    expect((await join(api.http(CARD), shop.code, '')).body.fieldErrors).toHaveProperty('phone');
  });
  it('celular que já tem cartão não mostra nem entrega o cartão antigo', async () => {
    const c = await newcomer();
    const other = api.http(CARD);
    expect(ok(await join(other, shop.code, c.phone, { name: 'Curioso' }))).toEqual({ cardId: null, created: false, referred: false });
    expect(ok(await other.get('/me/cards'))).toEqual([]);
    expect((await other.get(`/me/cards/${c.cardId}`)).status).toBe(404);
    const [row] = await api.sql('SELECT name FROM tenant_customers WHERE id = $1', [c.cardId]);
    expect(row.name).toBe('Pessoa Nova');
  });
  it('dois aparelhos ao mesmo tempo com o mesmo número: só um fica com o cartão', async () => {
    const phone = api.newPhone();
    const replies = await Promise.all(Array.from({ length: 6 }, () => join(api.http(CARD), shop.code, phone)));
    expect(replies.map(ok).filter((r) => r.cardId)).toHaveLength(1);
  });
  it('cada estabelecimento tem o seu cadastro e a resposta não revela os outros', async () => {
    const outra = await api.shop('Outra');
    const c = await newcomer();
    const stranger = ok(await join(api.http(CARD), outra.code, c.phone));
    expect(stranger).toMatchObject({ created: true });
    expect(stranger.cardId).not.toBe(c.cardId);
  });
  it('a sessão se renova com o uso', async () => {
    const c = await newcomer();
    const mine = 'customer_id = (SELECT customer_id FROM tenant_customers WHERE id = $1)';
    await api.sql(`UPDATE auth_sessions SET expires_at = now() + interval '5 days' WHERE ${mine}`, [c.cardId]);
    const reply = await c.http.get('/me/cards');
    expect(reply.headers.getSetCookie().join()).toMatch(/club_customer/);
    const [{ days }] = await api.sql(`SELECT extract(day FROM expires_at - now())::int AS days FROM auth_sessions WHERE ${mine}`, [c.cardId]);
    expect(days).toBeGreaterThan(300);
    expect((await c.http.get('/me/cards')).headers.getSetCookie()).toEqual([]);
  });
});

describe('confirmar na loja', () => {
  it('antes de confirmar acumula, mas não resgata, não troca e não usa cupom nem cashback', async () => {
    const s = await api.shop('Bloqueio', { target: 2 });
    const cashback = await api.valueProgram(s.http, 'cashback');
    const points = await api.valueProgram(s.http, 'points');
    const gift = ok(await s.http.post('/tenant/rewards', { kind: 'product', name: 'Brinde', pointsProgramId: points, pointsCost: 1 }));
    const coupon = await api.coupon(s.http);
    const c = await newcomer(s);
    for (let i = 0; i < 2; i++) ok(await visit(c.cardId, s));
    const seen = ok(await identify(await codeOf(c), s));
    expect(seen).toMatchObject({ confirmed: false });
    const grantId = seen.grants[0].id as string;
    const buy = (extra: Record<string, unknown>) => s.http.post('/tenant/purchases', { customerId: c.cardId, unitId: s.unitId, grossCents: 10_000, ...extra });
    const blocked = [
      () => s.http.post('/tenant/redemptions/reserve', { grantId, unitId: s.unitId }),
      () => s.http.post('/tenant/redemptions/exchange', { customerId: c.cardId, rewardId: gift.id, unitId: s.unitId }),
      () => buy({ couponCode: coupon.code }),
      () => buy({ cashback: { programId: cashback, amountCents: 100 } }),
    ];
    for (const attempt of blocked) expect((await attempt()).body.code).toBe('CUSTOMER_UNCONFIRMED');
    ok(await buy({}));
    expect(await confirm(c, s)).toMatchObject({ confirmed: true });
    ok(await s.http.post('/tenant/redemptions/reserve', { grantId, unitId: s.unitId }));
    expect(ok(await c.http.get(`/me/cards/${c.cardId}`)).confirmed).toBe(true);
    await api.assertReconciled();
  });
  it('exige o código da tela do próprio cliente e corrige número digitado errado', async () => {
    const [a, b] = [await newcomer(), await newcomer()];
    const url = `/tenant/customers/${a.cardId}/confirm`;
    expect((await shop.http.post(url, {})).status).toBe(422);
    expect((await shop.http.post(url, { customerCode: await codeOf(b) })).body.code).toBe('CUSTOMER_CODE_REQUIRED');
    expect((await shop.http.post(url, { customerCode: await codeOf(a), phone: b.phone })).body.fieldErrors).toHaveProperty('phone');
    const right = api.newPhone();
    const code = await codeOf(a);
    ok(await shop.http.post(url, { customerCode: code, phone: right }));
    const [row] = await api.sql('SELECT phone, confirmed_at, confirmed_by FROM tenant_customers WHERE id = $1', [a.cardId]);
    expect(row).toMatchObject({ phone: right, confirmed_at: expect.any(Date), confirmed_by: expect.any(String) });
    // Depois de confirmado, a rota não serve para trocar o número.
    ok(await shop.http.post(url, { customerCode: code, phone: api.newPhone() }));
    expect((await api.sql('SELECT phone FROM tenant_customers WHERE id = $1', [a.cardId]))[0].phone).toBe(right);
  });
  it('outra empresa e quem não atende não confirmam nem liberam', async () => {
    const outra = await api.shop('Intrusa');
    const c = await newcomer();
    const code = await codeOf(c);
    expect((await outra.http.post(`/tenant/customers/${c.cardId}/confirm`, { customerCode: code })).status).toBe(404);
    const analyst = await api.staff(shop.http, { role: 'attendant', allUnits: true, permissions: [{ permission: 'loyalty.issue', granted: false }] });
    expect((await analyst.http.post(`/tenant/customers/${c.cardId}/confirm`, { customerCode: code })).status).toBe(403);
    const phone = api.http(CARD);
    ok(await join(phone, shop.code, c.phone));
    const request = ok(await ask(phone, c.phone));
    expect((await identify(request.code, outra)).status).toBe(404);
    const { deviceRequestId } = ok(await identify(request.code));
    expect((await outra.http.post(`/tenant/device-requests/${deviceRequestId}/approve`)).status).toBe(404);
    expect((await analyst.http.post(`/tenant/device-requests/${deviceRequestId}/approve`)).status).toBe(403);
    expect(ok(await phone.get('/me/cards'))).toEqual([]);
  });
  it('número não confirmado não recebe mensagem nem entra em campanha', async () => {
    const s = await api.shop('Mensagens');
    await api.whatsapp(s.http);
    const templateId = await api.template(s.http);
    const [c, silent] = [await newcomer(s, undefined, { marketingOptIn: true }), await newcomer(s, undefined, { marketingOptIn: true })];
    await confirm(c, s);
    const audience = ok(await s.http.post('/tenant/campaigns/preview', { name: 'Oferta', objective: '', templateId, segmentId: null, unitId: null, couponCampaignId: null, maxRecipients: null }));
    expect(audience).toMatchObject({ matched: 1, eligible: 1 });
    // Mesmo já na fila, o envio confere de novo.
    await api.sql(`INSERT INTO messages (id, tenant_id, tenant_customer_id, template_id, purpose, idempotency_key, variables, next_attempt_at) VALUES ($1, $2, $3, $4, 'utility', $5, '{}', now())`, [randomUUID(), s.tenantId, silent.cardId, templateId, randomUUID()]);
    await dispatchMessages(api.db, { provider: new SimulatedWhatsApp(() => undefined), cardUrl: CARD, credentialsKey: undefined });
    const [m] = await api.sql('SELECT status, reason FROM messages WHERE tenant_customer_id = $1', [silent.cardId]);
    expect(m).toEqual({ status: 'suppressed', reason: 'customer_unconfirmed' });
  });
  it('indicação só rende depois que a loja confirma o convidado', async () => {
    const s = await api.shop('Indicação');
    const points = await api.valueProgram(s.http, 'points');
    await api.referralProgram(s.http, { ...DEFAULT_REFERRAL_RULES, referrer: { kind: 'points', programId: points, amount: 50 }, referred: { kind: 'none' } });
    const friend = await newcomer(s);
    const referral = { code: await api.refCode(friend) };
    const c = await newcomer(s, undefined, { referral, name: 'Convidado' });
    const status = async () => (await api.sql('SELECT status FROM referrals WHERE referred_id = $1', [c.cardId]))[0].status;
    ok(await visit(c.cardId, s));
    expect(await status()).toBe('associated');
    await confirm(c, s);
    ok(await visit(c.cardId, s));
    expect(await status()).toBe('rewarded');
  });
});

describe('trocar de aparelho', () => {
  it('a loja libera, o novo aparelho recebe o cartão com o saldo e o antigo perde o acesso', async () => {
    const outra = await api.shop('Segunda loja');
    const old = await newcomer();
    const elsewhere = ok(await join(old.http, outra.code, old.phone)).cardId as string;
    await confirm(old);
    ok(await visit(old.cardId));
    ok(await old.http.post(`/me/cards/${old.cardId}/wallet/google`));
    const staleCode = await codeOf(old);

    const next = api.http(CARD);
    ok(await join(next, shop.code, old.phone));
    const request = ok(await ask(next, old.phone));
    // O pedido, sozinho, não dá acesso a nada.
    expect(ok(await next.get('/me/cards'))).toEqual([]);
    const seen = ok(await identify(request.code));
    expect(seen).toMatchObject({ id: old.cardId, deviceRequestId: expect.any(String) });
    const approve = () => shop.http.post(`/tenant/device-requests/${seen.deviceRequestId}/approve`);
    ok(await approve());
    expect((await approve()).body.code).toBe('DEVICE_REQUEST_CLOSED');

    const [card] = ok(await next.get('/me/cards'));
    expect(card).toMatchObject({ id: old.cardId, programs: [{ progress: 1 }] });
    expect((await old.http.get(`/me/cards/${old.cardId}`)).status).toBe(404);
    expect((await identify(staleCode)).status).toBe(404);
    expect(ok(await old.http.get('/me/cards')).map((x: { id: string }) => x.id)).toEqual([elsewhere]);
    expect(await api.sql('SELECT status, revoked_reason FROM wallet_passes WHERE tenant_customer_id = $1', [old.cardId])).toEqual([{ status: 'inactive', revoked_reason: 'device_changed' }]);
    const audit = await api.sql(`SELECT data FROM audit_logs WHERE action = 'customer.device_changed' AND resource_id = $1`, [old.cardId]);
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(old.phone);
  });
  it('cada troca vira um alerta com o cliente e quem liberou', async () => {
    const s = await api.shop('Alerta de troca');
    const clerk = await api.staff(s.http, { role: 'attendant', allUnits: true });
    const c = await newcomer(s);
    const swap = async () => {
      const phone = api.http(CARD);
      ok(await join(phone, s.code, c.phone));
      const { deviceRequestId } = ok(await clerk.http.post('/tenant/customers/identify', { code: ok(await ask(phone, c.phone, s)).code }));
      ok(await clerk.http.post(`/tenant/device-requests/${deviceRequestId}/approve`));
    };
    await swap();
    const alerts = async () => ok(await s.http.get('/tenant/alerts'));
    expect(await alerts()).toMatchObject([{ kind: 'device_change', status: 'open', customer: { id: c.cardId }, staff: 'Pessoa Equipe' }]);
    // A segunda troca no mesmo dia não se esconde atrás da primeira.
    await swap();
    expect(await alerts()).toHaveLength(2);
    expect((await clerk.http.get('/tenant/alerts')).status).toBe(403);
  });
  it('cadastro recusado e aparelho abandonado não deixam identidade solta', async () => {
    const people = async () => (await api.sql('SELECT count(*)::int AS n FROM customers'))[0].n as number;
    const c = await newcomer();
    const before = await people();
    await api.sql(`CREATE FUNCTION recusa() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'falha simulada'; END $$`);
    await api.sql('CREATE TRIGGER recusa BEFORE INSERT ON tenant_customers FOR EACH ROW EXECUTE FUNCTION recusa()');
    try {
      expect((await join(api.http(CARD), shop.code, api.newPhone())).status).toBe(500);
    } finally {
      await api.sql('DROP TRIGGER recusa ON tenant_customers');
      await api.sql('DROP FUNCTION recusa()');
    }
    expect(await people()).toBe(before);
    const waiting = api.http(CARD);
    ok(await join(waiting, shop.code, c.phone));
    expect(await people()).toBe(before + 1);
    // Recente: ainda pode ser liberado pela loja.
    expect((await cleanup(api.db)).devices).toBe(0);
    await api.sql(`UPDATE customers SET created_at = now() - interval '31 days'`);
    expect((await cleanup(api.db)).devices).toBeGreaterThan(0);
    ok(await c.http.get(`/me/cards/${c.cardId}`));
    expect(await api.sql('SELECT 1 FROM customers c WHERE NOT EXISTS (SELECT 1 FROM tenant_customers t WHERE t.customer_id = c.id) AND NOT EXISTS (SELECT 1 FROM device_requests r WHERE r.customer_id = c.id)')).toEqual([]);
    // O aparelho abandonado volta e recebe outra identidade.
    ok(await join(waiting, shop.code, c.phone));
    ok(await ask(waiting, c.phone));
  });
  it('código de pedido não confirma cliente ainda não confirmado', async () => {
    const c = await newcomer();
    const thief = api.http(CARD);
    ok(await join(thief, shop.code, c.phone));
    const { code } = ok(await ask(thief, c.phone));
    expect((await shop.http.post(`/tenant/customers/${c.cardId}/confirm`, { customerCode: code })).body.code).toBe('CUSTOMER_CODE_REQUIRED');
  });
  it('pedido novo cancela o anterior, vence em 10 minutos e só um é aprovado', async () => {
    const c = await newcomer();
    const next = api.http(CARD);
    ok(await join(next, shop.code, c.phone));
    const first = ok(await ask(next, c.phone));
    const second = ok(await ask(next, c.phone));
    expect((await identify(first.code)).body.code).toBe('CODE_INVALID');
    const { deviceRequestId } = ok(await identify(second.code));
    const replies = await Promise.all(Array.from({ length: 5 }, () => shop.http.post(`/tenant/device-requests/${deviceRequestId}/approve`)));
    expect(replies.filter((r) => r.status === 200)).toHaveLength(1);
    const late = api.http(CARD);
    ok(await join(late, shop.code, c.phone));
    const third = ok(await ask(late, c.phone));
    await api.sql(`UPDATE device_requests SET expires_at = now() - interval '1 second' WHERE closed_at IS NULL`);
    expect((await identify(third.code)).status).toBe(404);
    expect((await ask(late, api.newPhone())).status).toBe(404);
  });
  it('aparelho que já tem cartão no clube não recebe outro', async () => {
    const [a, b] = [await newcomer(), await newcomer()];
    const { code } = ok(await ask(b.http, a.phone));
    const { deviceRequestId } = ok(await identify(code));
    expect((await shop.http.post(`/tenant/device-requests/${deviceRequestId}/approve`)).body.code).toBe('DEVICE_HAS_CARD');
    ok(await a.http.get(`/me/cards/${a.cardId}`));
  });
});
