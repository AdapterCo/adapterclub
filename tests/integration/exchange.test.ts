import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expireDue } from '../../apps/worker/src/jobs.ts';
import { type Api, ok, type Shop, startApi } from '../support.ts';

let api: Api;
beforeAll(async () => {
  api = await startApi();
});
afterAll(async () => {
  await api.assertReconciled();
  await api.stop();
});

type Member = Awaited<ReturnType<Api['member']>>;
const exchange = (s: Shop, m: Member, rewardId: string) => s.http.post('/tenant/redemptions/exchange', { customerId: m.cardId, rewardId, unitId: s.unitId });
const card = async (m: Member) => ok(await m.http.get(`/me/cards/${m.cardId}`));
const stock = async (s: Shop, id: string) => ok(await s.http.get('/tenant/rewards')).find((r: any) => r.id === id).stock;

async function setup(label: string, reward: object = {}, points = 100, rules: object = {}) {
  const shop = await api.shop(label);
  const programId = await api.valueProgram(shop.http, 'points', rules);
  const { id: rewardId } = ok(await shop.http.post('/tenant/rewards', { kind: 'product', name: 'Pomada', pointsProgramId: programId, pointsCost: 40, ...reward }));
  const join = async () => {
    const m = await api.member(shop.code);
    ok(await shop.http.post('/tenant/loyalty/adjustments', { customerId: m.cardId, unitId: shop.unitId, programId, quantity: points, reason: 'Saldo inicial' }));
    return m;
  };
  return { shop, programId, rewardId: rewardId as string, join, member: await join() };
}

describe('troca por pontos', () => {
  it('reserva, confirma e cobra uma vez; cancelar devolve pontos e estoque', async () => {
    const { shop, rewardId, member } = await setup('Troca', { stock: 5 });
    const first = ok(await exchange(shop, member, rewardId));
    expect((await card(member)).balances[0]).toMatchObject({ available: 60, reserved: 40 });
    expect(await stock(shop, rewardId)).toBe(4);
    ok(await shop.http.post(`/tenant/redemptions/${first.id}/cancel`));
    expect(await card(member)).toMatchObject({ balances: [{ available: 100, reserved: 0 }], grants: [] });
    expect(await stock(shop, rewardId)).toBe(5);

    const { id } = ok(await exchange(shop, member, rewardId));
    const replies = await Promise.all([1, 2, 3].map(() => shop.http.post(`/tenant/redemptions/${id}/confirm`)));
    expect(replies.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await card(member)).toMatchObject({ balances: [{ available: 60, reserved: 0 }], grants: [{ rewardName: 'Pomada', status: 'redeemed' }] });
    expect(await stock(shop, rewardId)).toBe(4);
  });

  it('saldo e estoque nunca ficam negativos sob disputa', async () => {
    const { shop, rewardId, member } = await setup('Disputa');
    const mine = await Promise.all(Array.from({ length: 6 }, () => exchange(shop, member, rewardId)));
    expect(mine.filter((r) => r.status < 300)).toHaveLength(2);

    const last = await setup('Último', { stock: 1 });
    const members = [last.member, await last.join(), await last.join(), await last.join()];
    const replies = await Promise.all(members.map((m) => exchange(last.shop, m, last.rewardId)));
    expect(replies.filter((r) => r.status < 300)).toHaveLength(1);
    expect(replies.filter((r) => r.body.code === 'OUT_OF_STOCK')).toHaveLength(3);
    expect(await stock(last.shop, last.rewardId)).toBe(0);
  });

  it('limite por cliente, mínimo, unidade, programa pausado e recompensa sem troca', async () => {
    const { shop, rewardId, member, programId } = await setup('Regras', { perCustomerLimit: 1 });
    ok(await exchange(shop, member, rewardId));
    expect((await exchange(shop, member, rewardId)).body.code).toBe('REWARD_CUSTOMER_LIMIT');
    expect((await card(member)).catalog[0]).toMatchObject({ limitReached: true });
    expect((await exchange(shop, member, shop.rewardId)).body.code).toBe('REWARD_UNAVAILABLE');
    const unit = ok(await shop.http.post('/tenant/units', { name: 'Filial' }));
    const { id: branch } = ok(await shop.http.post('/tenant/rewards', { kind: 'product', name: 'Só filial', pointsProgramId: programId, pointsCost: 10, units: [unit.id] }));
    expect((await exchange(shop, member, branch)).body.code).toBe('UNIT_NOT_ELIGIBLE');
    ok(await shop.http.patch(`/tenant/programs/${programId}/status`, { status: 'paused' }));
    expect((await exchange(shop, member, branch)).body.code).toBe('REWARD_UNAVAILABLE');
    expect((await card(member)).balances[0]).toMatchObject({ live: false, available: 60 });

    const strict = await setup('Mínimo', {}, 100, { minRedeem: 50 });
    expect((await exchange(strict.shop, strict.member, strict.rewardId)).body.code).toBe('BELOW_MINIMUM');
  });

  it('worker libera troca abandonada e só então vence o lote', async () => {
    const { shop, rewardId, member } = await setup('Abandono', { stock: 1 });
    ok(await exchange(shop, member, rewardId));
    await api.sql(`UPDATE redemptions SET expires_at = now() - interval '1 second' WHERE status = 'reserved' AND tenant_id = $1`, [shop.tenantId]);
    await api.sql(`UPDATE benefit_lots SET available_at = now() - interval '2 days', expires_at = now() - interval '1 second' WHERE tenant_id = $1`, [shop.tenantId]);
    expect(await expireDue(api.db)).toMatchObject({ released: 1 });
    expect(await card(member)).toMatchObject({ balances: [{ available: 0, reserved: 0 }], grants: [] });
    expect(await stock(shop, rewardId)).toBe(1);
    expect(await expireDue(api.db)).toMatchObject({ released: 0, balances: 0 });
    await api.assertReconciled();
  });

  it('cliente de outra empresa não troca e editar sem estoque não mexe nele', async () => {
    const { shop, rewardId, member, programId } = await setup('Isolada', { stock: 3 });
    const other = await api.shop('Vizinha');
    expect((await exchange(other, member, rewardId)).status).toBe(404);
    expect((await exchange(other, await api.member(other.code), rewardId)).status).toBe(404);
    expect((await other.http.post('/tenant/rewards', { kind: 'product', name: 'Cópia', pointsProgramId: programId, pointsCost: 1 })).status).toBe(422);
    ok(await shop.http.patch(`/tenant/rewards/${rewardId}`, { kind: 'product', name: 'Pomada nova', pointsProgramId: programId, pointsCost: 40 }));
    expect(await stock(shop, rewardId)).toBe(3);
  });

  it('imagem é regravada e aparece no catálogo do cliente', async () => {
    const { shop, rewardId, member } = await setup('Imagem');
    const form = new FormData();
    form.set('image', new Blob([new Uint8Array(await sharp({ create: { width: 200, height: 200, channels: 3, background: '#884422' } }).png().toBuffer())], { type: 'image/png' }), 'foto.png');
    ok(await shop.http.send('POST', `/tenant/rewards/${rewardId}/image`, form));
    expect((await card(member)).catalog[0].imageUrl).toMatch(/\/v1\/files\/[0-9a-f-]{36}\.webp$/);
  });
});
