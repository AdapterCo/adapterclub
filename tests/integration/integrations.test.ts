import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { deliverWebhooks, verifyPayload, webhookSettings } from '@club/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { relayOutbox } from '../../apps/worker/src/jobs.ts';
import { type Api, type Http, ok, type Shop, startApi } from '../support.ts';

let api: Api;
beforeAll(async () => { api = await startApi(); });
afterAll(() => api.stop());

const SCOPES = ['customers.read', 'purchases.write', 'visits.write', 'rewards.write'];
async function connect(owner: Http, opts: { test?: boolean; scopes?: string[]; unitIds?: string[] } = {}) {
  const integration = ok(await owner.post('/tenant/integrations', { type: 'pos', name: 'PDV fictício', allUnits: !opts.unitIds, unitIds: opts.unitIds ?? [] }));
  const issue = async (body: Record<string, unknown> = {}) => ok(await owner.post(`/tenant/integrations/${integration.id}/credentials`, { test: opts.test ?? false, scopes: opts.scopes ?? SCOPES, ...body })) as { id: string; key: string };
  const credential = await issue();
  const using = (key: string) => (body: unknown, path = '/integrations/events') => api.http(null).send('POST', path, body, { Authorization: `Bearer ${key}` });
  return { id: integration.id as string, credential, issue, using, send: using(credential.key) };
}
const event = (type: string, data: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ version: '1', id: randomUUID(), type, occurredAt: new Date().toISOString(), data, ...more });
const sale = (externalId: string, customer: unknown, amountCents = 10_000, more: Record<string, unknown> = {}) => event('purchase.confirmed', { externalId, currency: 'BRL', amountCents }, { ...(customer ? { customer } : {}), ...more });
const points = async (cardId: string) => (await api.sql(`SELECT coalesce(sum(l.quantity), 0)::int AS n FROM benefit_ledger l JOIN loyalty_accounts a ON a.id = l.account_id JOIN programs p ON p.id = a.program_id WHERE p.type = 'points' AND a.tenant_customer_id = $1`, [cardId]))[0]!.n as number;
async function pointsShop(label: string): Promise<Shop> {
  const shop = await api.shop(label);
  await api.valueProgram(shop.http, 'points', { pendingDays: 0 } as never);
  return shop;
}

describe('eventos', () => {
  it('evento repetido, em sequência ou ao mesmo tempo, dá um só benefício', async () => {
    const shop = await pointsShop('Eventos');
    const m = await api.member(shop.code);
    const pos = await connect(shop.http);
    const e = sale('venda-1', { phone: m.phone });
    const replies = await Promise.all(Array.from({ length: 6 }, () => pos.send(e)));
    for (const r of replies) expect(ok(r)).toEqual(replies[0]!.body);
    expect(replies[0]!.body).toMatchObject({ status: 'processed', test: false, result: { earned: [{ type: 'points', amount: 100 }] } });
    expect(await points(m.cardId)).toBe(100);
    // Mesmo id com outro conteúdo não é repetição.
    const changed = await pos.send({ ...e, data: { ...e.data, amountCents: 20_000 } });
    expect([changed.status, changed.body.code]).toEqual([409, 'EVENT_CONFLICT']);
    // Mesma venda em outro evento: reconhecida, sem novo benefício. Com valor diferente, recusada.
    expect(ok(await pos.send(sale('venda-1', { phone: m.phone }))).result).toMatchObject({ duplicateOf: e.id });
    expect(ok(await pos.send(sale('venda-1', { phone: m.phone }, 500)))).toMatchObject({ status: 'rejected', code: 'SALE_CONFLICT' });
    expect(await points(m.cardId)).toBe(100);
    const rows = await api.sql('SELECT payload, customer_hint, request_hash FROM integration_events WHERE tenant_id = $1', [shop.tenantId]);
    expect(JSON.stringify(rows)).not.toContain(m.phone.slice(3));
    expect(rows[0]!.customer_hint).toBe(`telefone final ${m.phone.slice(-4)}`);
    await api.assertReconciled();
  });

  it('estorno parcial, repetido e restante batem com a venda original', async () => {
    const shop = await pointsShop('Estornos');
    const m = await api.member(shop.code);
    const pos = await connect(shop.http);
    ok(await pos.send(sale('v', { id: m.cardId })));
    const refund = (refundId: string, amountCents: number) => event('purchase.refunded', { externalId: 'v', refundId, amountCents });
    expect(ok(await pos.send(refund('r1', 4_000))).status).toBe('processed');
    expect(await points(m.cardId)).toBe(60);
    expect(ok(await pos.send(refund('r1', 4_000))).result).toMatchObject({ duplicateOf: 'r1' });
    expect(ok(await pos.send(refund('r1', 100)))).toMatchObject({ status: 'rejected', code: 'REFUND_CONFLICT' });
    expect(ok(await pos.send(refund('r2', 7_000))).status).toBe('rejected');
    expect(await points(m.cardId)).toBe(60);
    const cancel = await Promise.all([pos.send(event('purchase.cancelled', { externalId: 'v' })), pos.send(event('purchase.cancelled', { externalId: 'v' }))]);
    for (const c of cancel) expect(ok(c).status).toBe('processed');
    expect(await points(m.cardId)).toBe(0);
    const [{ total }] = await api.sql('SELECT sum(amount_cents)::int AS total FROM refunds WHERE tenant_id = $1', [shop.tenantId]) as [{ total: number }];
    expect(total).toBe(10_000);
    await api.assertReconciled();
  });

  it('estorno antes da venda espera e é aplicado quando ela chega', async () => {
    const shop = await pointsShop('Ordem');
    const m = await api.member(shop.code);
    const pos = await connect(shop.http);
    const early = event('purchase.refunded', { externalId: 'v9', refundId: 'r', amountCents: 2_500 });
    expect(ok(await pos.send(early))).toMatchObject({ status: 'pending', code: 'SALE_NOT_RECEIVED' });
    ok(await pos.send(sale('v9', { phone: m.phone })));
    expect(await points(m.cardId)).toBe(75);
    // Reenviar mostra a situação atual, já resolvida.
    expect(ok(await pos.send(early)).status).toBe('processed');
  });

  it('cliente desconhecido fica pendente e a equipe concilia ou descarta', async () => {
    const shop = await pointsShop('Conciliar');
    const m = await api.member(shop.code);
    const pos = await connect(shop.http);
    expect(ok(await pos.send(sale('a', { phone: api.newPhone() })))).toMatchObject({ status: 'pending', code: 'CUSTOMER_UNKNOWN' });
    expect(ok(await pos.send(sale('b', null)))).toMatchObject({ status: 'pending', code: 'CUSTOMER_MISSING' });
    const list = ok(await shop.http.get('/tenant/integrations/events?status=pending'));
    expect(list.items).toHaveLength(2);
    const [b, a] = list.items;
    expect(b.actions).toEqual(['link', 'reprocess', 'dismiss']);
    const [first, second] = await Promise.all([0, 1].map(() => shop.http.post(`/tenant/integrations/events/${a.id}/reprocess`, { customerId: m.cardId })));
    expect([first!.status, second!.status].sort()).toEqual([200, 409]);
    expect(await points(m.cardId)).toBe(100);
    expect(ok(await shop.http.post(`/tenant/integrations/events/${b.id}/dismiss`, { reason: 'Venda sem cliente' })).status).toBe('dismissed');
    expect((await shop.http.post(`/tenant/integrations/events/${b.id}/reprocess`, { customerId: m.cardId })).status).toBe(409);
    expect(ok(await shop.http.get('/tenant/integrations'))[0]).toMatchObject({ health: 'live', homologated: false, counts: { processed: 1, pending: 0, rejected: 0 } });
  });

  it('chave de teste calcula, responde e não deixa efeito', async () => {
    const shop = await pointsShop('Teste');
    const m = await api.member(shop.code);
    const pos = await connect(shop.http, { test: true });
    const counts = () => api.sql(`SELECT (SELECT count(*) FROM purchases)::int AS p, (SELECT count(*) FROM benefit_ledger)::int AS l, (SELECT count(*) FROM outbox_events)::int AS o, (SELECT count(*) FROM refunds)::int AS r, (SELECT count(*) FROM audit_logs WHERE action LIKE 'purchase%')::int AS a`);
    const before = await counts();
    expect(ok(await pos.send(sale('t1', { phone: m.phone })))).toMatchObject({ status: 'processed', test: true, result: { earned: [{ amount: 100 }] } });
    expect(ok(await pos.send(event('purchase.refunded', { externalId: 't1', refundId: 'x', amountCents: 10_000 }))).status).toBe('processed');
    expect(ok(await pos.send(event('purchase.refunded', { externalId: 't1', refundId: 'y', amountCents: 1 }))).status).toBe('rejected');
    const { id } = ok(await shop.http.get('/tenant/integrations'))[0];
    expect(ok(await shop.http.post(`/tenant/integrations/${id}/test`, sale('t2', { id: m.cardId }))).test).toBe(true);
    expect(await counts()).toEqual(before);
    expect(ok(await shop.http.get('/tenant/integrations'))[0].health).toBe('test');
  });

  it('visita e recompensa seguem as regras do atendimento', async () => {
    const shop = await api.shop('Recompensa', { target: 2 });
    const m = await api.member(shop.code);
    const pos = await connect(shop.http);
    for (const v of ['1', '2']) expect(ok(await pos.send(event('visit.confirmed', { externalId: v }, { customer: { phone: m.phone } }))).status).toBe('processed');
    expect(ok(await pos.send(event('visit.confirmed', { externalId: '2' }, { customer: { phone: m.phone } }))).result.duplicateOf).toBe('2');
    const found = ok(await pos.send({ customer: { phone: m.phone } }, '/integrations/customers/lookup'));
    expect(found).toMatchObject({ id: m.cardId, firstName: 'Cliente' });
    expect(JSON.stringify(found)).not.toContain(m.phone.slice(-8));
    const { grantId } = found.rewards[0];
    const reserved = ok(await pos.send(event('reward.reserved', { grantId })));
    expect(reserved.status).toBe('processed');
    expect(ok(await pos.send(event('reward.reserved', { grantId }))).status).toBe('rejected');
    const { redemptionId } = reserved.result;
    // Outra integração da mesma empresa não encerra esta reserva.
    const other = await connect(shop.http);
    expect(ok(await other.send(event('reward.cancelled', { redemptionId }))).status).toBe('rejected');
    ok(await pos.send(event('reward.cancelled', { redemptionId })));
    const again = ok(await pos.send(event('reward.reserved', { grantId }))).result.redemptionId;
    expect(ok(await pos.send(event('reward.redeemed', { redemptionId: again }))).status).toBe('processed');
    expect(ok(await pos.send({ customer: { phone: m.phone } }, '/integrations/customers/lookup')).rewards).toHaveLength(0);
  });

  it('data fora da janela e unidade de fora são recusadas', async () => {
    const shop = await pointsShop('Janela');
    const m = await api.member(shop.code);
    const second = ok(await shop.http.post('/tenant/units', { name: 'Bairro' }));
    const pos = await connect(shop.http, { unitIds: [shop.unitId] });
    const at = (ms: number) => ({ occurredAt: new Date(Date.now() + ms).toISOString() });
    expect(ok(await pos.send(sale('f', { phone: m.phone }, 100, at(3_600_000)))).code).toBe('FUTURE_EVENT');
    expect(ok(await pos.send(sale('o', { phone: m.phone }, 100, at(-31 * 86_400_000)))).code).toBe('EVENT_TOO_OLD');
    expect(ok(await pos.send(sale('u', { phone: m.phone }, 100, { unitId: second.id }))).code).toBe('UNIT_NOT_ALLOWED');
    const wide = await connect(shop.http);
    expect(ok(await wide.send(sale('w', { phone: m.phone }))).code).toBe('UNIT_REQUIRED');
    expect((await pos.send({ ...sale('z', { phone: m.phone }), cardNumber: '4111' })).status).toBe(422);
  });
});

describe('chaves', () => {
  it('isolam empresas, respeitam escopo e não servem ao painel', async () => {
    const [a, b] = [await pointsShop('Chave A'), await pointsShop('Chave B')];
    const m = await api.member(a.code);
    const pos = await connect(b.http, { scopes: ['customers.read'] });
    expect((await pos.send({ customer: { phone: m.phone } }, '/integrations/customers/lookup')).status).toBe(404);
    expect((await pos.send({ customer: { id: m.cardId } }, '/integrations/customers/lookup')).status).toBe(404);
    expect((await pos.send(sale('x', { id: m.cardId }))).body.code).toBe('SCOPE_REQUIRED');
    expect((await api.http(null).send('GET', '/tenant/customers', undefined, { Authorization: `Bearer ${pos.credential.key}` })).status).toBe(401);
    expect((await a.http.post('/integrations/events', sale('x', { id: m.cardId }))).status).toBe(401);
    expect((await a.http.post(`/tenant/integrations/${pos.id}/credentials`, { test: false, scopes: SCOPES })).status).toBe(404);
    expect((await a.http.post(`/tenant/integrations/credentials/${pos.credential.id}/revoke`)).status).toBe(404);
    const { http: attendant } = await api.staff(a.http, { role: 'attendant', allUnits: true });
    expect((await attendant.get('/tenant/integrations')).status).toBe(403);
    const [row] = await api.sql('SELECT * FROM integration_credentials WHERE id = $1', [pos.credential.id]);
    expect(JSON.stringify(row)).not.toContain(pos.credential.key);
    expect(JSON.stringify(await api.sql('SELECT data FROM audit_logs'))).not.toContain(pos.credential.key.slice(14));
  });
  it('troca com convivência, revogação, vencimento e pausa', async () => {
    const shop = await pointsShop('Rotação');
    const pos = await connect(shop.http);
    const probe = (send: typeof pos.send) => send({ customer: { phone: api.newPhone() } }, '/integrations/customers/lookup').then((r) => r.status);
    const next = await pos.issue({ replaces: pos.credential.id, overlapHours: 1 });
    expect([await probe(pos.send), await probe(pos.using(next.key))]).toEqual([404, 404]);
    await api.sql(`UPDATE integration_credentials SET revoked_at = now() - interval '1 second' WHERE id = $1`, [pos.credential.id]);
    expect([await probe(pos.send), await probe(pos.using(next.key))]).toEqual([401, 404]);
    ok(await shop.http.patch(`/tenant/integrations/${pos.id}`, { status: 'paused' }));
    expect(await probe(pos.using(next.key))).toBe(403);
    ok(await shop.http.patch(`/tenant/integrations/${pos.id}`, { status: 'active' }));
    await api.sql(`UPDATE integration_credentials SET expires_at = now() - interval '1 second' WHERE id = $1`, [next.id]);
    expect(await probe(pos.using(next.key))).toBe(401);
    const last = await pos.issue();
    ok(await shop.http.patch(`/tenant/integrations/${pos.id}`, { status: 'archived' }));
    expect(await probe(pos.using(last.key))).toBe(401);
  });
});

describe('webhooks de saída', () => {
  it('entrega assinado, tenta de novo, desiste e reenvia com o mesmo id', async () => {
    const received: { headers: http.IncomingHttpHeaders; raw: string }[] = [];
    let status = 200;
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c: Buffer) => { raw += c.toString(); }).on('end', () => { received.push({ headers: req.headers, raw }); res.writeHead(status).end(); });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/club`;
    const settings = webhookSettings(api.env);
    const run = async () => { await relayOutbox(api.db, {}, () => Promise.resolve()); return deliverWebhooks(api.db, settings); };

    const shop = await pointsShop('Webhook');
    const other = await pointsShop('Webhook vizinho');
    const m = await api.member(shop.code);
    const pos = await connect(shop.http);
    expect((await shop.http.post('/tenant/webhooks', { url: 'https://10.0.0.1/x', events: ['purchase.confirmed'] })).status).toBe(422);
    const hook = ok(await shop.http.post('/tenant/webhooks', { url, events: ['purchase.confirmed'] })) as { id: string; secret: string };
    ok(await other.http.post('/tenant/webhooks', { url, events: ['purchase.confirmed'] }));
    await run();
    received.length = 0;
    ok(await pos.send(sale('w1', { phone: m.phone })));
    await run();
    await run();
    expect(received).toHaveLength(1);
    const [first] = received as [typeof received[number]];
    expect(verifyPayload(hook.secret, first.raw, first.headers['club-signature'] as string)).toBe(true);
    const body = JSON.parse(first.raw);
    expect(body).toMatchObject({ version: '1', type: 'purchase.confirmed', data: { customerId: m.cardId } });
    expect(first.headers['club-event-id']).toBe(body.id);
    expect(first.raw).not.toContain(m.phone.slice(3));

    // Troca de segredo: os dois assinam durante a transição.
    const rotated = ok(await shop.http.post(`/tenant/webhooks/${hook.id}/secret`)) as { secret: string };
    status = 500;
    ok(await pos.send(sale('w2', { phone: m.phone })));
    expect((await run()).retry).toBe(1);
    const last = received.at(-1)!;
    for (const s of [hook.secret, rotated.secret]) expect(verifyPayload(s, last.raw, last.headers['club-signature'] as string)).toBe(true);
    await api.sql(`UPDATE webhook_deliveries SET attempts = 7, next_attempt_at = now() WHERE status = 'pending'`);
    expect((await run()).failed).toBe(1);
    const [failed] = ok(await shop.http.get('/tenant/webhooks/deliveries?status=failed')).items;
    expect(failed).toMatchObject({ attempts: 8, responseStatus: 500 });
    expect((await other.http.post(`/tenant/webhooks/deliveries/${failed.id}/retry`)).status).toBe(409);
    status = 200;
    ok(await shop.http.post(`/tenant/webhooks/deliveries/${failed.id}/retry`));
    expect((await run()).delivered).toBe(1);
    expect(received.at(-1)!.headers['club-event-id']).toBe(failed.eventId);

    const { deliveryId } = ok(await shop.http.post(`/tenant/webhooks/${hook.id}/ping`));
    await run();
    expect(received.at(-1)!.headers).toMatchObject({ 'club-delivery-id': deliveryId, 'club-event-type': 'webhook.ping' });
    const [stored] = await api.sql('SELECT secret FROM webhook_endpoints WHERE id = $1', [hook.id]);
    expect(stored!.secret).not.toContain(rotated.secret);
    ok(await shop.http.patch(`/tenant/webhooks/${hook.id}`, { status: 'archived' }));
    expect(ok(await shop.http.get('/tenant/webhooks'))).toHaveLength(0);
    server.close();
  });
});
