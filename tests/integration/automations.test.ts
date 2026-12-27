import type { AutomationDefinition } from '@club/contracts';
import { type Channel, dispatchMessages, runAutomations, SimulatedWhatsApp } from '@club/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { expireDue } from '../../apps/worker/src/jobs.ts';
import { type Api, type Http, ok, type Shop, startApi } from '../support.ts';

let api: Api;
let provider: SimulatedWhatsApp;
let channel: Channel;
beforeAll(async () => {
  api = await startApi();
});
beforeEach(async () => {
  await api.sql('DELETE FROM rate_limits');
  // Cada teste só vê as próprias regras.
  await api.sql(`UPDATE automation_rules SET status = 'paused' WHERE status = 'active'`);
  provider = new SimulatedWhatsApp();
  channel = { provider, cardUrl: 'http://card.test', credentialsKey: undefined };
});
afterAll(async () => {
  await api.assertReconciled();
  await api.stop();
});

const DAY = 86_400_000;
const days = (n: number) => new Date(Date.now() + n * DAY);
const none: AutomationDefinition = { trigger: { type: 'customer_joined' }, conditions: null, templateId: null, benefit: { kind: 'none' }, tagId: null, cooldownDays: 0, startsOn: null, endsOn: null, maxPerCustomer: null, maxPerMonth: null };
const save = async (http: Http, definition: Partial<AutomationDefinition>, name = `Regra ${Math.random()}`) => ok(await http.post('/tenant/automations', { name, definition: { ...none, ...definition } })).id as string;
const activate = async (http: Http, id: string) => ok(await http.patch(`/tenant/automations/${id}/status`, { status: 'active' }));
const rule = async (http: Http, definition: Partial<AutomationDefinition>) => {
  const id = await save(http, definition);
  await activate(http, id);
  return id;
};
const runs = async (http: Http, id: string) => ok(await http.get(`/tenant/automations/${id}/runs`)).items as any[];
const visit = async (s: Shop, customerId: string) => ok(await s.http.post('/tenant/visits', { customerId, unitId: s.unitId }));
const age = (cardId: string, n: number) => api.sql(`UPDATE visits SET occurred_at = occurred_at - make_interval(days => $2::int) WHERE tenant_customer_id = $1`, [cardId, n]);
const ready = async (label: string, rules = {}) => {
  const shop = await api.shop(label, rules);
  await api.whatsapp(shop.http);
  return shop;
};
const tagOf = async (s: Shop, name = 'Marcado') => ok(await s.http.post('/tenant/tags', { name })).id as string;

describe('acontecimentos', () => {
  it('boas-vindas: benefício, etiqueta e mensagem uma única vez, sem alcançar quem já era cliente', async () => {
    const shop = await ready('Entrada');
    const old = await api.member(shop.code, 'Antigo');
    const templateId = await api.template(shop.http, 'Olá {{nome}}, você ganhou {{beneficio}}. Boas-vindas.', 'utility');
    const tagId = await tagOf(shop);
    const id = await rule(shop.http, { templateId, tagId, benefit: { kind: 'stamps', programId: shop.programId, amount: 1 } });
    const ana = await api.member(shop.code, 'Ana Souza');
    await Promise.all([runAutomations(api.db), runAutomations(api.db), runAutomations(api.db)]);
    await runAutomations(api.db);
    await Promise.all([dispatchMessages(api.db, channel), dispatchMessages(api.db, channel)]);
    expect(await runs(shop.http, id)).toMatchObject([{ customer: { id: ana.cardId }, status: 'done', benefit: '1 carimbo', tag: true, message: 'sent' }]);
    expect(provider.sent.map((m) => m.parameters.map((p) => p.text))).toEqual([['Ana', '1 carimbo']]);
    expect(ok(await shop.http.get(`/tenant/customers/${ana.cardId}`)).tags).toMatchObject([{ name: 'Marcado' }]);
    const ledger = await api.sql(`SELECT quantity::int, automation_run_id IS NOT NULL AS linked, unit_id FROM benefit_ledger WHERE tenant_id = $1`, [shop.tenantId]);
    expect(ledger).toEqual([{ quantity: 1, linked: true, unit_id: null }]);
    expect((await api.sql(`SELECT 1 FROM automation_runs WHERE tenant_customer_id = $1`, [old.cardId]))).toHaveLength(0);
  });
  it('compra com visita conta como um acontecimento só', async () => {
    const shop = await ready('Compra');
    const [any, visits] = [await rule(shop.http, { trigger: { type: 'activity', event: 'any' }, tagId: await tagOf(shop, 'Etiqueta A') }), await rule(shop.http, { trigger: { type: 'activity', event: 'visit' }, tagId: await tagOf(shop, 'Etiqueta B') })];
    const ana = await api.member(shop.code, 'Ana');
    const { id } = ok(await shop.http.post('/tenant/purchases', { customerId: ana.cardId, unitId: shop.unitId, grossCents: 5_000 }));
    ok(await shop.http.post(`/tenant/purchases/${id}/confirm`, {}));
    await visit(shop, ana.cardId);
    await runAutomations(api.db);
    const [{ n }] = await api.sql(`SELECT count(*)::int AS n FROM visits WHERE tenant_customer_id = $1`, [ana.cardId]);
    expect(await runs(shop.http, any)).toHaveLength(2);
    expect(await runs(shop.http, visits)).toHaveLength(n);
  });
  it('inatividade dispara uma vez por ciclo e rearma só quando o cliente volta e para de novo', async () => {
    const shop = await ready('Inativo');
    const ana = await api.member(shop.code, 'Ana');
    await visit(shop, ana.cardId);
    await age(ana.cardId, 1);
    const inactive = await rule(shop.http, { trigger: { type: 'inactive', days: 30 }, tagId: await tagOf(shop) });
    const returned = await rule(shop.http, { trigger: { type: 'returned', days: 30 }, tagId: await tagOf(shop, 'Voltou') });
    await runAutomations(api.db, days(28));
    expect(await runs(shop.http, inactive)).toHaveLength(0);
    for (const n of [30.1, 31, 60, 200]) await runAutomations(api.db, days(n));
    expect(await runs(shop.http, inactive)).toHaveLength(1);
    await age(ana.cardId, 40);
    await visit(shop, ana.cardId);
    await runAutomations(api.db);
    expect(await runs(shop.http, returned)).toHaveLength(1);
    await runAutomations(api.db, days(20));
    expect(await runs(shop.http, inactive)).toHaveLength(1);
    await runAutomations(api.db, days(31));
    await runAutomations(api.db, days(32));
    expect(await runs(shop.http, inactive)).toHaveLength(2);
    expect(await runs(shop.http, returned)).toHaveLength(1);
  });
  it('aniversário segue o fuso da empresa, uma vez por ano, inclusive ao trocar de regra', async () => {
    const shop = await ready('Aniversário');
    const [ana, leap] = [await api.member(shop.code, 'Ana'), await api.member(shop.code, 'Bissexto')];
    await api.sql(`UPDATE tenant_customers SET birth_date = '1990-06-10' WHERE id = $1`, [ana.cardId]);
    await api.sql(`UPDATE tenant_customers SET birth_date = '1992-02-29' WHERE id = $1`, [leap.cardId]);
    const tagId = await tagOf(shop);
    const first = await rule(shop.http, { trigger: { type: 'birthday', daysBefore: 0 }, tagId });
    const other = await save(shop.http, { trigger: { type: 'birthday', daysBefore: 0 }, tagId });
    expect((await shop.http.patch(`/tenant/automations/${other}/status`, { status: 'active' })).body.code).toBe('BIRTHDAY_EXISTS');
    const seen = async () => (await api.sql(`SELECT execution_key FROM automation_runs WHERE tenant_id = $1 ORDER BY created_at`, [shop.tenantId])).map((r) => r.execution_key.split(':').slice(1).join(':'));
    // 2027 é ano comum: 29/02 é lembrado em 28/02.
    await runAutomations(api.db, new Date('2027-02-28T12:00:00Z'));
    await runAutomations(api.db, new Date('2027-03-01T12:00:00Z'));
    expect(await seen()).toEqual([`${leap.cardId}:2027`]);
    // 10/06 às 01h em UTC ainda é dia 9 em São Paulo.
    await runAutomations(api.db, new Date('2027-06-10T01:00:00Z'));
    expect(await seen()).toHaveLength(1);
    await runAutomations(api.db, new Date('2027-06-10T04:00:00Z'));
    ok(await shop.http.patch(`/tenant/automations/${first}/status`, { status: 'paused' }));
    await activate(shop.http, other);
    await runAutomations(api.db, new Date('2027-06-11T01:00:00Z'));
    expect(await seen()).toEqual([`${leap.cardId}:2027`, `${ana.cardId}:2027`]);
    await runAutomations(api.db, new Date('2028-02-28T12:00:00Z'));
    expect(await seen()).toHaveLength(2);
    await runAutomations(api.db, new Date('2028-02-29T12:00:00Z'));
    expect(await seen()).toContain(`${leap.cardId}:2028`);
  });
  it('perto da recompensa, conquista e vencimento avisam uma vez cada, com os dados certos', async () => {
    const shop = await ready('Recompensa', { target: 3, rewardValidityDays: 10 });
    const near = await rule(shop.http, { trigger: { type: 'near_reward', programId: shop.programId, missing: 1 }, templateId: await api.template(shop.http, 'Olá {{nome}}, falta só {{faltam}} para {{beneficio}}. Venha.') });
    const earned = await rule(shop.http, { trigger: { type: 'reward_earned' }, templateId: await api.template(shop.http, 'Olá {{nome}}, você conquistou {{beneficio}}. Vale até {{data}}, aproveite.', 'utility') });
    const expiring = await rule(shop.http, { trigger: { type: 'benefit_expiring', days: 5 }, templateId: await api.template(shop.http, 'Olá {{nome}}, {{beneficio}} vence em {{data}}. Aproveite.', 'utility') });
    const ana = await api.member(shop.code, 'Ana');
    await api.accept(ana);
    await visit(shop, ana.cardId);
    await runAutomations(api.db);
    expect(await runs(shop.http, near)).toHaveLength(0);
    await visit(shop, ana.cardId);
    await runAutomations(api.db);
    await runAutomations(api.db);
    await visit(shop, ana.cardId);
    await runAutomations(api.db);
    await runAutomations(api.db);
    expect([await runs(shop.http, near), await runs(shop.http, earned), await runs(shop.http, expiring)].map((r) => r.length)).toEqual([1, 1, 0]);
    await dispatchMessages(api.db, channel);
    expect(provider.sent.map((m) => m.parameters.slice(1, 3).map((p) => p.text))).toEqual(expect.arrayContaining([['1 carimbo', 'Corte grátis'], ['Corte grátis', expect.stringMatching(/^\d{2}\/\d{2}\/\d{4}$/)]]));
    await runAutomations(api.db, days(6));
    await runAutomations(api.db, days(7));
    expect(await runs(shop.http, expiring)).toHaveLength(1);
  });
});

describe('limites e segurança', () => {
  it('uma automação não dispara a si mesma nem alimenta outra em laço', async () => {
    const shop = await ready('Laço', { target: 2 });
    const pointsId = await api.valueProgram(shop.http, 'points');
    const stamps = await rule(shop.http, { trigger: { type: 'activity', event: 'visit' }, benefit: { kind: 'stamps', programId: shop.programId, amount: 1 } });
    const points = await rule(shop.http, { trigger: { type: 'reward_earned' }, benefit: { kind: 'points', programId: pointsId, amount: 10 } });
    const ana = await api.member(shop.code, 'Ana');
    await visit(shop, ana.cardId);
    for (let i = 0; i < 4; i++) await runAutomations(api.db);
    expect(await runs(shop.http, stamps)).toHaveLength(1);
    // O cartão fechou com carimbo de automação: não gera pontos em cadeia.
    expect((await api.sql(`SELECT 1 FROM reward_grants WHERE tenant_customer_id = $1`, [ana.cardId]))).toHaveLength(1);
    expect(await runs(shop.http, points)).toHaveLength(0);
    for (const body of [
      { ...none, trigger: { type: 'near_reward', programId: shop.programId, missing: 1 }, benefit: { kind: 'stamps', programId: shop.programId, amount: 1 } },
      { ...none, trigger: { type: 'inactive', days: 30 }, templateId: await api.template(shop.http, 'Olá {{nome}}, sentimos sua falta.', 'utility') },
    ]) expect((await shop.http.post('/tenant/automations', { name: 'Proibida', definition: body })).status).toBe(422);
  });
  it('intervalo, limite por cliente, limite mensal e condições', async () => {
    const shop = await ready('Limites');
    const [ana, bia] = [await api.member(shop.code, 'Ana'), await api.member(shop.code, 'Bia')];
    const trigger = { type: 'activity', event: 'visit' } as const;
    const conditions = { match: 'all' as const, groups: [{ match: 'all' as const, conditions: [{ field: 'marketing' as const, op: 'is' as const, value: true }] }] };
    const ids = {
      cooldown: await rule(shop.http, { trigger, tagId: await tagOf(shop, 'Etiqueta A'), cooldownDays: 7 }), customer: await rule(shop.http, { trigger, tagId: await tagOf(shop, 'Etiqueta B'), maxPerCustomer: 2 }),
      month: await rule(shop.http, { trigger, tagId: await tagOf(shop, 'Etiqueta C'), maxPerMonth: 1 }), filtered: await rule(shop.http, { trigger, tagId: await tagOf(shop, 'Etiqueta D'), conditions }),
      ended: await rule(shop.http, { trigger, tagId: await tagOf(shop, 'Etiqueta E'), endsOn: '2026-01-01' }),
    };
    await api.accept(bia);
    for (const c of [ana, ana, ana, bia]) await visit(shop, c.cardId);
    await Promise.all([runAutomations(api.db), runAutomations(api.db)]);
    const count = async (id: string, status: string) => (await runs(shop.http, id)).filter((r) => r.status === status).length;
    expect([await count(ids.cooldown, 'done'), await count(ids.cooldown, 'skipped')]).toEqual([2, 2]);
    expect([await count(ids.customer, 'done'), await count(ids.customer, 'skipped')]).toEqual([3, 1]);
    expect([await count(ids.month, 'done'), await count(ids.month, 'skipped')]).toEqual([1, 3]);
    expect((await runs(shop.http, ids.month)).find((r) => r.status === 'skipped').reason).toBe('monthly_limit');
    expect((await runs(shop.http, ids.filtered)).map((r) => r.customer.name)).toEqual(['Bia']);
    expect(await runs(shop.http, ids.ended)).toHaveLength(0);
  });
  it('sem consentimento o benefício fica e a oferta não sai; benefício indisponível não promete nada', async () => {
    const shop = await ready('Consentimento');
    const coupon = await api.coupon(shop.http, {}, { mode: 'individual' });
    const templateId = await api.template(shop.http, 'Olá {{nome}}, use {{cupom}} na sua visita.');
    const id = await rule(shop.http, { templateId, benefit: { kind: 'coupon', campaignId: coupon.id } });
    const ana = await api.member(shop.code, 'Ana');
    await runAutomations(api.db);
    await dispatchMessages(api.db, channel);
    expect(await runs(shop.http, id)).toMatchObject([{ status: 'done', message: 'suppressed', messageReason: 'no_consent' }]);
    expect(await api.sql(`SELECT 1 FROM coupons WHERE tenant_customer_id = $1`, [ana.cardId])).toHaveLength(1);
    ok(await shop.http.patch(`/tenant/coupons/${coupon.id}/status`, { status: 'paused' }));
    const bia = await api.member(shop.code, 'Bia');
    await api.accept(bia);
    await runAutomations(api.db);
    await dispatchMessages(api.db, channel);
    expect((await runs(shop.http, id))[0]).toMatchObject({ status: 'skipped', reason: 'coupon_unavailable', message: null });
    expect(provider.sent).toHaveLength(0);
  });
  it('falha no meio desfaz tudo e a nova tentativa conclui uma vez', async () => {
    const shop = await ready('Falha');
    const id = await rule(shop.http, { benefit: { kind: 'stamps', programId: shop.programId, amount: 1 }, tagId: await tagOf(shop) });
    const ana = await api.member(shop.code, 'Ana');
    await api.sql(`CREATE FUNCTION test_break() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'quebra'; END $$`);
    await api.sql(`CREATE TRIGGER test_break BEFORE INSERT ON tag_assignments FOR EACH ROW EXECUTE FUNCTION test_break()`);
    try {
      await runAutomations(api.db);
    } finally {
      await api.sql(`DROP TRIGGER test_break ON tag_assignments`);
      await api.sql(`DROP FUNCTION test_break()`);
    }
    const stamps = async () => (await api.sql(`SELECT coalesce(sum(quantity), 0)::int AS n FROM benefit_ledger WHERE tenant_id = $1`, [shop.tenantId]))[0].n;
    expect(await runs(shop.http, id)).toMatchObject([{ status: 'failed' }]);
    expect(await stamps()).toBe(0);
    await runAutomations(api.db);
    expect(await stamps()).toBe(0);
    await Promise.all([runAutomations(api.db, new Date(Date.now() + 120_000)), runAutomations(api.db, new Date(Date.now() + 120_000))]);
    expect(await runs(shop.http, id)).toMatchObject([{ status: 'done', customer: { id: ana.cardId } }]);
    expect(await stamps()).toBe(1);
  });
  it('pausar tira da fila o que ainda não saiu; editar gera versão e não alcança o passado', async () => {
    const shop = await ready('Pausar');
    const id = await rule(shop.http, { templateId: await api.template(shop.http, 'Olá {{nome}}, boas-vindas ao clube.', 'utility') });
    await api.member(shop.code, 'Ana');
    await runAutomations(api.db);
    ok(await shop.http.patch(`/tenant/automations/${id}/status`, { status: 'paused' }));
    await dispatchMessages(api.db, channel);
    expect(provider.sent).toHaveLength(0);
    expect((await runs(shop.http, id))[0]).toMatchObject({ message: 'suppressed', messageReason: 'automation_stopped' });
    await api.member(shop.code, 'Bia');
    const { definition } = await activate(shop.http, id);
    expect(ok(await shop.http.patch(`/tenant/automations/${id}`, { name: 'Nova', definition })).version).toBe(2);
    await runAutomations(api.db);
    expect(await runs(shop.http, id)).toHaveLength(1);
  });
  it('simular não grava nada e respeita a empresa', async () => {
    const [a, b] = [await ready('Simular A'), await ready('Simular B')];
    const ana = await api.member(a.code, 'Ana');
    await api.member(b.code, 'De outra empresa');
    await visit(a, ana.cardId);
    const id = await save(a.http, { trigger: { type: 'inactive', days: 1 }, templateId: await api.template(a.http), benefit: { kind: 'stamps', programId: a.programId, amount: 1 } });
    await age(ana.cardId, 5);
    const before = await api.sql(`SELECT (SELECT count(*) FROM automation_runs) AS r, (SELECT count(*) FROM messages) AS m, (SELECT count(*) FROM benefit_ledger) AS l`);
    expect(ok(await a.http.post(`/tenant/automations/${id}/dry-run`))).toMatchObject({ basis: 'now', matches: 1, customers: 1, withoutConsent: 1, sample: [{ name: 'Ana', blocked: 'no_consent', text: expect.stringContaining('Olá Ana') }] });
    expect(await api.sql(`SELECT (SELECT count(*) FROM automation_runs) AS r, (SELECT count(*) FROM messages) AS m, (SELECT count(*) FROM benefit_ledger) AS l`)).toEqual(before);
    for (const r of [await b.http.post(`/tenant/automations/${id}/dry-run`), await b.http.get(`/tenant/automations/${id}/runs`), await b.http.patch(`/tenant/automations/${id}/status`, { status: 'active' })]) expect(r.status).toBe(404);
    expect((await b.http.post('/tenant/automations', { name: 'Cruzada', definition: { ...none, benefit: { kind: 'stamps', programId: a.programId, amount: 1 } } })).status).toBe(422);
    await expireDue(api.db);
  });
});
