import { afterAll, beforeAll, expect, it } from 'vitest';
import { type Api, ok, type Shop, startApi } from '../support.ts';

let api: Api;
beforeAll(async () => { api = await startApi(); });
afterAll(async () => {
  await api.assertReconciled();
  await api.stop();
});

const day = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const item = async (s: Shop, name: string, priceCents: number, extra: object = {}) => ok(await s.http.post('/tenant/catalog-items', { kind: 'service', name, priceCents, ...extra }));
const line = (i: any, quantity = 1, unitCents = i.priceCents) => ({ catalogItemId: i.id, name: i.name, quantity, unitCents });
const open = (s: Shop, customerId: string, body: object) => s.http.post('/tenant/purchases', { customerId, unitId: s.unitId, ...body });
const buy = async (s: Shop, customerId: string, body: object) => ok(await s.http.post(`/tenant/purchases/${ok(await open(s, customerId, body)).id}/confirm`, {}));
const report = async (s: Shop, extra = '', http = s.http) => ok(await http.get(`/tenant/reports/items?from=${day()}&to=${day()}${extra}`));

it('itens somam o total, dão o carimbo junto e aparecem no histórico e na exportação', async () => {
  const shop = await api.shop('Itens');
  const member = await api.member(shop.code);
  const cut = await item(shop, 'Corte', 4_000);
  const beard = await item(shop, 'Barba', 2_500);
  const { purchase, stamps } = await buy(shop, member.cardId, { registerVisit: true, items: [line(cut), line(beard, 2)] });
  expect(purchase).toMatchObject({ grossCents: 9_000, netCents: 9_000, items: [{ name: 'Corte', quantity: 1 }, { name: 'Barba', quantity: 2 }] });
  expect(stamps).toMatchObject([{ stamps: 1 }]);
  for (const [http, path] of [[shop.http, `/tenant/customers/${member.cardId}/history`], [member.http, `/me/cards/${member.cardId}/history`]] as const) {
    expect(ok(await http.get(path)).items.map((h: any) => h.label)).toContain('Compra confirmada: Corte, Barba x2');
  }
  const { id } = ok(await shop.http.post('/tenant/exports', { kind: 'purchases', from: day(), to: day() }));
  await expect.poll(async () => ok(await shop.http.get('/tenant/exports')).find((j: any) => j.id === id).status, { timeout: 10_000 }).toBe('ready');
  const file = await api.sql('SELECT content FROM export_jobs WHERE id = $1', [id]);
  expect(Buffer.from(file[0]!.content).toString()).toContain('1 x Corte; 2 x Barba');
});

it('nome e elegibilidade vêm do cadastro; o preço mudado fica na auditoria', async () => {
  const shop = await api.shop('Preço');
  const member = await api.member(shop.code);
  const cut = await item(shop, 'Corte', 4_000);
  const gift = await item(shop, 'Vale-presente', 5_000, { kind: 'product', eligible: false });
  const points = await api.valueProgram(shop.http, 'points');
  const p = ok(await open(shop, member.cardId, { items: [{ ...line(cut, 1, 3_000), name: 'Falso' }, { ...line(gift), eligible: true }] }));
  expect(p.items).toMatchObject([{ name: 'Corte', unitCents: 3_000, eligible: true }, { name: 'Vale-presente', eligible: false }]);
  expect(p.earnings).toMatchObject([{ programId: points, amount: 30 }]);
  const [log] = await api.sql("SELECT data FROM audit_logs WHERE action = 'purchase.opened' AND resource_id = $1", [p.id]);
  expect(log!.data.repriced).toEqual([{ item: cut.id, fromCents: 4_000, toCents: 3_000 }]);
  // Mudar o cadastro não muda o que já foi vendido.
  ok(await shop.http.patch(`/tenant/catalog-items/${cut.id}`, { kind: 'service', name: 'Corte clássico', priceCents: 6_000 }));
  expect(ok(await shop.http.get(`/tenant/purchases?customerId=${member.cardId}`)).items[0].items[0]).toMatchObject({ name: 'Corte', unitCents: 3_000 });
});

it('recusa item de outra empresa, fora da lista, repetido, sem permissão e total zero', async () => {
  const [a, b] = [await api.shop('Lista A'), await api.shop('Lista B')];
  const member = await api.member(a.code);
  const [mine, theirs] = [await item(a, 'Corte', 4_000), await item(b, 'Corte', 4_000)];
  expect((await open(a, member.cardId, { items: [line(theirs)] })).status).toBe(422);
  expect((await a.http.patch(`/tenant/catalog-items/${theirs.id}`, { kind: 'service', name: 'Outro', priceCents: 1 })).status).toBe(404);
  expect((await a.http.patch(`/tenant/catalog-items/${theirs.id}/status`, { status: 'inactive' })).status).toBe(404);
  expect(ok(await a.http.get('/tenant/catalog-items')).map((i: any) => i.id)).toEqual([mine.id]);
  expect((await a.http.post('/tenant/catalog-items', { kind: 'product', name: 'CORTE', priceCents: 1 })).status).toBe(422);
  expect((await open(a, member.cardId, { items: [line(mine, 1, 0)] })).status).toBe(422);
  const { http } = await api.staff(a.http, { role: 'attendant', unitIds: [a.unitId] });
  expect(ok(await http.get('/tenant/catalog-items'))).toHaveLength(1);
  expect((await http.post('/tenant/catalog-items', { kind: 'service', name: 'Barba', priceCents: 1 })).status).toBe(403);
  ok(await a.http.patch(`/tenant/catalog-items/${mine.id}/status`, { status: 'inactive' }));
  expect((await open(a, member.cardId, { items: [line(mine)] })).status).toBe(422);
  // Dois cadastros ao mesmo tempo com o mesmo nome: só um entra.
  const twins = await Promise.all([1, 2].map(() => a.http.post('/tenant/catalog-items', { kind: 'service', name: 'Barba', priceCents: 2_500 })));
  expect(twins.map((r) => r.status).sort()).toEqual([201, 422]);
});

it('relatório junta por nome, separa compras sem item e respeita estorno e unidade', async () => {
  const shop = await api.shop('Relatório');
  const [one, two] = [await api.member(shop.code), await api.member(shop.code)];
  const cut = await item(shop, 'Corte', 4_000);
  await buy(shop, one.cardId, { items: [line(cut, 2)] });
  // Veio sem vínculo com a lista, como de um PDV.
  const partial = await buy(shop, two.cardId, { items: [{ name: 'corte', quantity: 1, unitCents: 3_500 }, { name: 'Pomada', quantity: 1, unitCents: 1_000 }] });
  const gone = await buy(shop, one.cardId, { items: [line(cut)] });
  await buy(shop, one.cardId, { grossCents: 1_500 });
  ok(await open(shop, one.cardId, { items: [line(cut)] })); // Não confirmada: fica fora.
  ok(await shop.http.post(`/tenant/purchases/${gone.purchase.id}/refunds`, { reason: 'Devolução' }));
  ok(await shop.http.post(`/tenant/purchases/${partial.purchase.id}/refunds`, { reason: 'Devolução', amountCents: 500 }));
  expect(await report(shop)).toEqual({
    items: [
      { name: 'Corte', kind: 'service', quantity: 3, purchases: 2, customers: 2, grossCents: 11_500 },
      { name: 'Pomada', kind: null, quantity: 1, purchases: 1, customers: 1, grossCents: 1_000 },
    ],
    unitemized: { purchases: 1, grossCents: 1_500 }, partialRefunds: 1,
  });
  const second = ok(await shop.http.post('/tenant/units', { name: 'Bairro' }));
  expect((await report(shop, `&unitId=${second.id}`)).items).toEqual([]);
  const { http } = await api.staff(shop.http, { role: 'manager', unitIds: [second.id] });
  expect((await report(shop, '', http)).items).toEqual([]);
  expect((await http.get(`/tenant/reports/items?from=${day()}&to=${day()}&unitId=${shop.unitId}`)).status).toBe(403);
  const attendant = await api.staff(shop.http, { role: 'attendant', unitIds: [shop.unitId] });
  expect((await attendant.http.get(`/tenant/reports/items?from=${day()}&to=${day()}`)).status).toBe(403);
});
