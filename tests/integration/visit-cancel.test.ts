/** Visita registrada por engano, e listas que não fazem uma consulta por item. */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Api, ok, type Shop, startApi } from '../support.ts';

let api: Api;
let shop: Shop;
beforeAll(async () => {
  api = await startApi();
  shop = await api.shop('Engano', { target: 3 });
});
afterAll(async () => {
  await api.assertReconciled();
  await api.stop();
});

const visit = async (customerId: string, s: Shop = shop): Promise<string> => ok(await s.http.post('/tenant/visits', { customerId, unitId: s.unitId })).visitId;
const cancel = (id: string, reason = 'Cliente errado', http = shop.http, key: string = randomUUID()) => http.send('POST', `/tenant/visits/${id}/cancel`, { reason }, { 'Idempotency-Key': key });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const history = async (id: string) => ok(await shop.http.get(`/tenant/customers/${id}/history`)).items as { id: string; label: string; cancellable?: true }[];

describe('cancelar visita', () => {
  it('tira os carimbos, some dos relatórios e do perfil, e o registro fica', async () => {
    const own = await api.shop('Relatório', { target: 5 });
    const m = await api.member(own.code);
    const overview = async () => ok(await own.http.get(`/tenant/reports/overview?from=${today()}&to=${today()}`));
    const first = await visit(m.cardId, own);
    const before = ok(await own.http.get(`/tenant/customers/${m.cardId}`));
    const wrong = await visit(m.cardId, own);
    expect((await overview()).current).toMatchObject({ visits: 2, stampsIssued: 2, recurringCustomers: 1 });
    expect(ok(await cancel(wrong, 'Toque duplo', own.http))).toEqual({ visitId: wrong, stampsReversed: 1, stampsKept: 0 });
    const after = await overview();
    expect(after.current).toMatchObject({ visits: 1, stampsIssued: 1, recurringCustomers: 0, activeCustomers: 1 });
    expect(after.daily.at(-1).visits).toBe(1);
    const performance = ok(await own.http.get(`/tenant/reports/performance?from=${today()}&to=${today()}`));
    expect(performance.current.activities).toBe(1);
    expect(performance.units[0].visits).toBe(1);
    const customer = ok(await own.http.get(`/tenant/customers/${m.cardId}`));
    expect(customer).toMatchObject({ visits: 1, lastActivityAt: before.lastActivityAt, programs: [{ progress: 1 }], metrics: { visits: 1, activities: 1 } });
    ok(await cancel(first, 'Também engano', own.http));
    expect(ok(await own.http.get(`/tenant/customers/${m.cardId}`))).toMatchObject({ visits: 0, lastActivityAt: null });
    expect(await api.sql('SELECT cancel_reason FROM visits WHERE id = ANY($1::uuid[]) ORDER BY id', [[first, wrong]])).toEqual([{ cancel_reason: 'Também engano' }, { cancel_reason: 'Toque duplo' }]);
    expect(await api.sql("SELECT 1 FROM audit_logs WHERE action = 'visit.cancelled' AND resource_id = $1", [wrong])).toHaveLength(1);
  });
  it('o histórico mostra o cancelamento e só oferece cancelar o que ainda vale', async () => {
    const m = await api.member(shop.code);
    const id = await visit(m.cardId);
    expect((await history(m.cardId)).find((h) => h.id === id)).toMatchObject({ label: 'Visita confirmada', cancellable: true });
    ok(await cancel(id));
    const item = (await history(m.cardId)).find((h) => h.id === id)!;
    expect(item.label).toBe('Visita cancelada');
    expect(item.cancellable).toBeUndefined();
    expect(ok(await m.http.get(`/me/cards/${m.cardId}/history`)).items.some((h: { label: string }) => h.label === 'Visita cancelada')).toBe(true);
  });
  it('repetir ou cancelar em paralelo retira uma vez só', async () => {
    const m = await api.member(shop.code);
    await visit(m.cardId);
    const id = await visit(m.cardId);
    const key = randomUUID();
    const [a, b] = await Promise.all([cancel(id, 'Engano', shop.http, key), cancel(id, 'Engano', shop.http, key)]);
    expect([a.status, b.status].filter((s) => s === 200).length).toBeGreaterThan(0);
    expect(ok(await cancel(id, 'Engano', shop.http, key)).stampsReversed).toBe(1);
    expect((await cancel(id, 'Outro motivo', shop.http, key)).status).toBe(409);
    expect((await cancel(id)).body.code).toBe('VISIT_CANCELLED');
    expect(ok(await shop.http.get(`/tenant/customers/${m.cardId}`)).programs[0].progress).toBe(1);
  });
  it('cartão completo e recompensa conquistada ficam', async () => {
    const m = await api.member(shop.code);
    await visit(m.cardId); await visit(m.cardId);
    expect(ok(await cancel(await visit(m.cardId)))).toMatchObject({ stampsReversed: 0, stampsKept: 1 });
    expect(ok(await m.http.get(`/me/cards/${m.cardId}`)).grants).toHaveLength(1);
  });
  it('visita de compra sai com o estorno; motivo, permissão, unidade e empresa são conferidos', async () => {
    const m = await api.member(shop.code);
    const purchase = ok(await shop.http.post('/tenant/purchases', { customerId: m.cardId, unitId: shop.unitId, grossCents: 5_000, registerVisit: true }));
    ok(await shop.http.post(`/tenant/purchases/${purchase.id}/confirm`, {}));
    const [linked] = await api.sql('SELECT id FROM visits WHERE purchase_id = $1', [purchase.id]);
    expect((await cancel(linked.id)).body.code).toBe('VISIT_OF_PURCHASE');
    const id = await visit(m.cardId);
    expect((await cancel(id, '')).body.fieldErrors).toHaveProperty('reason');
    const attendant = await api.staff(shop.http, { role: 'attendant', allUnits: true });
    expect((await cancel(id, 'Engano', attendant.http)).status).toBe(403);
    const unit = ok(await shop.http.post('/tenant/units', { name: 'Outra unidade' }));
    const manager = await api.staff(shop.http, { role: 'manager', unitIds: [unit.id] });
    expect((await cancel(id, 'Engano', manager.http)).status).toBe(403);
    const stranger = await api.owner('Outra empresa');
    expect((await cancel(id, 'Engano', stranger.http)).status).toBe(404);
    expect((await api.sql('SELECT cancelled_at FROM visits WHERE id = $1', [id]))[0].cancelled_at).toBeNull();
  });
  it('indicação qualificada pela visita é revertida, com o motivo certo', async () => {
    const own = await api.shop('Indica', { target: 10 });
    const points = await api.valueProgram(own.http, 'points');
    await api.referralProgram(own.http, { event: 'visit', holdDays: 0, referrer: { kind: 'points', programId: points, amount: 50 }, referred: { kind: 'points', programId: points, amount: 20 } });
    const referrer = await api.member(own.code);
    const friend = await api.invited(own.code, await api.refCode(referrer));
    const id = await visit(friend.cardId, own);
    const balance = async () => ok(await referrer.http.get(`/me/cards/${referrer.cardId}`)).balances[0].available;
    expect(await balance()).toBe(50);
    ok(await cancel(id, 'Não veio', own.http));
    expect(await balance()).toBe(0);
    expect(await api.sql('SELECT status::text, reason FROM referrals WHERE qualifying_event_id = $1', [id])).toEqual([{ status: 'reversed', reason: 'visit_cancelled' }]);
  });
});

describe('listas', () => {
  /** Consultas enviadas ao banco enquanto `run` acontece. */
  async function queries(run: () => Promise<unknown>) {
    const spy = vi.spyOn(pg.Client.prototype, 'query');
    try {
      await run();
      return spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
  }
  it('compras: a mesma quantidade de consultas para 2 ou 12, e cada uma igual ao detalhe', async () => {
    await api.valueProgram(shop.http, 'points');
    const m = await api.member(shop.code);
    const buy = async () => {
      const p = ok(await shop.http.post('/tenant/purchases', { customerId: m.cardId, unitId: shop.unitId, grossCents: 2_000 }));
      ok(await shop.http.post(`/tenant/purchases/${p.id}/confirm`, {}));
    };
    const list = async () => ok(await shop.http.get(`/tenant/purchases?customerId=${m.cardId}`)).items;
    await buy(); await buy();
    const few = await queries(list);
    for (let i = 0; i < 10; i++) await buy();
    expect(few).toBeGreaterThan(0);
    expect(await queries(list)).toBe(few);
    const items = await list();
    expect(items).toHaveLength(12);
    expect(items.map((i: { id: string }) => i.id)).toEqual(items.map((i: { id: string }) => i.id).toSorted().toReversed());
    for (const i of items) expect(i).toEqual(ok(await shop.http.get(`/tenant/purchases/${i.id}`)));
    expect(items[0].earnings).toHaveLength(1);
  });
  it('Meus cartões: um por clube, do mais novo ao mais antigo, com os dados de cada um', async () => {
    const shops = [];
    for (let i = 0; i < 4; i++) shops.push(await api.shop(`Cartões ${i}`, { target: 2 }));
    const c = await api.customer();
    const ids: string[] = [];
    for (const s of shops) ids.push(ok(await c.http.post(`/public/establishments/${s.code}/join`, { name: 'Cliente', acceptTerms: true })).cardId);
    await visit(ids[1]!, shops[1]); await visit(ids[1]!, shops[1]);
    const cards = ok(await c.http.get('/me/cards'));
    expect(cards.map((k: { id: string }) => k.id)).toEqual(ids.toReversed());
    expect(cards.map((k: { establishment: { name: string } }) => k.establishment.name)).toEqual(shops.map((_, i) => `Loja Cartões ${i}`).toReversed());
    expect(cards.map((k: { availableRewards: number }) => k.availableRewards)).toEqual([0, 0, 1, 0]);
  });
});
