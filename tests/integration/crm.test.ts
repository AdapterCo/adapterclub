import { randomUUID } from 'node:crypto';
import type { SegmentCondition } from '@club/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cleanup } from '../../apps/worker/src/jobs.ts';
import { runPendingExports } from '@club/domain';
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

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const filter = (...conditions: SegmentCondition[]) => ({ match: 'all' as const, groups: [{ match: 'all' as const, conditions }] });
const visit = (s: Shop, customerId: string, unitId = s.unitId) => s.http.post('/tenant/visits', { customerId, unitId });
const buy = async (s: Shop, customerId: string, grossCents: number) => {
  const { id } = ok(await s.http.post('/tenant/purchases', { customerId, unitId: s.unitId, grossCents }));
  ok(await s.http.post(`/tenant/purchases/${id}/confirm`, {}));
  return id as string;
};
const names = async (s: Shop, f: unknown) => (ok(await s.http.post('/tenant/segments/preview', { filter: f })).sample as any[]).map((c) => c.name).sort();
const age = (cardId: string, days: number) => api.sql(`UPDATE visits SET occurred_at = now() - make_interval(days => $2::int) WHERE tenant_customer_id = $1`, [cardId, days]);

describe('segmentos', () => {
  it('cada condição seleciona quem deveria', async () => {
    const shop = await api.shop('Condições', { target: 5 });
    const pointsId = await api.valueProgram(shop.http, 'points');
    const second = ok(await shop.http.post('/tenant/units', { name: 'Bairro' }));
    const [ana, bia, caio] = [await api.member(shop.code, 'Ana'), await api.member(shop.code, 'Bia'), await api.member(shop.code, 'Caio')];
    for (let i = 0; i < 3; i++) ok(await visit(shop, ana.cardId));
    ok(await visit(shop, bia.cardId, second.id));
    await age(bia.cardId, 100);
    await buy(shop, caio.cardId, 20_000);
    await refundPart(shop, await buy(shop, caio.cardId, 10_000));
    await api.sql(`UPDATE tenant_customers SET joined_at = now() - interval '200 days' WHERE id = $1`, [bia.cardId]);
    await api.sql(`UPDATE tenant_customers SET birth_date = ((now() AT TIME ZONE 'America/Sao_Paulo')::date + 3 - interval '30 years')::date WHERE id = $1`, [ana.cardId]);
    ok(await bia.http.patch('/me/preferences', { cardId: bia.cardId, marketing: true }));
    const tag = ok(await shop.http.post('/tenant/tags', { name: 'Amiga' }));
    const auto = ok(await shop.http.post('/tenant/tags', { name: 'Gastou', rule: filter({ field: 'spentCents', op: 'gte', value: 1, withinDays: null }) }));
    ok(await shop.http.post(`/tenant/customers/${ana.cardId}/tags`, { tagId: tag.id, assigned: true }));

    expect(await names(shop, filter({ field: 'frequency', op: 'gte', value: 3, withinDays: 30 }))).toEqual(['Ana']);
    expect(await names(shop, filter({ field: 'daysSinceActivity', op: 'gte', value: 90 }))).toEqual(['Bia']);
    expect(await names(shop, filter({ field: 'membershipDays', op: 'lte', value: 30 }))).toEqual(['Ana', 'Caio']);
    // 200 + 100 - 40 estornados
    expect(await names(shop, filter({ field: 'spentCents', op: 'gte', value: 26_000, withinDays: null }))).toEqual(['Caio']);
    expect(await names(shop, filter({ field: 'spentCents', op: 'gte', value: 26_001, withinDays: null }))).toEqual([]);
    expect(await names(shop, filter({ field: 'averageTicketCents', op: 'lte', value: 13_000, withinDays: null }))).toEqual(['Caio']);
    expect(await names(shop, filter({ field: 'birthdayInDays', op: 'lte', value: 3 }))).toEqual(['Ana']);
    expect(await names(shop, filter({ field: 'birthdayInDays', op: 'lte', value: 2 }))).toEqual([]);
    expect(await names(shop, filter({ field: 'stampsToReward', op: 'lte', value: 2, programId: shop.programId }))).toEqual(['Ana']);
    expect(await names(shop, filter({ field: 'balance', op: 'gte', value: 260, programId: pointsId }))).toEqual(['Caio']);
    expect(await names(shop, filter({ field: 'unit', op: 'in', value: [second.id] }))).toEqual(['Bia']);
    expect(await names(shop, filter({ field: 'unit', op: 'notIn', value: [second.id] }))).toEqual(['Ana', 'Caio']);
    expect(await names(shop, filter({ field: 'marketing', op: 'is', value: true }))).toEqual(['Bia']);
    expect(await names(shop, filter({ field: 'tag', op: 'in', value: [tag.id, auto.id] }))).toEqual(['Ana', 'Caio']);
    expect(await names(shop, filter({ field: 'tag', op: 'notIn', value: [tag.id] }))).toEqual(['Bia', 'Caio']);
    expect(await names(shop, { match: 'any', groups: [filter({ field: 'marketing', op: 'is', value: true }).groups[0], filter({ field: 'frequency', op: 'gte', value: 3, withinDays: null }).groups[0]] })).toEqual(['Ana', 'Bia']);

    const list = async (query: string) => (ok(await shop.http.get(`/tenant/customers?${query}`)).items as any[]).map((c) => c.name).sort();
    expect(await list(`tagId=${auto.id}`)).toEqual(['Caio']);
    expect(await list('inactiveFor=90')).toEqual(['Bia']);
    expect(await list(`activeWithin=30&unitId=${shop.unitId}`)).toEqual(['Ana', 'Caio']);
    expect(await list(`balanceProgramId=${pointsId}&minBalance=1`)).toEqual(['Caio']);
    expect(await list('marketing=no&q=ana')).toEqual(['Ana']);
    expect(await list('q=%25')).toEqual([]);
    const detail = ok(await shop.http.get(`/tenant/customers/${caio.cardId}`));
    expect(detail).toMatchObject({ tags: [{ name: 'Gastou', automatic: true }], metrics: { purchases: 2, spentCents: 26_000, averageTicketCents: 13_000, daysSinceActivity: 0 } });
    expect(ok(await shop.http.get('/tenant/tags')).map((t: any) => [t.name, t.customers])).toEqual([['Amiga', 1], ['Gastou', 1]]);

    // Paginação combinada com filtro.
    const first = ok(await shop.http.get('/tenant/customers?limit=2'));
    const rest = ok(await shop.http.get(`/tenant/customers?limit=2&cursor=${first.nextCursor}`));
    expect([...first.items, ...rest.items].map((c: any) => c.name).sort()).toEqual(['Ana', 'Bia', 'Caio']);
  });
  it('recusa referência de outra empresa e não vaza clientes', async () => {
    const [a, b] = [await api.shop('Segmento A'), await api.shop('Segmento B')];
    await api.member(b.code, 'Cliente B');
    expect((await a.http.post('/tenant/segments/preview', { filter: filter({ field: 'unit', op: 'in', value: [b.unitId] }) })).status).toBe(422);
    expect((await a.http.post('/tenant/segments', { name: 'Cruzado', filter: filter({ field: 'stampsToReward', op: 'lte', value: 3, programId: b.programId }) })).status).toBe(422);
    expect(ok(await a.http.post('/tenant/segments/preview', { filter: filter({ field: 'membershipDays', op: 'gte', value: 0 }) }))).toEqual({ count: 0, total: 0, sample: [] });
    const segment = ok(await b.http.post('/tenant/segments', { name: 'De B', filter: filter({ field: 'membershipDays', op: 'gte', value: 0 }) }));
    expect((await a.http.post(`/tenant/segments/${segment.id}/preview`)).status).toBe(404);
    expect((await a.http.get(`/tenant/customers?segmentId=${segment.id}`)).status).toBe(404);
    expect((await a.http.patch(`/tenant/segments/${segment.id}/status`, { status: 'inactive' })).status).toBe(404);
  });
  it('cupom exclusivo do segmento é conferido na hora do uso', async () => {
    const shop = await api.shop('Cupom segmentado');
    const segment = ok(await shop.http.post('/tenant/segments', { name: 'Frequentes', filter: filter({ field: 'frequency', op: 'gte', value: 1, withinDays: null }) }));
    const coupon = await api.coupon(shop.http, { segmentId: segment.id, showInPortal: true });
    const member = await api.member(shop.code);
    const open = () => shop.http.post('/tenant/purchases', { customerId: member.cardId, unitId: shop.unitId, grossCents: 10_000, couponCode: coupon.code });
    const visible = async () => ok(await member.http.get(`/me/cards/${member.cardId}`)).coupons.length;
    expect((await open()).body.code).toBe('COUPON_SEGMENT');
    expect(await visible()).toBe(0);
    ok(await visit(shop, member.cardId));
    expect(await visible()).toBe(1);
    ok(await open());
    expect((await shop.http.patch(`/tenant/segments/${segment.id}/status`, { status: 'inactive' })).body.code).toBe('SEGMENT_IN_USE');
  });
});
const refundPart = async (s: Shop, id: string) => ok(await s.http.post(`/tenant/purchases/${id}/refunds`, { reason: 'Devolução', amountCents: 4_000 }));

describe('perfil, notas e permissões', () => {
  it('atendente não vê notas nem dados completos', async () => {
    const shop = await api.shop('Perfil');
    const member = await api.member(shop.code);
    ok(await shop.http.patch(`/tenant/customers/${member.cardId}`, { preferences: 'Prefere sábado' }));
    ok(await shop.http.post(`/tenant/customers/${member.cardId}/notes`, { body: 'Texto só da equipe' }));
    const [note] = ok(await shop.http.get(`/tenant/customers/${member.cardId}/notes`));
    expect(note).toMatchObject({ body: 'Texto só da equipe', author: 'Dono Perfil' });
    expect(JSON.stringify(await api.sql(`SELECT data FROM audit_logs WHERE action = 'note.created'`))).not.toContain('Texto só da equipe');
    expect(ok(await shop.http.get(`/tenant/customers/${member.cardId}`)).preferences).toBe('Prefere sábado');
    const { http } = await api.staff(shop.http, { role: 'attendant', allUnits: true });
    expect((await http.get(`/tenant/customers/${member.cardId}/notes`)).status).toBe(403);
    expect((await http.get(`/tenant/customers/${member.cardId}/data`)).status).toBe(403);
    expect((await http.post(`/tenant/customers/${member.cardId}/anonymize`, { confirm: 'EXCLUIR', reason: 'teste' })).status).toBe(403);
    expect((await http.post('/tenant/tags', { name: 'Nova' })).status).toBe(403);
    // Telefone mascarado só é buscável pelos 4 finais.
    const middle = member.phone.slice(3, 9);
    expect(ok(await http.get(`/tenant/customers?q=${middle}`)).items).toEqual([]);
    expect(ok(await shop.http.get(`/tenant/customers?q=${middle}`)).items).toHaveLength(1);
    ok(await shop.http.post(`/tenant/customers/${member.cardId}/notes/${note.id}/remove`));
    expect(ok(await shop.http.get(`/tenant/customers/${member.cardId}/notes`))).toEqual([]);
  });
  it('etiqueta automática não é atribuída à mão, e nome não se repete', async () => {
    const shop = await api.shop('Etiquetas');
    const member = await api.member(shop.code);
    const auto = ok(await shop.http.post('/tenant/tags', { name: 'Novo', rule: filter({ field: 'membershipDays', op: 'lte', value: 7 }) }));
    expect((await shop.http.post(`/tenant/customers/${member.cardId}/tags`, { tagId: auto.id, assigned: true })).body.code).toBe('TAG_AUTOMATIC');
    expect((await shop.http.post('/tenant/tags', { name: 'Novo' })).status).toBe(422);
    ok(await shop.http.patch(`/tenant/tags/${auto.id}/status`, { status: 'inactive' }));
    expect(ok(await shop.http.get(`/tenant/customers/${member.cardId}`)).tags).toEqual([]);
  });
});

describe('privacidade', () => {
  it('pedido é respondido, e o cliente vê a resposta', async () => {
    const shop = await api.shop('Pedidos');
    const member = await api.member(shop.code);
    ok(await member.http.post('/me/privacy-requests', { cardId: member.cardId, type: 'access', details: 'Quero meus dados' }));
    const [request] = ok(await shop.http.get('/tenant/privacy-requests'));
    ok(await shop.http.patch(`/tenant/privacy-requests/${request.id}`, { status: 'done', response: 'Enviamos a cópia.' }));
    expect((await shop.http.patch(`/tenant/privacy-requests/${request.id}`, { status: 'done', response: 'De novo.' })).body.code).toBe('REQUEST_CLOSED');
    expect(ok(await member.http.get(`/me/cards/${member.cardId}/privacy-requests`))).toMatchObject([{ status: 'done', response: 'Enviamos a cópia.' }]);
    const copy = ok(await shop.http.get(`/tenant/customers/${member.cardId}/data`));
    expect(copy).toMatchObject({ profile: { phone: member.phone }, truncated: false });
  });
  it('excluir remove o que identifica, preserva valores e permite voltar como novo cliente', async () => {
    const shop = await api.shop('Exclusão');
    const other = await api.shop('Outro clube');
    const pointsId = await api.valueProgram(shop.http, 'points');
    await api.referralProgram(shop.http, { referrer: { kind: 'points', programId: pointsId, amount: 10 } });
    const friend = await api.member(shop.code, 'Amigo');
    const code = await api.refCode(friend);
    const member = await api.member(shop.code, 'Zuleica Fictícia');
    ok(await member.http.post(`/public/establishments/${other.code}/join`, { name: 'Zuleica Fictícia', acceptTerms: true }));
    await buy(shop, member.cardId, 10_000);
    ok(await shop.http.post(`/tenant/customers/${member.cardId}/notes`, { body: 'Nota' }));
    ok(await member.http.post('/me/privacy-requests', { cardId: member.cardId, type: 'deletion', details: 'Excluir Zuleica' }));
    const [request] = ok(await shop.http.get('/tenant/privacy-requests'));
    expect((await shop.http.patch(`/tenant/privacy-requests/${request.id}`, { status: 'done', response: 'Feito.' })).body.code).toBe('DELETION_PENDING');

    const open = ok(await shop.http.post('/tenant/purchases', { customerId: member.cardId, unitId: shop.unitId, grossCents: 100 }));
    const remove = () => shop.http.post(`/tenant/customers/${member.cardId}/anonymize`, { confirm: 'EXCLUIR', reason: 'Pedido do titular' });
    expect((await remove()).body.code).toBe('CUSTOMER_BUSY');
    ok(await shop.http.post(`/tenant/purchases/${open.id}/cancel`));
    const total = (await api.sql('SELECT sum(quantity)::int AS n FROM benefit_ledger WHERE tenant_id = $1', [shop.tenantId]))[0].n;
    expect(await api.sql(`SELECT 1 FROM idempotency_records WHERE tenant_id = $1 AND response::text LIKE '%Zuleica%'`, [shop.tenantId])).not.toEqual([]);
    ok(await remove());
    expect((await remove()).body.code).toBe('CUSTOMER_ANONYMIZED');

    const [row] = await api.sql('SELECT * FROM tenant_customers WHERE id = $1', [member.cardId]);
    expect(row).toMatchObject({ name: 'Cliente removido', phone: null, email: null, customer_id: null, status: 'inactive' });
    expect(row.phone_guard).not.toContain(member.phone.slice(-8));
    // Nenhuma tabela desta empresa guarda o nome ou o celular, nem nas respostas de operações repetíveis.
    const tables = await api.sql(`SELECT table_name AS t FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'tenant_id'`);
    for (const { t } of tables) {
      const left = await api.sql(`SELECT 1 FROM "${t}" x WHERE tenant_id = $1 AND (x::text LIKE '%Zuleica%' OR x::text LIKE $2)`, [shop.tenantId, `%${member.phone.slice(-8)}%`]);
      expect(left, t).toEqual([]);
    }
    expect(await api.sql(`SELECT 1 FROM privacy_requests WHERE tenant_customer_id = $1 AND (status = 'open' OR details <> '')`, [member.cardId])).toEqual([]);
    expect((await api.sql('SELECT sum(quantity)::int AS n FROM benefit_ledger WHERE tenant_id = $1', [shop.tenantId]))[0].n).toBe(total);
    expect(ok(await shop.http.get('/tenant/customers')).items.map((c: any) => c.name)).toEqual(['Amigo']);
    expect((await visit(shop, member.cardId)).status).toBeGreaterThanOrEqual(400);
    expect((await member.http.get(`/me/cards/${member.cardId}`)).status).toBe(404);
    // O cadastro no outro estabelecimento continua.
    expect(ok(await other.http.get('/tenant/customers')).items.map((c: any) => c.name)).toEqual(['Zuleica Fictícia']);

    // Pode voltar, mas não como pessoa nova para fins de indicação.
    const back = ok(await member.http.post(`/public/establishments/${shop.code}/join`, { name: 'Zuleica Fictícia', acceptTerms: true, referral: { code } }));
    expect(back).toMatchObject({ created: true, referred: false });
    expect(back.cardId).not.toBe(member.cardId);
    expect(ok(await shop.http.get('/tenant/referrals')).items).toMatchObject([{ status: 'rejected', reason: 'repeated_account' }]);
  });
});

describe('alertas', () => {
  it('visitas em excesso viram um alerta por dia, sem bloquear', async () => {
    const shop = await api.shop('Alertas', { target: 30 });
    const member = await api.member(shop.code);
    for (let i = 0; i < 6; i++) ok(await visit(shop, member.cardId));
    for (let i = 0; i < 3; i++) ok(await shop.http.post('/tenant/loyalty/adjustments', { customerId: member.cardId, unitId: shop.unitId, programId: shop.programId, quantity: 1, reason: 'Correção' }));
    const alerts = ok(await shop.http.get('/tenant/alerts'));
    expect(alerts.map((a: any) => a.kind).sort()).toEqual(['frequent_visits', 'manual_accrual']);
    ok(await shop.http.patch(`/tenant/alerts/${alerts[0].id}`, { status: 'dismissed', note: 'Conferido no caixa' }));
    expect((await shop.http.patch(`/tenant/alerts/${alerts[0].id}`, { status: 'confirmed', note: 'De novo' })).body.code).toBe('ALERT_CLOSED');
    expect(ok(await shop.http.get('/tenant/alerts'))).toHaveLength(1);
  });
});

describe('relatórios e exportações', () => {
  const ready = async (http: Http, id: string) => {
    await expect.poll(async () => ok(await http.get('/tenant/exports')).find((j: any) => j.id === id).status, { timeout: 10_000 }).toBe('ready');
    return http.get(`/tenant/exports/${id}/download`);
  };
  it('desempenho, retenção e indicações batem com os movimentos', async () => {
    const shop = await api.shop('Relatórios', { target: 2 });
    const pointsId = await api.valueProgram(shop.http, 'points');
    await api.referralProgram(shop.http, { referrer: { kind: 'points', programId: pointsId, amount: 10 } });
    const [a, b] = [await api.member(shop.code, 'A Cliente'), await api.member(shop.code, 'B Cliente')];
    ok(await visit(shop, a.cardId));
    ok(await visit(shop, a.cardId));
    await refundPart(shop, await buy(shop, b.cardId, 10_000));
    await api.sql(`UPDATE visits SET occurred_at = occurred_at - interval '1 day' WHERE id = (SELECT min(id::text)::uuid FROM visits WHERE tenant_customer_id = $1)`, [a.cardId]);
    const day = today();
    const p = ok(await shop.http.get(`/tenant/reports/performance?from=${day}&to=${day}`));
    expect(p.current).toMatchObject({ activeCustomers: 2, activities: 2, recurringCustomers: 0, purchases: 1, salesCents: 10_000, refundsCents: 4_000, grants: 1, grantsRedeemed: 0 });
    expect(p.previous).toMatchObject({ activeCustomers: 1, activities: 1, purchases: 0 });
    expect(p.units).toMatchObject([{ name: 'Centro', salesCents: 10_000, refundsCents: 4_000 }]);
    const invited = await api.invited(shop.code, await api.refCode(a));
    ok(await visit(shop, invited.cardId));
    expect(ok(await shop.http.get(`/tenant/reports/referrals?from=${day}&to=${day}`))).toMatchObject({ opened: 1, associated: 1, qualified: 1, rewarded: 1, cost: { points: 10, cashbackCents: 0 }, top: [{ name: 'A Cliente', rewarded: 1 }] });
    const r = ok(await shop.http.get('/tenant/reports/retention?months=3'));
    expect(r.cohorts).toHaveLength(3);
    expect(r.cohorts.reduce((n: number, c: any) => n + c.size, 0)).toBe(3);
    expect(r.cohorts[2].active).toEqual([null, null]);
    const benefits = ok(await shop.http.get(`/tenant/reports/benefits?from=${day}&to=${day}`));
    expect(benefits.programs.find((x: any) => x.programId === pointsId)).toMatchObject({ bonus: 10, divergent: 0 });
  });
  it('gestor de uma unidade só compara e exporta a dele', async () => {
    const shop = await api.shop('Escopo');
    const second = ok(await shop.http.post('/tenant/units', { name: 'Bairro' }));
    const member = await api.member(shop.code);
    await buy(shop, member.cardId, 5_000);
    const { http } = await api.staff(shop.http, { role: 'manager', unitIds: [second.id] });
    const day = today();
    const p = ok(await http.get(`/tenant/reports/performance?from=${day}&to=${day}`));
    expect(p).toMatchObject({ current: { purchases: 0, grants: null }, units: [{ name: 'Bairro', purchases: 0 }] });
    expect((await http.get(`/tenant/reports/performance?from=${day}&to=${day}&unitId=${shop.unitId}`)).status).toBe(403);
    const job = ok(await http.post('/tenant/exports', { kind: 'purchases', from: day, to: day }));
    await ready(http, job.id);
    expect(ok(await http.get('/tenant/exports'))[0].rows).toBe(0);
  });
  it('arquivo é de quem pediu, neutraliza fórmula, vence e some', async () => {
    const shop = await api.shop('Exportação');
    const member = await api.member(shop.code, '=HYPERLINK("x")');
    const job = ok(await shop.http.post('/tenant/exports', { kind: 'customers' }));
    const file = await ready(shop.http, job.id);
    expect(file.headers.get('content-type')).toContain('text/csv');
    expect(file.headers.get('content-disposition')).toMatch(/clientes-\d{4}-\d{2}-\d{2}\.csv/);
    expect(file.body).toContain(`"'=HYPERLINK(""x"")";'${member.phone}`);
    const manager = await api.staff(shop.http, { role: 'manager', allUnits: true });
    expect((await manager.http.get(`/tenant/exports/${job.id}/download`)).status).toBe(404);
    const analyst = await api.staff(shop.http, { role: 'analyst', allUnits: true });
    expect((await analyst.http.post('/tenant/exports', { kind: 'customers' })).status).toBe(403);
    await api.sql(`UPDATE export_jobs SET expires_at = now() - interval '1 second' WHERE id = $1`, [job.id]);
    expect((await shop.http.get(`/tenant/exports/${job.id}/download`)).status).toBe(410);
    await cleanup(api.db);
    expect(await api.sql('SELECT status, content FROM export_jobs WHERE id = $1', [job.id])).toEqual([{ status: 'expired', content: null }]);
  });
  it('worker retoma exportação interrompida', async () => {
    const shop = await api.shop('Retomada');
    const id = randomUUID();
    const [owner] = await api.sql('SELECT staff_id FROM memberships WHERE tenant_id = $1', [shop.tenantId]);
    await api.sql(`INSERT INTO export_jobs (id, tenant_id, requested_by, kind, params, status, started_at) VALUES ($1, $2, $3, 'customers', '{"kind":"customers","segmentId":null,"units":null}', 'running', now() - interval '20 minutes')`, [id, shop.tenantId, owner.staff_id]);
    await Promise.all([runPendingExports(api.db), runPendingExports(api.db)]);
    expect((await api.sql('SELECT status, rows FROM export_jobs WHERE id = $1', [id]))[0]).toEqual({ status: 'ready', rows: 0 });
  });
});
