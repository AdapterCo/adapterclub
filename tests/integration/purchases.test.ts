import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expireDue } from '../../apps/worker/src/jobs.ts';
import { type Api, ok, type Reply, type Shop, startApi } from '../support.ts';

let api: Api;
beforeAll(async () => {
  api = await startApi();
});
afterAll(async () => {
  await api.assertReconciled();
  await api.stop();
});

type Member = Awaited<ReturnType<Api['member']>>;
const open = (s: Shop, m: Member, body: object, key?: string) => s.http.post('/tenant/purchases', { customerId: m.cardId, unitId: s.unitId, ...body }, key);
const confirm = (s: Shop, id: string, body: object = {}, key?: string) => s.http.post(`/tenant/purchases/${id}/confirm`, body, key);
const refund = (s: Shop, id: string, body: object = {}, key?: string) => s.http.post(`/tenant/purchases/${id}/refunds`, { reason: 'Devolução', ...body }, key);
const buy = async (s: Shop, m: Member, body: object) => ok(await confirm(s, ok(await open(s, m, body)).id)).purchase;
const balances = async (m: Member) => ok(await m.http.get(`/me/cards/${m.cardId}`)).balances as any[];
const balance = async (m: Member, id: string) => (await balances(m)).find((b) => b.id === id);
const report = async (s: Shop) => {
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  return ok(await s.http.get(`/tenant/reports/benefits?from=${day}&to=${day}`));
};

/** Pontos e cashback que acumulam entre si. */
async function both(label: string, cashback: object = {}, points: object = {}) {
  const shop = await api.shop(label, { allowStacking: true });
  const pointsId = await api.valueProgram(shop.http, 'points', { allowStacking: true, ...points });
  const cashbackId = await api.valueProgram(shop.http, 'cashback', { allowStacking: true, ...cashback });
  return { shop, pointsId, cashbackId, member: await api.member(shop.code) };
}

describe('emissão', () => {
  it('R$ 100,00 elegíveis geram 100 pontos e R$ 5,00, só depois de confirmar', async () => {
    const { shop, member, pointsId, cashbackId } = await both('Emissão');
    const p = ok(await open(shop, member, { grossCents: 10_000 }));
    expect(p).toMatchObject({ status: 'open', netCents: 10_000 });
    expect(p.earnings.map((e: any) => e.amount)).toEqual([100, 500]);
    expect((await balances(member)).map((b) => b.available)).toEqual([0, 0]);
    const done = ok(await confirm(shop, p.id));
    expect(done.purchase.earnings).toMatchObject([{ programId: pointsId, amount: 100 }, { programId: cashbackId, amount: 500 }]);
    expect(done.stamps).toEqual([]);
    expect((await balances(member)).map((b) => b.available)).toEqual([100, 500]);
    const history = ok(await member.http.get(`/me/cards/${member.cardId}/history`)).items;
    expect(history).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'purchase', quantity: 10_000, measure: 'money' }),
      expect.objectContaining({ label: 'Ganho: Pontos', quantity: 100, measure: 'points' }),
      expect.objectContaining({ label: 'Ganho: Cashback', quantity: 500, measure: 'money' }),
    ]));
  });

  it('sem permissão de acúmulo, só o programa mais antigo emite', async () => {
    const shop = await api.shop('Sem acúmulo');
    await api.valueProgram(shop.http, 'points');
    await api.valueProgram(shop.http, 'cashback');
    const member = await api.member(shop.code);
    const p = ok(await open(shop, member, { grossCents: 10_000 }));
    expect(p.earnings).toMatchObject([{ amount: 100 }, { amount: 0, skipped: 'Não acumula com outro programa.' }]);
    expect(ok(await confirm(shop, p.id)).purchase.earnings).toHaveLength(1);
    // Com visita, o cartão de carimbos é mais antigo e tem preferência.
    const visit = ok(await confirm(shop, ok(await open(shop, member, { grossCents: 10_000, registerVisit: true })).id));
    expect(visit.stamps).toMatchObject([{ stamps: 1, progress: 1 }]);
    expect(visit.purchase.earnings).toEqual([]);
  });

  it('itens não elegíveis ficam fora da base; mínimo e limite diário valem', async () => {
    const { shop, member } = await both('Elegíveis', { minPurchaseCents: 5_000 }, { maxPerDay: 60 });
    const items = [{ name: 'Corte', quantity: 2, unitCents: 2_000 }, { name: 'Cigarro', quantity: 1, unitCents: 6_000, eligible: false }];
    const p = await buy(shop, member, { items });
    expect(p).toMatchObject({ grossCents: 10_000, eligibleCents: 4_000, items: [{ quantity: 2 }, { eligible: false }] });
    expect(p.earnings).toMatchObject([{ type: 'points', amount: 40 }]);
    const second = await buy(shop, member, { grossCents: 10_000 });
    expect(second.earnings).toMatchObject([{ type: 'points', amount: 20 }, { type: 'cashback', amount: 500 }]);
  });

  it('prazo de devolução deixa o crédito pendente até a liberação', async () => {
    const { shop, member, cashbackId } = await both('Pendente', { holdDays: 7 });
    await buy(shop, member, { grossCents: 10_000 });
    expect(await balance(member, cashbackId)).toMatchObject({ available: 0, pending: 500 });
    expect((await open(shop, member, { grossCents: 1_000, cashback: { programId: cashbackId, amountCents: 100 } })).body.code).toBe('INSUFFICIENT_BALANCE');
    await api.sql(`UPDATE benefit_lots SET available_at = now() - interval '1 minute'`);
    expect(await balance(member, cashbackId)).toMatchObject({ available: 500, pending: 0 });
  });
});

describe('uso de cashback', () => {
  it('reserva, cancela, usa em parte e não gera cashback sobre crédito', async () => {
    const { shop, member, pointsId, cashbackId } = await both('Uso');
    await buy(shop, member, { grossCents: 10_000 });
    const use = (amountCents: number, grossCents = 1_000) => open(shop, member, { grossCents, cashback: { programId: cashbackId, amountCents } });
    const p = ok(await use(300));
    expect(p).toMatchObject({ creditCents: 300, netCents: 700 });
    expect(await balance(member, cashbackId)).toMatchObject({ available: 200, reserved: 300 });
    expect((await use(300)).body.code).toBe('INSUFFICIENT_BALANCE');
    ok(await shop.http.post(`/tenant/purchases/${p.id}/cancel`));
    expect(await balance(member, cashbackId)).toMatchObject({ available: 500, reserved: 0 });
    expect((await confirm(shop, p.id)).body.code).toBe('PURCHASE_CLOSED');

    const done = ok(await confirm(shop, ok(await use(300)).id)).purchase;
    expect(done.earnings).toMatchObject([{ amount: 7 }, { amount: 35 }]);
    expect(await balance(member, cashbackId)).toMatchObject({ available: 235 });
    expect(await balance(member, pointsId)).toMatchObject({ available: 107 });
    expect((await use(200, 100)).body.fieldErrors).toHaveProperty(['cashback.amountCents']);
  });

  it('limite da compra, unidade, mínimo e código do cartão', async () => {
    const { shop, member, cashbackId } = await both('Limites', { maxUseBps: 5_000, minRedeem: 100, requireCustomerCode: true });
    await buy(shop, member, { grossCents: 20_000 });
    const use = (amountCents: number) => open(shop, member, { grossCents: 1_000, cashback: { programId: cashbackId, amountCents } });
    expect((await use(501)).status).toBe(422);
    expect((await use(99)).status).toBe(422);
    const p = ok(await use(500));
    expect(p.requiresCode).toBe(true);
    expect((await confirm(shop, p.id)).body.code).toBe('CUSTOMER_CODE_REQUIRED');
    const { code } = ok(await member.http.get(`/me/cards/${member.cardId}/identification`));
    ok(await confirm(shop, p.id, { customerCode: code }));
  });

  it('gasta primeiro o lote que vence antes', async () => {
    const { shop, member, cashbackId } = await both('Lotes');
    await buy(shop, member, { grossCents: 10_000 });
    await buy(shop, member, { grossCents: 10_000 });
    const lots = () => api.sql(`SELECT l.id, l.remaining::int FROM benefit_lots l JOIN loyalty_accounts a ON a.id = l.account_id WHERE a.program_id = $1 AND l.granted = 500 ORDER BY l.id`, [cashbackId]);
    const [, second] = await lots();
    await api.sql(`UPDATE benefit_lots SET expires_at = now() + interval '1 day' WHERE id = $1`, [second!.id]);
    expect((await balance(member, cashbackId)).nextExpiry.amount).toBe(500);
    await buy(shop, member, { grossCents: 600, cashback: { programId: cashbackId, amountCents: 600 } });
    expect((await lots()).map((l) => l.remaining)).toEqual([400, 0]);
  });

  it('compras simultâneas não gastam o mesmo saldo', async () => {
    const { shop, member, cashbackId } = await both('Corrida');
    await buy(shop, member, { grossCents: 10_000 });
    const replies = await Promise.all(Array.from({ length: 8 }, () => open(shop, member, { grossCents: 1_000, cashback: { programId: cashbackId, amountCents: 200 } })));
    expect(replies.filter((r) => r.status < 300)).toHaveLength(2);
    expect(replies.filter((r) => r.body.code === 'INSUFFICIENT_BALANCE')).toHaveLength(6);
    expect(await balance(member, cashbackId)).toMatchObject({ available: 100, reserved: 400 });
  });
});

describe('idempotência', () => {
  it('confirmar ou estornar em paralelo tem efeito único', async () => {
    const { shop, member, pointsId } = await both('Repetição');
    const key = randomUUID();
    const opened = await Promise.all([1, 2, 3].map(() => open(shop, member, { grossCents: 10_000 }, key)));
    const { id } = ok(opened[0]!);
    expect(new Set(opened.map((r) => ok(r).id)).size).toBe(1);
    expect((await open(shop, member, { grossCents: 9_000 }, key)).body.code).toBe('IDEMPOTENCY_CONFLICT');
    const codes = (replies: Reply[]) => replies.map((r) => (r.status < 300 ? 'ok' : r.body.code)).sort();
    expect(codes(await Promise.all([1, 2, 3].map(() => confirm(shop, id))))).toEqual(['PURCHASE_CLOSED', 'PURCHASE_CLOSED', 'ok']);
    expect((await balance(member, pointsId)).available).toBe(100);
    expect(codes(await Promise.all([1, 2, 3].map(() => refund(shop, id))))).toEqual(['PURCHASE_NOT_REFUNDABLE', 'PURCHASE_NOT_REFUNDABLE', 'ok']);
    expect((await balance(member, pointsId)).available).toBe(0);
  });
});

describe('estorno', () => {
  it('parcial devolve na proporção e o total zera sem resto', async () => {
    const { shop, member, pointsId, cashbackId } = await both('Parcial');
    await buy(shop, member, { grossCents: 10_000 });
    const p = await buy(shop, member, { grossCents: 1_000, cashback: { programId: cashbackId, amountCents: 100 } });
    expect(await balance(member, cashbackId)).toMatchObject({ available: 445 });
    const first = ok(await refund(shop, p.id, { amountCents: 333, externalId: 'dev-1' }));
    expect(first).toMatchObject({ amountCents: 333, creditCents: 33, cashCents: 300, reversed: [{ amount: 2, debt: 0 }, { amount: 14, debt: 0 }] });
    expect(first.purchase).toMatchObject({ status: 'partially_refunded', refundableCents: 667 });
    expect((await refund(shop, p.id, { amountCents: 100, externalId: 'dev-1' })).body.code).toBe('REFUND_DUPLICATED');
    expect((await refund(shop, p.id, { amountCents: 668 })).status).toBe(422);
    const rest = ok(await refund(shop, p.id));
    expect(rest).toMatchObject({ amountCents: 667, creditCents: 67, cashCents: 600, purchase: { status: 'refunded', refundableCents: 0 } });
    expect(await balance(member, cashbackId)).toMatchObject({ available: 500, debt: 0 });
    expect(await balance(member, pointsId)).toMatchObject({ available: 100 });
    await api.assertReconciled();
  });

  it('benefício já usado vira débito, quitado por créditos futuros', async () => {
    const { shop, member, cashbackId } = await both('Débito');
    const first = await buy(shop, member, { grossCents: 10_000 });
    await buy(shop, member, { grossCents: 400, cashback: { programId: cashbackId, amountCents: 400 } });
    const r = ok(await refund(shop, first.id));
    expect(r.reversed).toContainEqual(expect.objectContaining({ type: 'cashback', amount: 500, debt: 400 }));
    expect(await balance(member, cashbackId)).toMatchObject({ available: 0, debt: 400 });
    await buy(shop, member, { grossCents: 6_000 });
    expect(await balance(member, cashbackId)).toMatchObject({ available: 0, debt: 100 });
    await buy(shop, member, { grossCents: 4_000 });
    expect(await balance(member, cashbackId)).toMatchObject({ available: 100, debt: 0 });
    await api.assertReconciled();
  });

  it('benefício vencido não é cobrado de novo', async () => {
    const { shop, member, pointsId } = await both('Vencido');
    const p = await buy(shop, member, { grossCents: 10_000 });
    await api.sql(`UPDATE benefit_lots SET available_at = now() - interval '2 days', expires_at = now() - interval '1 second' WHERE purchase_id = $1`, [p.id]);
    expect((await balance(member, pointsId)).available).toBe(0); // job ainda não rodou
    expect((await expireDue(api.db)).balances).toBe(2);
    expect(ok(await refund(shop, p.id)).reversed).toEqual([]);
    expect(await balance(member, pointsId)).toMatchObject({ available: 0, debt: 0 });
  });

  it('desfaz carimbos do cartão aberto e preserva recompensa conquistada', async () => {
    const shop = await api.shop('Carimbo', { target: 2 });
    const member = await api.member(shop.code);
    const visit = () => buy(shop, member, { grossCents: 1_000, registerVisit: true });
    const [a, b, c] = [await visit(), await visit(), await visit()];
    expect(ok(await refund(shop, c.id))).toMatchObject({ stampsReversed: 1, stampsKept: 0 });
    expect(ok(await refund(shop, b.id))).toMatchObject({ stampsReversed: 0, stampsKept: 1 });
    ok(await refund(shop, a.id, { amountCents: 500 }));
    const card = ok(await member.http.get(`/me/cards/${member.cardId}`));
    expect(card.programs[0].progress).toBe(0);
    expect(card.grants).toHaveLength(1);
  });
});

describe('vencimento de reservas', () => {
  it('worker libera compra abandonada; a API também, sem esperar o worker', async () => {
    const { shop, member, cashbackId } = await both('Abandono');
    await buy(shop, member, { grossCents: 10_000 });
    const use = () => open(shop, member, { grossCents: 1_000, cashback: { programId: cashbackId, amountCents: 500 } });
    const p = ok(await use());
    await api.sql(`UPDATE purchases SET expires_at = now() - interval '1 second' WHERE id = $1`, [p.id]);
    expect((await confirm(shop, p.id)).body.code).toBe('RESERVATION_EXPIRED');
    const again = ok(await use());
    await api.sql(`UPDATE purchases SET expires_at = now() - interval '1 second' WHERE id = $1`, [again.id]);
    const runs = await Promise.all([expireDue(api.db), expireDue(api.db)]);
    expect(runs[0].released + runs[1].released).toBe(1);
    expect(await balance(member, cashbackId)).toMatchObject({ available: 500, reserved: 0 });
  });
});

describe('acesso', () => {
  it('unidade, permissão e outra empresa', async () => {
    const { shop, member } = await both('Acesso');
    const other = await api.shop('Outra');
    const p = await buy(shop, member, { grossCents: 1_000 });
    for (const url of [`/tenant/purchases/${p.id}/refunds`, `/tenant/purchases/${p.id}/confirm`, `/tenant/purchases/${p.id}/cancel`]) {
      expect((await other.http.post(url, { reason: 'Invasão' })).status).toBe(404);
    }
    expect((await other.http.get(`/tenant/purchases/${p.id}`)).status).toBe(404);
    expect((await open(other, member, { grossCents: 1_000 })).status).toBe(404);
    const unit = ok(await shop.http.post('/tenant/units', { name: 'Filial' }));
    const attendant = await api.staff(shop.http, { role: 'attendant', unitIds: [unit.id] });
    expect((await attendant.http.post('/tenant/purchases', { customerId: member.cardId, unitId: shop.unitId, grossCents: 100 })).status).toBe(403);
    expect((await attendant.http.get(`/tenant/purchases/${p.id}`)).status).toBe(403);
    expect((await attendant.http.post(`/tenant/purchases/${p.id}/refunds`, { reason: 'Sem permissão' })).status).toBe(403);
    expect(ok(await attendant.http.get('/tenant/purchases')).items).toEqual([]);
  });
});

describe('ajustes e relatórios', () => {
  it('ajusta pontos sem deixar saldo negativo', async () => {
    const { shop, member, pointsId } = await both('Ajuste');
    const adjust = (quantity: number) => shop.http.post('/tenant/loyalty/adjustments', { customerId: member.cardId, unitId: shop.unitId, programId: pointsId, quantity, reason: 'Correção' });
    expect(ok(await adjust(150))).toEqual({ balance: 150, debt: 0 });
    expect(ok(await adjust(-50)).balance).toBe(100);
    expect((await adjust(-101)).body.code).toBe('INSUFFICIENT_BALANCE');
  });

  it('totais batem com as operações e a conciliação não acusa diferença', async () => {
    const { shop, member, cashbackId } = await both('Relatório');
    const p = await buy(shop, member, { grossCents: 10_000, registerVisit: true });
    await buy(shop, member, { grossCents: 5_000, cashback: { programId: cashbackId, amountCents: 200 } });
    ok(await refund(shop, p.id, { amountCents: 5_000 }));
    const r = await report(shop);
    expect(r.programs.find((x: any) => x.type === 'cashback')).toMatchObject({ issued: 740, redeemed: 200, reversed: 250, divergent: 0, balance: { available: 290, debt: 0 } });
    expect(r.programs.find((x: any) => x.type === 'points')).toMatchObject({ issued: 148, reversed: 50, divergent: 0, balance: { available: 98 } });
    expect(r.programs.find((x: any) => x.type === 'stamp')).toMatchObject({ issued: 1, divergent: 0, balance: { available: 1 } });
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    expect(ok(await shop.http.get(`/tenant/reports/overview?from=${day}&to=${day}`)).current).toMatchObject({
      purchases: 2, salesCents: 14_800, refundsCents: 5_000, visits: 1, stampsIssued: 1, activeCustomers: 1, recurringCustomers: 1,
    });
    // Uma divergência plantada precisa aparecer.
    await api.sql(`UPDATE loyalty_accounts SET balance = balance + 1 WHERE program_id = $1`, [cashbackId]);
    expect((await report(shop)).programs.find((x: any) => x.type === 'cashback').divergent).toBe(1);
    await api.sql(`UPDATE loyalty_accounts SET balance = balance - 1 WHERE program_id = $1`, [cashbackId]);
  });
});
