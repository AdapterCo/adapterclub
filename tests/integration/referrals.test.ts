import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { settleReferrals } from '../../apps/worker/src/jobs.ts';
import { type Api, type Http, ok, type Shop, startApi } from '../support.ts';

let api: Api;
beforeAll(async () => {
  api = await startApi();
});
// Todos os testes saem do mesmo IP; o limite por IP tem teste próprio em auth.test.ts.
beforeEach(async () => {
  await api.sql('DELETE FROM rate_limits');
});
afterAll(async () => {
  await api.assertReconciled();
  await api.stop();
});

type Card = { http: Http; cardId: string };
const points = (programId: string, amount: number) => ({ kind: 'points' as const, programId, amount });
const visit = (s: Shop, cardId: string, key?: string) => s.http.post('/tenant/visits', { customerId: cardId, unitId: s.unitId }, key);
const buy = async (s: Shop, cardId: string, grossCents = 10_000) => {
  const { id } = ok(await s.http.post('/tenant/purchases', { customerId: cardId, unitId: s.unitId, grossCents }));
  ok(await s.http.post(`/tenant/purchases/${id}/confirm`, {}));
  return id as string;
};
const refund = async (s: Shop, id: string, body: object = {}) => ok(await s.http.post(`/tenant/purchases/${id}/refunds`, { reason: 'Devolução', ...body }));
const card = async (c: Card) => ok(await c.http.get(`/me/cards/${c.cardId}`));
const balance = async (c: Card, id: string) => (await card(c)).balances.find((b: any) => b.id === id).available as number;
const list = async (s: Shop) => ok(await s.http.get('/tenant/referrals')).items as any[];

/** Pontos para os dois lados: 50 para quem indica, 20 para quem é indicado. Sem carimbo nem pontos por compra pequena. */
async function setup(label: string, rules: object = {}) {
  const shop = await api.shop(label);
  const pointsId = await api.valueProgram(shop.http, 'points');
  await api.referralProgram(shop.http, { referrer: points(pointsId, 50), referred: points(pointsId, 20), ...rules });
  const referrer = await api.member(shop.code, 'Quem Indica');
  return { shop, pointsId, referrer, code: await api.refCode(referrer) };
}

describe('captura e associação', () => {
  it('abrir o link e se cadastrar não dão benefício; a visita qualifica uma única vez', async () => {
    const { shop, pointsId, referrer, code } = await setup('Ciclo completo');
    const invited = await api.invited(shop.code, code);
    expect(invited.referred).toBe(true);
    expect(await list(shop)).toMatchObject([{ status: 'associated', rewards: [] }]);
    expect(await balance(referrer, pointsId)).toBe(0);

    const key = randomUUID();
    ok(await visit(shop, invited.cardId, key));
    ok(await visit(shop, invited.cardId, key)); // mesma chave
    ok(await visit(shop, invited.cardId)); // segunda visita
    expect(await list(shop)).toMatchObject([{ status: 'rewarded', qualifyingType: 'visit', rewards: [{ beneficiary: 'referrer', status: 'issued' }, { beneficiary: 'referred', status: 'issued' }] }]);
    expect(await balance(referrer, pointsId)).toBe(50);
    expect(await balance(invited, pointsId)).toBe(20);
    expect(ok(await referrer.http.get(`/me/cards/${referrer.cardId}/referral`))).toMatchObject({ joined: 1, rewarded: 1 });
    expect(ok(await referrer.http.get(`/me/cards/${referrer.cardId}/history`)).items.map((i: any) => i.label)).toContain('Bônus por indicação: Pontos');
  });
  it('visitas simultâneas pagam uma vez', async () => {
    const { shop, pointsId, referrer, code } = await setup('Simultâneo');
    const invited = await api.invited(shop.code, code);
    const replies = await Promise.all(Array.from({ length: 6 }, () => visit(shop, invited.cardId)));
    expect(replies.filter((r) => r.status >= 500)).toEqual([]);
    expect(await balance(referrer, pointsId)).toBe(50);
  });
  it('indicados diferentes ao mesmo tempo não travam nem perdem lançamento', async () => {
    const { shop, pointsId, referrer, code } = await setup('Vários');
    const people = [];
    for (let i = 0; i < 4; i++) people.push(await api.invited(shop.code, code, { name: `Pessoa ${i}` }));
    const replies = await Promise.all([...people.map((p) => visit(shop, p.cardId)), visit(shop, referrer.cardId)]);
    expect(replies.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(await balance(referrer, pointsId)).toBe(200);
  });
  it('código inválido ou de outra empresa responde igual e não impede o cadastro', async () => {
    const { shop } = await setup('Código');
    const other = await setup('Outra empresa');
    const visitor = await api.customer();
    const capture = (referralCode: string) => visitor.http.post(`/public/establishments/${shop.code}/sessions`, { sessionId: randomUUID(), referralCode });
    const [foreign, unknown] = [await capture(other.code), await capture('ZZZZ2222')];
    expect([foreign.status, foreign.body]).toEqual([unknown.status, unknown.body]);
    expect((await api.invited(shop.code, other.code)).referred).toBe(false);
    expect(await list(shop)).toEqual([]);
  });
  it('quem já é cliente não vira indicado, nem por outro link', async () => {
    const { shop, code } = await setup('Já cliente');
    const old = await api.member(shop.code, 'Cliente Antigo');
    const again = ok(await old.http.post(`/public/establishments/${shop.code}/join`, { name: 'Cliente Antigo', acceptTerms: true, referral: { code } }));
    expect(again).toMatchObject({ created: false, referred: false });
    const invited = await api.invited(shop.code, code);
    const second = await api.refCode(old);
    ok(await invited.http.post(`/public/establishments/${shop.code}/join`, { name: 'Pessoa Indicada', acceptTerms: true, referral: { code: second } }));
    expect((await list(shop)).map((r) => r.referrer.name)).toEqual(['Quem Indica']);
  });
  it('mesma pessoa em outra conta é rejeitada e vai para revisão', async () => {
    const { shop, referrer, pointsId, code } = await setup('Autoindicação');
    ok(await shop.http.patch(`/tenant/customers/${referrer.cardId}`, { email: 'mesma@exemplo.test' }));
    const invited = await api.invited(shop.code, code, { email: 'MESMA@exemplo.test' });
    expect(invited.referred).toBe(false);
    ok(await visit(shop, invited.cardId));
    expect(await list(shop)).toMatchObject([{ status: 'rejected', reason: 'self_referral' }]);
    expect(await balance(referrer, pointsId)).toBe(0);
    expect(ok(await shop.http.get('/tenant/alerts'))).toMatchObject([{ kind: 'self_referral', customer: { id: referrer.cardId } }]);
  });
  it('link vencido rejeita; programa pausado não mostra link, mas honra o que já começou', async () => {
    const { shop, referrer, pointsId, code } = await setup('Prazo');
    const started = await api.invited(shop.code, code);
    const late = await api.customer();
    const sessionId = randomUUID();
    ok(await late.http.post(`/public/establishments/${shop.code}/sessions`, { sessionId, referralCode: code }));
    await api.sql(`UPDATE referrals SET created_at = now() - interval '31 days' WHERE capture_session_id = $1`, [sessionId]);
    expect(ok(await late.http.post(`/public/establishments/${shop.code}/join`, { name: 'Atrasada', acceptTerms: true, referral: { code, sessionId } })).referred).toBe(false);
    expect((await list(shop)).map((r) => r.reason)).toContain('window_expired');

    ok(await shop.http.patch('/tenant/referrals/program', { active: false }));
    expect(ok(await referrer.http.get(`/me/cards/${referrer.cardId}/referral`))).toBeFalsy();
    expect(ok(await late.http.get(`/public/establishments/${shop.code}`)).referral).toBeNull();
    expect((await api.invited(shop.code, code, { name: 'Nova' })).referred).toBe(false);
    ok(await visit(shop, started.cardId));
    expect(await balance(referrer, pointsId)).toBe(50);
  });
});

describe('qualificação', () => {
  it('exige compra mínima e mantém a regra vigente na captura', async () => {
    const { shop, referrer, pointsId, code } = await setup('Mínimo', { event: 'purchase', minPurchaseCents: 5_000 });
    const invited = await api.invited(shop.code, code);
    await api.referralProgram(shop.http, { event: 'purchase', referrer: points(pointsId, 999) });
    ok(await visit(shop, invited.cardId));
    await buy(shop, invited.cardId, 4_999);
    expect(await balance(referrer, pointsId)).toBe(0);
    await buy(shop, invited.cardId, 5_000);
    expect(await balance(referrer, pointsId)).toBe(50);
  });
  it('compra parada depois do prazo rejeita', async () => {
    const { shop, code } = await setup('Qualificação vencida', { qualifyDays: 10 });
    const [late, idle] = [await api.invited(shop.code, code), await api.invited(shop.code, code, { name: 'Parada' })];
    await api.sql(`UPDATE referrals SET associated_at = now() - interval '11 days' WHERE tenant_id = $1`, [shop.tenantId]);
    ok(await visit(shop, late.cardId));
    expect((await list(shop)).find((r) => r.referred.id === late.cardId)).toMatchObject({ status: 'rejected', reason: 'qualification_expired' });
    await settleReferrals(api.db);
    expect((await list(shop)).find((r) => r.referred.id === idle.cardId)).toMatchObject({ status: 'rejected', reason: 'qualification_expired' });
  });
  it('limite mensal pula só o benefício de quem indica, e a equipe pode tentar de novo', async () => {
    const { shop, referrer, pointsId, code } = await setup('Limite', { maxPerMonth: 1 });
    const [a, b] = [await api.invited(shop.code, code, { name: 'Pessoa A' }), await api.invited(shop.code, code, { name: 'Pessoa B' })];
    ok(await visit(shop, a.cardId));
    ok(await visit(shop, b.cardId));
    expect(await balance(referrer, pointsId)).toBe(50);
    expect(await balance(b, pointsId)).toBe(20);
    const second = (await list(shop)).find((r) => r.referred.id === b.cardId);
    expect(second.rewards).toMatchObject([{ status: 'skipped', reason: 'monthly_limit' }, { status: 'issued' }]);
    expect(ok(await shop.http.post(`/tenant/referrals/${second.id}/retry`))).toEqual({ skipped: 1 });
    await api.sql(`UPDATE referral_rewards SET created_at = now() - interval '40 days' WHERE tenant_customer_id = $1 AND status = 'issued'`, [referrer.cardId]);
    expect(ok(await shop.http.post(`/tenant/referrals/${second.id}/retry`))).toEqual({ skipped: 0 });
    ok(await shop.http.post(`/tenant/referrals/${second.id}/retry`));
    expect(await balance(referrer, pointsId)).toBe(100);
  });
  it('benefício indisponível não derruba a visita', async () => {
    const { shop, pointsId, code } = await setup('Pausado');
    const invited = await api.invited(shop.code, code);
    ok(await shop.http.patch(`/tenant/programs/${pointsId}/status`, { status: 'paused' }));
    ok(await visit(shop, invited.cardId));
    expect(await list(shop)).toMatchObject([{ status: 'qualified', rewards: [{ status: 'skipped', reason: 'program_unavailable' }, { status: 'skipped' }] }]);
  });
  it('carimbos, cupom e recompensa como benefício', async () => {
    const shop = await api.shop('Outros benefícios');
    const coupon = await api.coupon(shop.http, {}, { mode: 'individual' });
    const { rewardId } = shop;
    await api.referralProgram(shop.http, { referrer: { kind: 'reward', rewardId, validityDays: 30 }, referred: { kind: 'coupon', campaignId: coupon.id } });
    const referrer = await api.member(shop.code, 'Quem Indica');
    const code = await api.refCode(referrer);
    const first = await api.invited(shop.code, code);
    ok(await visit(shop, first.cardId));
    expect((await card(first)).coupons).toHaveLength(1);
    const [grant] = (await card(referrer)).grants;
    const { id } = ok(await shop.http.post('/tenant/redemptions/reserve', { grantId: grant.id, unitId: shop.unitId }));
    expect((await shop.http.post(`/tenant/redemptions/${id}/confirm`, {})).body.code).toBe('CUSTOMER_CODE_REQUIRED');
    const { code: customerCode } = ok(await referrer.http.get(`/me/cards/${referrer.cardId}/identification`));
    ok(await shop.http.post(`/tenant/redemptions/${id}/confirm`, { customerCode }));

    // O que já foi usado fica; o que não foi é cancelado.
    const [referral] = await list(shop);
    ok(await shop.http.post(`/tenant/referrals/${referral.id}/reverse`, { reason: 'Cadastro indevido' }));
    expect(await list(shop)).toMatchObject([{ status: 'reversed', rewards: [{ beneficiary: 'referrer', status: 'kept', reason: 'already_used' }, { beneficiary: 'referred', status: 'reversed' }] }]);
    expect((await card(first)).coupons).toHaveLength(0);

    await api.referralProgram(shop.http, { referrer: { kind: 'stamps', programId: shop.programId, amount: 2 } });
    const second = await api.invited(shop.code, code, { name: 'Segunda' });
    ok(await visit(shop, second.cardId));
    const progress = async () => (await card(referrer)).programs[0].progress;
    expect(await progress()).toBe(2);
    const [latest] = await list(shop);
    ok(await shop.http.post(`/tenant/referrals/${latest.id}/reverse`, { reason: 'Cadastro indevido' }));
    expect(await progress()).toBe(0);
  });
});

describe('estorno e prazo de segurança', () => {
  it('estorno desfaz os pontos; o que já foi gasto vira compensação', async () => {
    const { shop, referrer, pointsId, code } = await setup('Estorno', { event: 'purchase' });
    const invited = await api.invited(shop.code, code);
    const id = await buy(shop, invited.cardId);
    expect(await balance(referrer, pointsId)).toBe(50);
    ok(await shop.http.post('/tenant/loyalty/adjustments', { customerId: referrer.cardId, unitId: shop.unitId, programId: pointsId, quantity: -30, reason: 'Usou no balcão' }));
    await refund(shop, id);
    expect(await list(shop)).toMatchObject([{ status: 'reversed', reason: 'refunded' }]);
    expect((await card(referrer)).balances.find((b: any) => b.id === pointsId)).toMatchObject({ available: 0, debt: 30 });
    expect(await balance(invited, pointsId)).toBe(0);
  });
  it('estorno parcial só reverte abaixo do mínimo', async () => {
    const { shop, referrer, pointsId, code } = await setup('Parcial', { event: 'purchase', minPurchaseCents: 5_000 });
    const id = await buy(shop, (await api.invited(shop.code, code)).cardId, 10_000);
    await refund(shop, id, { amountCents: 5_000 });
    expect(await balance(referrer, pointsId)).toBe(50);
    await refund(shop, id, { amountCents: 1 });
    expect(await balance(referrer, pointsId)).toBe(0);
  });
  it('com prazo de espera, paga pelo worker uma vez e estorno antes disso não gera nada', async () => {
    const { shop, referrer, pointsId, code } = await setup('Espera', { event: 'purchase', holdDays: 7 });
    const [a, b] = [await api.invited(shop.code, code, { name: 'Pessoa A' }), await api.invited(shop.code, code, { name: 'Pessoa B' })];
    await buy(shop, a.cardId);
    await refund(shop, await buy(shop, b.cardId));
    expect((await list(shop)).map((r) => r.status).sort()).toEqual(['associated', 'pending']);
    await settleReferrals(api.db);
    expect(await balance(referrer, pointsId)).toBe(0);
    await api.sql(`UPDATE referrals SET pending_until = now() - interval '1 second' WHERE status = 'pending' AND tenant_id = $1`, [shop.tenantId]);
    await Promise.all([settleReferrals(api.db), settleReferrals(api.db)]);
    expect(await balance(referrer, pointsId)).toBe(50);
  });
});

describe('equipe', () => {
  it('corrige quem indicou só antes de qualificar, com motivo auditado', async () => {
    const { shop, referrer, pointsId, code } = await setup('Correção');
    const right = await api.member(shop.code, 'Indicador Certo');
    const invited = await api.invited(shop.code, code);
    const [r] = await list(shop);
    expect((await shop.http.post(`/tenant/referrals/${r.id}/referrer`, { referrerId: invited.cardId, reason: 'engano' })).status).toBe(422);
    ok(await shop.http.post(`/tenant/referrals/${r.id}/referrer`, { referrerId: right.cardId, reason: 'Cliente avisou' }));
    ok(await visit(shop, invited.cardId));
    expect(await balance(right, pointsId)).toBe(50);
    expect(await balance(referrer, pointsId)).toBe(0);
    expect((await shop.http.post(`/tenant/referrals/${r.id}/referrer`, { referrerId: referrer.cardId, reason: 'tarde' })).body.code).toBe('REFERRAL_CLOSED');
    await expect(api.sql('UPDATE referrals SET referrer_id = $1 WHERE id = $2', [referrer.cardId, r.id])).rejects.toThrow(/immutable/);
    expect(await api.sql(`SELECT 1 FROM audit_logs WHERE action = 'referral.relinked' AND resource_id = $1`, [r.id])).toHaveLength(1);
  });
  it('atendente vê, mas não altera; benefício de outra empresa é recusado', async () => {
    const { shop, code } = await setup('Permissões');
    const other = await setup('Vizinha');
    await api.invited(shop.code, code);
    const [r] = await list(shop);
    const attendant = await api.staff(shop.http, { role: 'attendant', allUnits: true });
    ok(await attendant.http.get('/tenant/referrals'));
    expect((await attendant.http.post(`/tenant/referrals/${r.id}/reject`, { reason: 'teste' })).status).toBe(403);
    expect((await attendant.http.patch('/tenant/referrals/program', { active: false })).status).toBe(403);
    expect((await other.shop.http.post(`/tenant/referrals/${r.id}/reject`, { reason: 'teste' })).status).toBe(404);
    const rules = ok(await shop.http.get('/tenant/referrals/program')).program.rules;
    expect((await shop.http.post('/tenant/referrals/program', { ...rules, referrer: points(other.pointsId, 5) })).status).toBe(422);
    ok(await shop.http.post(`/tenant/referrals/${r.id}/reject`, { reason: 'Cadastro duplicado' }));
    expect(await list(shop)).toMatchObject([{ status: 'rejected', reason: 'Cadastro duplicado' }]);
  });
});
