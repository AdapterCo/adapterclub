import { randomUUID } from 'node:crypto';
import { settleSubscriptions, signPayload } from '@club/domain';
import { DEFAULT_CASHBACK_RULES, FEATURES } from '@club/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Api, type Http, ok, PASSWORD, startApi } from '../support.ts';

let api: Api;
let platform: { http: Http; email: string; tenantId: string };
beforeAll(async () => {
  api = await startApi();
  platform = await api.owner('Plataforma');
  await api.sql('UPDATE staff_users SET is_platform_admin = true WHERE login = $1', [platform.email]);
});
afterAll(() => api.stop());

const plan = async (over: Record<string, unknown> = {}) => ok(await platform.http.post('/platform/plans', { name: `Plano ${randomUUID().slice(0, 8)}`, description: 'Fictício', priceCents: 9_900, features: [...FEATURES], limits: {}, trialDays: 0, graceDays: 5, ...over })) as { id: string; name: string };
const subscribe = async (tenantId: string, body: Record<string, unknown>) => ok(await platform.http.patch(`/platform/tenants/${tenantId}/subscription`, { reason: 'teste', ...body }));
const tenantStatus = async (id: string) => (await api.sql('SELECT status, suspended_by FROM tenants WHERE id = $1', [id]))[0]!;
const subscription = async (id: string) => (await api.sql('SELECT * FROM subscriptions WHERE tenant_id = $1', [id]))[0]!;

describe('plano', () => {
  it('bloqueia o que não foi contratado, no servidor, sem apagar nada', async () => {
    const shop = await api.shop('Sem extras');
    const m = await api.member(shop.code);
    const pointsId = await api.valueProgram(shop.http, 'points');
    const coupon = await api.coupon(shop.http);
    await subscribe(shop.tenantId, { planId: (await plan({ features: [] })).id });
    const { http } = shop;
    const blocked = [
      () => http.post('/tenant/programs', { type: 'cashback', name: 'Cashback', rules: DEFAULT_CASHBACK_RULES }), () => http.post('/tenant/exports', { kind: 'customers' }), () => http.post('/tenant/integrations', { type: 'api', name: 'X1' }),
      () => http.post('/tenant/webhooks', { url: 'https://loja.exemplo.com', events: ['visit.confirmed'] }), () => http.post('/tenant/messaging/connection/simulator'), () => http.post('/tenant/campaigns', {}), () => http.post('/tenant/automations', {}),
      () => http.post('/tenant/segments', {}), () => http.post('/tenant/coupons', {}), () => http.post('/tenant/referrals/program', {}),
    ];
    for (const [i, call] of blocked.entries()) {
      const r = await call();
      expect([i, r.status, r.body.code]).toEqual([i, 403, 'PLAN_FEATURE']);
    }
    // Pausar continua possível; religar, não.
    ok(await http.patch(`/tenant/coupons/${coupon.id}/status`, { status: 'paused' }));
    expect((await http.patch(`/tenant/coupons/${coupon.id}/status`, { status: 'active' })).body.code).toBe('PLAN_FEATURE');
    expect(ok(await m.http.get(`/me/cards/${m.cardId}/wallet`))).toEqual([]);
    expect((await m.http.post(`/me/cards/${m.cardId}/wallet/apple`)).body.code).toBe('WALLET_UNAVAILABLE');
    // O programa que o cliente já conhece segue creditando.
    const bought = ok(await http.post('/tenant/purchases', { customerId: m.cardId, unitId: shop.unitId, grossCents: 5_000 }));
    ok(await http.post(`/tenant/purchases/${bought.id}/confirm`, {}));
    expect((await api.sql('SELECT balance::int FROM loyalty_accounts WHERE program_id = $1', [pointsId]))[0]!.balance).toBe(50);
    expect(JSON.stringify(ok(await http.get('/tenant/coupons')))).toContain(coupon.id);
    // Liberação só para esta empresa.
    await subscribe(shop.tenantId, { overrides: { features: { coupons: true }, limits: {} } });
    ok(await http.patch(`/tenant/coupons/${coupon.id}/status`, { status: 'active' }));
  });

  it('limites valem mesmo com pedidos simultâneos, e reduzir não remove o que existe', async () => {
    const shop = await api.shop('Limites');
    await subscribe(shop.tenantId, { planId: (await plan({ limits: { units: 2, members: 2, customers: 1, integrations: 1 } })).id });
    const units = await Promise.all(['B', 'C', 'D'].map((n) => shop.http.post('/tenant/units', { name: `Unidade ${n}` })));
    expect(units.map((u) => u.status).sort()).toEqual([201, 409, 409]);
    expect(units.find((u) => u.status === 409)!.body.code).toBe('PLAN_LIMIT');
    ok(await shop.http.post('/tenant/members', { name: 'Pessoa Um', password: PASSWORD, email: 'um@exemplo.test', role: 'manager', allUnits: true }));
    expect((await shop.http.post('/tenant/members', { name: 'Pessoa Dois', password: PASSWORD, email: 'dois@exemplo.test', role: 'manager', allUnits: true })).body.code).toBe('PLAN_LIMIT');
    const people = [await api.customer(), await api.customer()];
    const joined = await Promise.all(people.map((p) => p.http.post(`/public/establishments/${shop.code}/join`, { name: 'Pessoa', acceptTerms: true })));
    expect(joined.map((j) => j.status).sort()).toEqual([200, 409]);
    expect(joined.find((j) => j.status === 409)!.body.code).toBe('CLUB_FULL');
    await subscribe(shop.tenantId, { planId: (await plan({ limits: { units: 1 } })).id });
    expect(ok(await shop.http.get('/tenant/units'))).toHaveLength(2);
    expect(ok(await shop.http.get('/tenant/billing')).usage).toContainEqual({ limit: 'units', used: 2, max: 1 });
  });

  it('só há um plano padrão, e ele não pode ser arquivado', async () => {
    const list = ok(await platform.http.get('/platform/plans')) as { id: string; isDefault: boolean }[];
    const original = list.find((p) => p.isDefault)!;
    expect((await platform.http.patch(`/platform/plans/${original.id}`, { status: 'archived' })).body.code).toBe('DEFAULT_PLAN');
    const trial = await plan({ trialDays: 10 });
    ok(await platform.http.patch(`/platform/plans/${trial.id}`, { isDefault: true }));
    const fresh = await api.owner('Avaliação');
    expect(await tenantStatus(fresh.tenantId)).toMatchObject({ status: 'trial' });
    expect(ok(await fresh.http.get('/tenant/billing'))).toMatchObject({ status: 'trial', plan: { id: trial.id } });
    ok(await platform.http.patch(`/platform/plans/${original.id}`, { isDefault: true }));
    expect(ok(await platform.http.get('/platform/plans')).filter((p: { isDefault: boolean }) => p.isDefault)).toHaveLength(1);
    // Avaliação vence, entra em tolerância e depois vira somente leitura.
    await api.sql(`UPDATE subscriptions SET period_end = now() - interval '1 minute' WHERE tenant_id = $1`, [fresh.tenantId]);
    await settleSubscriptions(api.db);
    expect(await subscription(fresh.tenantId)).toMatchObject({ status: 'overdue' });
    expect((await tenantStatus(fresh.tenantId)).status).toBe('active');
    await api.sql(`UPDATE subscriptions SET grace_until = now() - interval '1 minute' WHERE tenant_id = $1`, [fresh.tenantId]);
    await settleSubscriptions(api.db);
    expect(await tenantStatus(fresh.tenantId)).toEqual({ status: 'suspended', suspended_by: 'billing' });
  });
});

describe('suspensão e cobrança', () => {
  const secret = 'test-billing-secret-'.repeat(2);
  const notify = (event: Record<string, unknown>, header?: string) => {
    const raw = JSON.stringify(event);
    return fetch(`${api.base}/webhooks/billing`, { method: 'POST', body: raw, headers: { 'Content-Type': 'application/json', 'Club-Signature': header ?? signPayload([secret], raw) } }).then(async (r) => ({ status: r.status, body: await r.json() as Record<string, unknown> }));
  };
  const paid = (reference: string, more: Record<string, unknown> = {}) => ({ id: randomUUID(), type: 'payment.confirmed', occurredAt: new Date().toISOString(), reference, subscriptionRef: `sub-${reference}`, periodEnd: new Date(Date.now() + 30 * 86_400_000).toISOString(), ...more });

  it('suspensa só lê, exporta e regulariza', async () => {
    const shop = await api.shop('Bloqueada');
    const m = await api.member(shop.code);
    await subscribe(shop.tenantId, { status: 'suspended' });
    expect(await tenantStatus(shop.tenantId)).toEqual({ status: 'suspended', suspended_by: 'billing' });
    expect((await shop.http.post('/tenant/visits', { customerId: m.cardId, unitId: shop.unitId })).body.code).toBe('TENANT_SUSPENDED');
    expect(ok(await shop.http.get('/tenant/customers')).items).toHaveLength(1);
    ok(await shop.http.post('/tenant/exports', { kind: 'customers' }));
    expect(ok(await m.http.get(`/me/cards/${m.cardId}`)).id).toBe(m.cardId);
    const target = await plan();
    ok(await shop.http.post('/tenant/billing/checkout', { planId: target.id }));
    const { checkout_ref } = await subscription(shop.tenantId);
    // Pedir não muda nada: só a confirmação assinada muda.
    expect((await tenantStatus(shop.tenantId)).status).toBe('suspended');
    expect(await notify(paid(checkout_ref))).toMatchObject({ status: 200, body: { applied: true } });
    expect(await tenantStatus(shop.tenantId)).toEqual({ status: 'active', suspended_by: null });
    expect(await subscription(shop.tenantId)).toMatchObject({ status: 'active', plan_id: target.id, checkout_ref: null });
  });

  it('aviso sem assinatura, vencido, repetido ou fora de ordem não muda a assinatura', async () => {
    const shop = await api.owner('Avisos');
    ok(await shop.http.post('/tenant/billing/checkout', { planId: (await plan()).id }));
    const { checkout_ref: ref } = await subscription(shop.tenantId);
    const e = paid(ref);
    expect((await notify(e, 't=1,v1=00')).status).toBe(401);
    expect((await notify(e, signPayload([secret], JSON.stringify(e), Date.now() - 6 * 60_000))).status).toBe(401);
    expect((await notify(e, signPayload(['errado'], JSON.stringify(e)))).status).toBe(401);
    expect(await subscription(shop.tenantId)).toMatchObject({ checkout_ref: ref });
    const both = await Promise.all([notify(e), notify(e)]);
    expect(both.map((r) => r.body.applied).sort()).toEqual([false, true]);
    const old = { ...paid(ref), type: 'payment.overdue', occurredAt: new Date(Date.now() - 3_600_000).toISOString() };
    expect((await notify({ ...old, reference: `sub-${ref}` })).body).toEqual({ applied: false, reason: 'out_of_order' });
    expect((await notify(paid('desconhecida'))).body).toEqual({ applied: false, reason: 'unknown_reference' });
    expect((await notify({ nada: true })).status).toBe(422);
    expect(await subscription(shop.tenantId)).toMatchObject({ status: 'active' });
    const { http: manager } = await api.staff(shop.http, { role: 'manager', allUnits: true });
    expect((await manager.get('/tenant/billing')).status).toBe(403);
  });

  it('pagamento não desfaz suspensão da plataforma, e reativar não substitui pagamento', async () => {
    const shop = await api.owner('Duas travas');
    const status = (s: string) => platform.http.patch(`/platform/tenants/${shop.tenantId}/status`, { status: s, reason: 'teste' }).then(ok);
    await status('suspended');
    ok(await shop.http.post('/tenant/billing/checkout', { planId: (await plan()).id }));
    ok(await notify(paid((await subscription(shop.tenantId)).checkout_ref)) as never);
    expect(await tenantStatus(shop.tenantId)).toEqual({ status: 'suspended', suspended_by: 'platform' });
    await subscribe(shop.tenantId, { status: 'suspended' });
    expect((await status('active')).status).toBe('suspended');
    expect(await tenantStatus(shop.tenantId)).toEqual({ status: 'suspended', suspended_by: 'billing' });
    await subscribe(shop.tenantId, { status: 'active' });
    expect((await tenantStatus(shop.tenantId)).status).toBe('active');
  });
});

describe('plataforma', () => {
  it('proprietário não acessa nenhuma rota da plataforma', async () => {
    const shop = await api.owner('Curioso');
    for (const path of ['tenants', `tenants/${platform.tenantId}`, 'plans', 'summary', 'operations', 'audit']) expect((await shop.http.get(`/platform/${path}`)).status, path).toBe(403);
    expect((await shop.http.post('/platform/plans', {})).status).toBe(403);
    expect((await shop.http.post(`/platform/tenants/${shop.tenantId}/support-access`, { reason: 'quero ver tudo' })).status).toBe(403);
    expect((await shop.http.patch(`/platform/tenants/${shop.tenantId}/subscription`, { reason: 'grátis' })).status).toBe(403);
  });

  it('lista, detalha e opera filas sem expor clientes', async () => {
    const shop = await api.shop('Visível');
    const m = await api.member(shop.code, 'Nome Muito Secreto');
    const list = ok(await platform.http.get('/platform/tenants?q=vis%C3%ADvel'));
    expect(list.items).toHaveLength(1);
    const detail = ok(await platform.http.get(`/platform/tenants/${shop.tenantId}`));
    expect(detail).toMatchObject({ counts: { customers: 1 }, support: null });
    expect(detail.channels.map((c: { state: string }) => c.state)).toEqual(['disconnected', 'test', 'test', 'disconnected', 'disconnected']);
    ok(await shop.http.post('/tenant/visits', { customerId: m.cardId, unitId: shop.unitId }));
    const audit = ok(await platform.http.get(`/platform/audit?tenantId=${shop.tenantId}`));
    expect(audit.items.length).toBeGreaterThan(3);
    expect(JSON.stringify([list, detail, audit])).not.toMatch(new RegExp(`Secreto|${m.phone.slice(3)}`));
    await api.sql(`UPDATE outbox_events SET status = 'failed' WHERE tenant_id = $1`, [shop.tenantId]);
    const failed = ok(await platform.http.get('/platform/operations')).queues.find((q: { name: string }) => q.name === 'outbox').failed;
    expect(failed).toBeGreaterThan(0);
    expect(ok(await platform.http.post('/platform/operations/retry', { queue: 'outbox' })).count).toBe(failed);
    expect((await platform.http.post('/platform/operations/retry', { queue: 'messages' })).status).toBe(422);
    expect(ok(await platform.http.get('/platform/summary')).tenants.active).toBeGreaterThan(0);
  });

  it('suporte exige motivo, só consulta, aparece na auditoria da empresa e termina', async () => {
    const shop = await api.shop('Suporte');
    const m = await api.member(shop.code);
    const { http } = platform;
    expect((await http.post(`/platform/tenants/${shop.tenantId}/support-access`, { reason: 'x' })).status).toBe(422);
    expect((await http.post(`/auth/staff/select-tenant`, { tenantId: shop.tenantId })).status).toBeGreaterThanOrEqual(400);
    ok(await http.post(`/platform/tenants/${shop.tenantId}/support-access`, { reason: 'Chamado fictício 123', minutes: 15 }));
    expect(ok(await http.get('/auth/staff/me')).active).toMatchObject({ tenantId: shop.tenantId, supportUntil: expect.any(String) });
    const seen = ok(await http.get('/tenant/customers'));
    expect(JSON.stringify(seen)).not.toContain(m.phone.slice(3));
    expect((await http.post('/tenant/visits', { customerId: m.cardId, unitId: shop.unitId })).status).toBe(403);
    expect((await http.patch(`/tenant/customers/${m.cardId}`, { name: 'Outro' })).status).toBe(403);
    expect((await http.get('/tenant/members')).status).toBe(403);
    const log = JSON.stringify(ok(await shop.http.get('/tenant/audit')));
    expect(log).toContain('support.opened');
    expect(log).toContain('support.viewed');
    expect(log).toContain('Chamado fictício 123');
    await api.sql(`UPDATE support_accesses SET expires_at = now() WHERE tenant_id = $1`, [shop.tenantId]);
    expect((await http.get('/tenant/customers')).status).toBe(403);
    expect(ok(await http.get('/auth/staff/me')).active).toBeNull();
    ok(await http.post(`/platform/tenants/${shop.tenantId}/support-access/end`));
  });
});
