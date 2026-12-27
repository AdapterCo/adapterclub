import { randomUUID } from 'node:crypto';
import { DEFAULT_STAMP_RULES } from '@club/contracts';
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

const visit = (s: Shop, customerId: string, key?: string) => s.http.post('/tenant/visits', { customerId, unitId: s.unitId }, key);
const card = async (m: { http: any; cardId: string }) => ok(await m.http.get(`/me/cards/${m.cardId}`));

describe('ciclo de carimbos', () => {
  it('cinco visitas concedem uma recompensa e o próximo cartão começa do zero', async () => {
    const shop = await api.shop('Cinco');
    const member = await api.member(shop.code);
    for (let i = 1; i <= 4; i++) {
      const r = ok(await visit(shop, member.cardId));
      expect(r.programs[0]).toMatchObject({ stamps: 1, progress: i, target: 5, rewardsEarned: 0 });
    }
    expect(ok(await visit(shop, member.cardId)).programs[0]).toMatchObject({ stamps: 1, progress: 0, rewardsEarned: 1 });
    expect((await card(member)).grants).toHaveLength(1);
    expect(ok(await visit(shop, member.cardId)).programs[0]).toMatchObject({ progress: 1, rewardsEarned: 0 });
    const c = await card(member);
    expect(c.programs[0]).toMatchObject({ progress: 1, cycleNumber: 2 });
    expect(c.grants).toHaveLength(1);
  });

  it('retry e cliques paralelos com a mesma chave registram uma visita só', async () => {
    const shop = await api.shop('Retry');
    const member = await api.member(shop.code);
    const key = randomUUID();
    const replies = await Promise.all(Array.from({ length: 6 }, () => visit(shop, member.cardId, key)));
    expect(new Set(replies.map((r) => ok(r).visitId)).size).toBe(1);
    expect(ok(await shop.http.get(`/tenant/customers/${member.cardId}`)).visits).toBe(1);
    const other = await api.member(shop.code);
    expect((await visit(shop, other.cardId, key)).body.code).toBe('IDEMPOTENCY_CONFLICT');
    expect((await shop.http.send('POST', '/tenant/visits', { customerId: member.cardId, unitId: shop.unitId })).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  it('visitas concorrentes distintas não perdem carimbos', async () => {
    const shop = await api.shop('Concorrente');
    const member = await api.member(shop.code);
    const replies = await Promise.all(Array.from({ length: 12 }, () => visit(shop, member.cardId)));
    replies.forEach(ok);
    const c = await card(member);
    expect(c.grants).toHaveLength(2);
    expect(c.programs[0]).toMatchObject({ progress: 2, cycleNumber: 3 });
    await api.assertReconciled();
  });

  it('excedente passa para o próximo cartão ou é descartado, conforme a regra', async () => {
    for (const [excess, progress] of [['carry', 1], ['discard', 0]] as const) {
      const shop = await api.shop(`Excedente ${excess}`, { target: 3, stampsPerVisit: 2, excess });
      const member = await api.member(shop.code);
      ok(await visit(shop, member.cardId));
      expect(ok(await visit(shop, member.cardId)).programs[0]).toMatchObject({ progress, rewardsEarned: 1, stamps: excess === 'carry' ? 2 : 1 });
    }
  });

  it('programa não repetível para depois de completo', async () => {
    const shop = await api.shop('Uma vez', { target: 2, repeatable: false });
    const member = await api.member(shop.code);
    ok(await visit(shop, member.cardId));
    ok(await visit(shop, member.cardId));
    const r = ok(await visit(shop, member.cardId)).programs[0];
    expect(r).toMatchObject({ stamps: 0, rewardsEarned: 0 });
    expect(r.skipped).toMatch(/não se repete/);
  });

  it('intervalo mínimo e limite diário: a visita conta, o carimbo não', async () => {
    const interval = await api.shop('Intervalo', { minIntervalMinutes: 60 });
    const m1 = await api.member(interval.code);
    ok(await visit(interval, m1.cardId));
    const r = ok(await visit(interval, m1.cardId)).programs[0];
    expect(r).toMatchObject({ stamps: 0, progress: 1 });
    expect(r.skipped).toMatch(/intervalo mínimo/);
    expect(ok(await interval.http.get(`/tenant/customers/${m1.cardId}`)).visits).toBe(2);

    const daily = await api.shop('Diario', { maxStampsPerDay: 3, stampsPerVisit: 2 });
    const m2 = await api.member(daily.code);
    expect(ok(await visit(daily, m2.cardId)).programs[0].stamps).toBe(2);
    expect(ok(await visit(daily, m2.cardId)).programs[0].stamps).toBe(1);
    expect(ok(await visit(daily, m2.cardId)).programs[0].skipped).toMatch(/Limite/);
  });

  it('dois programas: sem emissão duplicada por padrão, acumula quando ambos permitem', async () => {
    const single = await api.shop('Um so');
    await api.program(single.http, {}, 'Segundo');
    const m1 = await api.member(single.code);
    expect(ok(await visit(single, m1.cardId)).programs).toHaveLength(1);

    const both = await api.shop('Ambos', { allowStacking: true });
    await api.program(both.http, { allowStacking: true }, 'Segundo');
    const m2 = await api.member(both.code);
    expect(ok(await visit(both, m2.cardId)).programs.map((p: any) => p.stamps)).toEqual([1, 1]);
  });

  it('programa restrito a unidades não emite nas demais', async () => {
    const shop = await api.shop('Unidades');
    const north = ok(await shop.http.post('/tenant/units', { name: 'Norte' }));
    const input = { type: 'stamp', name: 'Só norte', rewardId: shop.rewardId, rules: { ...DEFAULT_STAMP_RULES, target: 5, minIntervalMinutes: 0, accrualUnits: [north.id] } };
    ok(await shop.http.patch(`/tenant/programs/${shop.programId}`, input));
    ok(await shop.http.post(`/tenant/programs/${shop.programId}/publish`));
    const member = await api.member(shop.code);
    expect(ok(await visit(shop, member.cardId)).programs).toEqual([]);
    expect(ok(await shop.http.post('/tenant/visits', { customerId: member.cardId, unitId: north.id })).programs[0].stamps).toBe(1);
  });
});

describe('versões e validade', () => {
  it('nova regra e edição do catálogo não mudam cartão aberto nem recompensa conquistada', async () => {
    const shop = await api.shop('Versoes', { target: 3 });
    const member = await api.member(shop.code);
    ok(await visit(shop, member.cardId));
    ok(await shop.http.patch(`/tenant/rewards/${shop.rewardId}`, { kind: 'product', name: 'Outra coisa' }));
    const rules = { ...DEFAULT_STAMP_RULES, target: 8, minIntervalMinutes: 0 };
    ok(await shop.http.patch(`/tenant/programs/${shop.programId}`, { type: 'stamp', name: 'Novo', rewardId: shop.rewardId, rules }));
    expect((await card(member)).programs[0].target).toBe(3); // rascunho ainda não vale
    ok(await shop.http.post(`/tenant/programs/${shop.programId}/publish`));
    ok(await visit(shop, member.cardId));
    expect(ok(await visit(shop, member.cardId)).programs[0].rewardsEarned).toBe(1);
    const c = await card(member);
    expect(c.grants[0].rewardName).toBe('Corte grátis');
    expect(c.programs[0]).toMatchObject({ target: 8, reward: { name: 'Outra coisa' } });
    await expect(api.sql(`UPDATE program_versions SET rules = '{}' WHERE program_id = $1 AND version = 1`, [shop.programId])).rejects.toThrow(/immutable/);
  });

  it('cartão vencido zera com lançamento compensatório, mesmo sem o job', async () => {
    const shop = await api.shop('Vence', { cycleValidityDays: 1 });
    const member = await api.member(shop.code);
    ok(await visit(shop, member.cardId));
    ok(await visit(shop, member.cardId));
    await api.sql(`UPDATE stamp_cycles SET expires_at = now() - interval '1 minute' WHERE tenant_id = $1`, [shop.tenantId]);
    expect((await card(member)).programs[0].progress).toBe(0);
    expect(ok(await visit(shop, member.cardId)).programs[0]).toMatchObject({ progress: 1 });
    const entries = await api.sql('SELECT type, quantity::int FROM benefit_ledger WHERE tenant_id = $1 ORDER BY created_at, id', [shop.tenantId]);
    expect(entries).toEqual([{ type: 'issue', quantity: 1 }, { type: 'issue', quantity: 1 }, { type: 'expire', quantity: -2 }, { type: 'issue', quantity: 1 }]);
  });

  it('programa pausado não emite, mas a recompensa conquistada continua resgatável', async () => {
    const shop = await api.shop('Pausa', { target: 2, stampsPerVisit: 2 });
    const member = await api.member(shop.code);
    ok(await visit(shop, member.cardId));
    ok(await shop.http.patch(`/tenant/programs/${shop.programId}/status`, { status: 'paused' }));
    expect(ok(await visit(shop, member.cardId)).programs).toEqual([]);
    const [grant] = (await card(member)).grants;
    const r = ok(await shop.http.post('/tenant/redemptions/reserve', { grantId: grant.id, unitId: shop.unitId }));
    expect(ok(await shop.http.post(`/tenant/redemptions/${r.id}/confirm`)).status).toBe('confirmed');
  });
});

describe('ajustes', () => {
  it('exigem justificativa, não negativam e ficam no extrato e na auditoria', async () => {
    const shop = await api.shop('Ajuste');
    const member = await api.member(shop.code);
    const adjust = (quantity: number, reason = 'Correção de lançamento', key?: string) =>
      shop.http.post('/tenant/loyalty/adjustments', { customerId: member.cardId, unitId: shop.unitId, programId: shop.programId, quantity, reason }, key);
    expect((await adjust(1, ' ')).status).toBe(422);
    const key = randomUUID();
    expect(ok(await adjust(3, undefined, key)).progress).toBe(3);
    expect(ok(await adjust(3, undefined, key)).progress).toBe(3);
    expect(ok(await adjust(-2)).progress).toBe(1);
    expect((await adjust(-2)).body.code).toBe('INSUFFICIENT_BALANCE');
    const history = ok(await member.http.get(`/me/cards/${member.cardId}/history`)).items;
    expect(history.map((h: any) => h.quantity)).toEqual([-2, 3]);
    const logs = ok(await shop.http.get('/tenant/audit')).items.filter((l: any) => l.action === 'loyalty.adjusted');
    expect(logs).toHaveLength(2);
    expect(logs[0].data.reason).toBe('Correção de lançamento');
  });
});

describe('resgate', () => {
  const withGrant = async (label: string, rules = {}) => {
    const shop = await api.shop(label, { target: 2, stampsPerVisit: 2, ...rules });
    const member = await api.member(shop.code);
    ok(await visit(shop, member.cardId));
    const [grant] = (await card(member)).grants;
    const reserve = () => shop.http.post('/tenant/redemptions/reserve', { grantId: grant.id, unitId: shop.unitId });
    return { shop, member, grant, reserve };
  };

  it('reservas e confirmações concorrentes: no máximo uma vence', async () => {
    const { shop, grant, reserve, member } = await withGrant('Corrida');
    const reservations = await Promise.all(Array.from({ length: 6 }, reserve));
    expect(reservations.filter((r) => r.status === 201)).toHaveLength(1);
    const { id } = reservations.find((r) => r.status === 201)!.body;
    const confirmations = await Promise.all(Array.from({ length: 6 }, () => shop.http.post(`/tenant/redemptions/${id}/confirm`)));
    expect(confirmations.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await reserve()).body.code).toBe('GRANT_UNAVAILABLE');
    expect((await card(member)).grants[0]).toMatchObject({ id: grant.id, status: 'redeemed' });
    const [{ n }] = await api.sql(`SELECT count(*)::int AS n FROM redemptions WHERE grant_id = $1 AND status = 'confirmed'`, [grant.id]);
    expect(n).toBe(1);
  });

  it('cancelar libera; reserva vencida não confirma e não trava', async () => {
    const { shop, reserve } = await withGrant('Cancela');
    const first = ok(await reserve());
    ok(await shop.http.post(`/tenant/redemptions/${first.id}/cancel`));
    const second = ok(await reserve());
    await api.sql(`UPDATE redemptions SET expires_at = now() - interval '1 second' WHERE id = $1`, [second.id]);
    expect((await shop.http.post(`/tenant/redemptions/${second.id}/confirm`)).body.code).toBe('RESERVATION_EXPIRED');
    const third = ok(await reserve());
    ok(await shop.http.post(`/tenant/redemptions/${third.id}/confirm`));
    expect((await shop.http.post(`/tenant/redemptions/${third.id}/cancel`)).body.code).toBe('REDEMPTION_CLOSED');
  });

  it('recompensa vencida não é resgatada mesmo com o job atrasado', async () => {
    const { grant, reserve } = await withGrant('Vencida');
    await api.sql(`UPDATE reward_grants SET expires_at = now() - interval '1 second' WHERE id = $1`, [grant.id]);
    expect((await reserve()).body.code).toBe('GRANT_EXPIRED');
  });

  it('quando a regra exige, só confirma com código atual do próprio cliente, uma vez', async () => {
    const { shop, member, reserve } = await withGrant('Codigo', { requireCustomerCode: true });
    const { id } = ok(await reserve());
    const confirm = (customerCode?: string) => shop.http.post(`/tenant/redemptions/${id}/confirm`, { customerCode });
    expect((await confirm()).body.code).toBe('CUSTOMER_CODE_REQUIRED');
    const other = await api.member(shop.code);
    const foreign = ok(await other.http.get(`/me/cards/${other.cardId}/identification`)).code;
    expect((await confirm(foreign)).body.code).toBe('CUSTOMER_CODE_REQUIRED');
    const { code } = ok(await member.http.get(`/me/cards/${member.cardId}/identification`));
    ok(await confirm(code.toLowerCase()));
    expect((await shop.http.post('/tenant/customers/identify', { code })).status).toBe(404);
  });
});

describe('identificação', () => {
  it('por código temporário ou telefone; código vencido é recusado e identificar não dá carimbo', async () => {
    const shop = await api.shop('Identifica');
    const member = await api.member(shop.code, 'Ana Teste');
    const { code, svg } = ok(await member.http.get(`/me/cards/${member.cardId}/identification`));
    expect(svg).toContain('<svg');
    for (const body of [{ code }, { code: `ACLUB:${code.replace('-', '')}` }, { phone: member.phone }]) {
      expect(ok(await shop.http.post('/tenant/customers/identify', body))).toMatchObject({ id: member.cardId, name: 'Ana Teste' });
    }
    expect((await card(member)).programs[0].progress).toBe(0);
    await api.sql(`UPDATE identification_codes SET expires_at = now() - interval '1 second' WHERE tenant_id = $1`, [shop.tenantId]);
    expect((await shop.http.post('/tenant/customers/identify', { code })).body.code).toBe('CODE_INVALID');
  });
});
