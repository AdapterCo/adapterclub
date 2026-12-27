import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Api, ok, type Shop, startApi } from '../support.ts';

let api: Api;
beforeAll(async () => {
  api = await startApi();
});
afterAll(async () => {
  // Contadores de uso iguais aos usos vivos, em campanhas e códigos.
  expect(await api.sql(`
    SELECT c.id FROM coupon_campaigns c WHERE uses <> (SELECT count(*) FROM coupon_usages u WHERE u.campaign_id = c.id AND u.status IN ('reserved', 'confirmed'))
    UNION ALL SELECT c.id FROM coupons c WHERE uses <> (SELECT count(*) FROM coupon_usages u WHERE u.coupon_id = c.id AND u.status IN ('reserved', 'confirmed'))`)).toEqual([]);
  await api.assertReconciled();
  await api.stop();
});

type Member = Awaited<ReturnType<Api['member']>>;
const open = (s: Shop, m: Member, couponCode: string, extra: object = {}) =>
  s.http.post('/tenant/purchases', { customerId: m.cardId, unitId: s.unitId, grossCents: 10_000, couponCode, ...extra });
const confirm = (s: Shop, id: string) => s.http.post(`/tenant/purchases/${id}/confirm`);

describe('desconto', () => {
  it('aplica no servidor, guarda a regra usada e soma no relatório', async () => {
    const shop = await api.shop('Desconto');
    const points = await api.valueProgram(shop.http, 'points');
    const member = await api.member(shop.code);
    const coupon = await api.coupon(shop.http, { value: 1_000 });
    const p = ok(await open(shop, member, coupon.code.toLowerCase()));
    expect(p).toMatchObject({ discountCents: 1_000, netCents: 9_000, earnings: [{ programId: points, amount: 90 }], coupon: { description: '10% de desconto' } });
    // Editar a campanha não muda o que já foi reservado.
    const { rules, name } = ok(await shop.http.get('/tenant/coupons'))[0];
    ok(await shop.http.patch(`/tenant/coupons/${coupon.id}`, { name, rules: { ...rules, value: 5_000 }, startsOn: null, endsOn: null, maxUses: null }));
    expect(ok(await confirm(shop, p.id)).purchase).toMatchObject({ discountCents: 1_000, coupon: { description: '10% de desconto' } });
    expect(ok(await shop.http.get('/tenant/coupons'))[0]).toMatchObject({ uses: 1, confirmed: 1, discountCents: 1_000, version: 2 });
  });

  it('combinação com cashback e emissão seguem a regra do cupom', async () => {
    const shop = await api.shop('Combina');
    const cashback = await api.valueProgram(shop.http, 'cashback');
    const member = await api.member(shop.code);
    ok(await confirm(shop, ok(await shop.http.post('/tenant/purchases', { customerId: member.cardId, unitId: shop.unitId, grossCents: 10_000 })).id));
    const use = { cashback: { programId: cashback, amountCents: 500 } };
    const closed = await api.coupon(shop.http, { earnsBenefits: false });
    expect((await open(shop, member, closed.code, use)).body.code).toBe('COUPON_NOT_COMBINABLE');
    expect(ok(await confirm(shop, ok(await open(shop, member, closed.code)).id)).purchase.earnings).toEqual([]);
    const both = await api.coupon(shop.http, { kind: 'discount_fixed', value: 9_800, allowCashback: true });
    expect((await open(shop, member, both.code, use)).body.fieldErrors).toEqual({ 'cashback.amountCents': 'Nesta compra, use até R$ 2,00' });
    expect(ok(await open(shop, member, both.code, { cashback: { programId: cashback, amountCents: 200 } })).netCents).toBe(0);
  });

  it('cupom de produto vale sem compra', async () => {
    const shop = await api.shop('Brinde');
    const member = await api.member(shop.code);
    const gift = await api.coupon(shop.http, { kind: 'product', value: null, item: 'Café coado' });
    const p = ok(await open(shop, member, gift.code, { grossCents: 0 }));
    expect(p).toMatchObject({ netCents: 0, coupon: { description: 'Café coado' } });
    ok(await confirm(shop, p.id));
    expect((await open(shop, member, gift.code)).body.code).toBe('COUPON_CUSTOMER_LIMIT');
    ok(await shop.http.post(`/tenant/purchases/${p.id}/refunds`, { reason: 'Não retirou' }));
    ok(await open(shop, member, gift.code));
  });
});

describe('limites', () => {
  it('código individual não é usado duas vezes, nem em paralelo', async () => {
    const shop = await api.shop('Único');
    const [a, b] = [await api.member(shop.code), await api.member(shop.code)];
    const campaign = await api.coupon(shop.http, {}, { mode: 'individual' });
    const { codes: [code] } = ok(await shop.http.post(`/tenant/coupons/${campaign.id}/codes`, { quantity: 1 }));
    const replies = await Promise.all([a, b, a, b, a, b].map((m) => open(shop, m, code)));
    const winners = replies.filter((r) => r.status < 300);
    expect(winners).toHaveLength(1);
    expect(replies.filter((r) => r.status === 409)).toHaveLength(5);
    const confirms = await Promise.all([1, 2, 3].map(() => confirm(shop, winners[0]!.body.id)));
    expect(confirms.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await open(shop, a, code)).body.code).toBe('COUPON_EXHAUSTED');
  });

  it('limite global sob disputa; cancelar devolve o uso', async () => {
    const shop = await api.shop('Global');
    const members = await Promise.all(Array.from({ length: 6 }, () => api.member(shop.code)));
    const coupon = await api.coupon(shop.http, {}, { maxUses: 2 });
    const replies = await Promise.all(members.map((m) => open(shop, m, coupon.code)));
    const won = replies.filter((r) => r.status < 300);
    expect(won).toHaveLength(2);
    ok(await shop.http.post(`/tenant/purchases/${won[0]!.body.id}/cancel`));
    const loser = members[replies.findIndex((r) => r.status >= 300)]!;
    ok(await open(shop, loser, coupon.code));
    expect((await shop.http.patch(`/tenant/coupons/${coupon.id}`, { name: 'Menor', rules: ok(await shop.http.get('/tenant/coupons'))[0].rules, startsOn: null, endsOn: null, maxUses: 1 })).status).toBe(422);
  });

  it('mínimo, vigência, pausa e código de outro cliente ou empresa', async () => {
    const shop = await api.shop('Regras');
    const other = await api.shop('Regras B');
    const [a, b] = [await api.member(shop.code), await api.member(shop.code)];
    const code = async (r: Promise<{ body: any }>) => (await r).body.code;
    const minimum = await api.coupon(shop.http, { minPurchaseCents: 10_001 });
    expect(await code(open(shop, a, minimum.code))).toBe('COUPON_MIN_PURCHASE');
    const past = await api.coupon(shop.http, {}, { startsOn: '2020-01-01', endsOn: '2020-01-31' });
    const future = await api.coupon(shop.http, {}, { startsOn: '2090-01-01' });
    const personal = await api.coupon(shop.http, {}, { mode: 'individual' });
    const { codes } = ok(await shop.http.post(`/tenant/coupons/${personal.id}/codes`, { customerId: a.cardId }));
    const foreign = await api.coupon(other.http);
    for (const c of [past.code, future.code, codes[0], foreign.code, 'NAOEXISTE']) expect(await code(open(shop, b, c))).toBe('COUPON_INVALID');
    ok(await shop.http.patch(`/tenant/coupons/${minimum.id}/status`, { status: 'paused' }));
    expect(await code(open(shop, a, minimum.code, { grossCents: 20_000 }))).toBe('COUPON_INVALID');
    expect((await other.http.patch(`/tenant/coupons/${minimum.id}/status`, { status: 'active' })).status).toBe(404);
    expect(ok(await other.http.get(`/tenant/coupons/${personal.id}/codes`)).items).toEqual([]);
    const statuses = ok(await shop.http.get('/tenant/coupons')).map((c: any) => c.status);
    expect(statuses).toEqual(expect.arrayContaining(['expired', 'scheduled', 'paused', 'active']));

    // O cliente vê o cupom emitido para ele; o outro cliente, não.
    const coupons = async (m: Member) => ok(await m.http.get(`/me/cards/${m.cardId}`)).coupons.map((c: any) => c.code);
    expect(await coupons(a)).toEqual([codes[0]]);
    expect(await coupons(b)).toEqual([]);
    ok(await open(shop, a, codes[0]));
    expect(await coupons(a)).toEqual([]);
  });

  it('atendente não cria campanha e código repetido é recusado', async () => {
    const shop = await api.shop('Permissão');
    const attendant = await api.staff(shop.http, { role: 'attendant', allUnits: true });
    const coupon = await api.coupon(shop.http);
    const { rules } = ok(await shop.http.get('/tenant/coupons'))[0];
    const body = { name: 'Cópia', mode: 'public', code: coupon.code, rules, startsOn: null, endsOn: null, maxUses: null };
    expect((await attendant.http.post('/tenant/coupons', body)).status).toBe(403);
    expect((await shop.http.post('/tenant/coupons', body)).body.fieldErrors).toHaveProperty('code');
    expect(ok(await shop.http.get('/tenant/coupons'))).toHaveLength(1);
  });
});
