/** Corrigir uma venda no mesmo dia não pode custar o benefício do cliente, nem render duas vezes. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Api, ok, type Shop, startApi } from '../support.ts';

let api: Api;
beforeAll(async () => {
  api = await startApi();
});
afterAll(async () => {
  await api.assertReconciled();
  await api.stop();
});

const buy = async (s: Shop, customerId: string, registerVisit = true) => {
  const { id } = ok(await s.http.post('/tenant/purchases', { customerId, unitId: s.unitId, grossCents: 10_000, registerVisit }));
  return ok(await s.http.post(`/tenant/purchases/${id}/confirm`));
};
const refund = async (s: Shop, id: string, amountCents?: number) => ok(await s.http.post(`/tenant/purchases/${id}/refunds`, { reason: 'Valor digitado errado', ...(amountCents && { amountCents }) }));

describe('limites depois do estorno', () => {
  it('devolve o limite diário e o intervalo entre carimbos', async () => {
    for (const rules of [{ maxStampsPerDay: 1 }, { minIntervalMinutes: 60, maxStampsPerDay: null }]) {
      const s = await api.shop('Correção', rules);
      const { cardId } = await api.member(s.code);
      const wrong = await buy(s, cardId);
      expect(wrong.stamps).toMatchObject([{ stamps: 1 }]);
      expect((await buy(s, cardId)).stamps).toMatchObject([{ stamps: 0, skipped: expect.any(String) }]);
      await refund(s, wrong.purchase.id);
      expect((await buy(s, cardId)).stamps).toMatchObject([{ stamps: 1, progress: 1 }]);
      // O limite volta a valer: o estorno devolve uma vez só.
      expect((await buy(s, cardId)).stamps).toMatchObject([{ stamps: 0 }]);
    }
  });
  it('recompensa já conquistada continua ocupando o limite', async () => {
    const s = await api.shop('Conquistada', { target: 2, stampsPerVisit: 2, maxStampsPerDay: 2 });
    const { cardId } = await api.member(s.code);
    const done = await buy(s, cardId);
    expect(done.stamps).toMatchObject([{ stamps: 2, rewardsEarned: 1 }]);
    expect(await refund(s, done.purchase.id)).toMatchObject({ stampsReversed: 0, stampsKept: 2 });
    expect((await buy(s, cardId)).stamps).toMatchObject([{ stamps: 0, rewardsEarned: 0 }]);
  });
  it('pontos estornados, no todo ou em parte, liberam só o que voltou', async () => {
    const s = await api.shop('Pontos');
    await api.valueProgram(s.http, 'points', { maxPerDay: 100 });
    const { cardId } = await api.member(s.code);
    const earned = (r: any) => r.purchase.earnings[0].amount as number;
    const first = await buy(s, cardId, false);
    expect(earned(first)).toBe(100);
    await refund(s, first.purchase.id, 4_000);
    expect(earned(await buy(s, cardId, false))).toBe(40);
    await refund(s, first.purchase.id);
    expect(earned(await buy(s, cardId, false))).toBe(60);
  });
});
