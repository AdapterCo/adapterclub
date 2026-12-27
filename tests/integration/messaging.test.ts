import { randomUUID } from 'node:crypto';
import { type Channel, classify, dispatchMessages, queueNotifications, recoverStuck, runCampaigns, type SendResult, signWebhook, SimulatedWhatsApp, statusPayload } from '@club/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Api, type Http, ok, type Shop, startApi } from '../support.ts';

let api: Api;
let provider: SimulatedWhatsApp;
let channel: Channel;
beforeAll(async () => {
  api = await startApi();
});
beforeEach(async () => {
  await api.sql('DELETE FROM rate_limits');
  provider = new SimulatedWhatsApp();
  channel = { provider, cardUrl: 'http://card.test', credentialsKey: undefined };
});
afterAll(async () => {
  await api.assertReconciled();
  await api.stop();
});

const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
const send = (now = new Date()) => dispatchMessages(api.db, channel, now);
type Member = Awaited<ReturnType<Api['member']>>;
async function setup(label: string, settings: Record<string, unknown> = {}) {
  const shop = await api.shop(label);
  await api.whatsapp(shop.http, settings);
  return { shop, templateId: await api.template(shop.http) };
}
async function member(shop: Shop, name: string, marketing = true) {
  const m = await api.member(shop.code, name);
  if (marketing) await api.accept(m);
  return m;
}
const draft = async (http: Http, templateId: string, fields: Record<string, unknown> = {}) =>
  ok(await http.post('/tenant/campaigns', { name: 'Volte sempre', objective: '', templateId, segmentId: null, unitId: null, couponCampaignId: null, maxRecipients: null, ...fields })).id as string;
const approve = async (http: Http, id: string, at: Date | null = null) => ok(await http.post(`/tenant/campaigns/${id}/schedule`, { at, confirm: true }));
const get = async (http: Http, id: string) => ok(await http.get(`/tenant/campaigns/${id}`));
const reasons = async (http: Http, id: string) => Object.fromEntries((ok(await http.get(`/tenant/campaigns/${id}/recipients`)).items as any[]).map((r) => [r.customer.name, r.reason ?? r.status]));
const hook = (raw: string, signature = signWebhook(api.env.WHATSAPP_APP_SECRET!, raw)) =>
  fetch(`${api.base}/webhooks/whatsapp`, { method: 'POST', body: raw, headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signature } });
const status = (tenantId: string, providerId: string, name: string, extra: Record<string, unknown> = {}) =>
  statusPayload(`sim-${tenantId}`, [{ id: providerId, status: name, timestamp: String(Math.floor(Date.now() / 1000)), ...extra }]);
const value = (tenantId: string, field: string, v: Record<string, unknown>) =>
  JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: '0', changes: [{ field, value: { metadata: { phone_number_id: `sim-${tenantId}` }, ...v } }] }] });
const one = async (m: Member) => (await api.sql('SELECT * FROM messages WHERE tenant_customer_id = $1 ORDER BY id DESC LIMIT 1', [m.cardId]))[0];

describe('modelos e canal', () => {
  it('só envia modelo aprovado e nova redação vira nova versão', async () => {
    const shop = await api.shop('Modelos');
    const input = { name: 'Saudade', category: 'marketing', body: 'Olá {{nome}}, sentimos sua falta.' };
    const t = ok(await shop.http.post('/tenant/message-templates', input));
    expect((await shop.http.post(`/tenant/message-templates/${t.id}/submit`)).body.code).toBe('NO_CHANNEL');
    await api.whatsapp(shop.http);
    expect(ok(await shop.http.post(`/tenant/message-templates/${t.id}/submit`)).status).toBe('pending');
    expect((await shop.http.post(`/tenant/message-templates/${t.id}/submit`)).body.code).toBe('TEMPLATE_SUBMITTED');
    const id = await draft(shop.http, t.id);
    expect((await shop.http.post(`/tenant/campaigns/${id}/schedule`, { at: null, confirm: true })).status).toBe(422);
    ok(await shop.http.post(`/tenant/message-templates/${t.id}/sync`));
    const next = ok(await shop.http.patch(`/tenant/message-templates/${t.id}`, { ...input, body: 'Olá {{nome}}, volte logo.' }));
    expect(next).toMatchObject({ version: 2, status: 'draft' });
    await expect(api.sql(`UPDATE message_templates SET body = 'Outro texto' WHERE id = $1`, [t.id])).rejects.toThrow(/immutable/);
    const bad = ok(await shop.http.post('/tenant/message-templates', { ...input, name: 'Ruim', body: 'Texto para reprovar no simulador.' }));
    ok(await shop.http.post(`/tenant/message-templates/${bad.id}/submit`));
    expect(ok(await shop.http.post(`/tenant/message-templates/${bad.id}/sync`))).toMatchObject({ status: 'rejected', statusReason: 'INVALID_FORMAT' });
    expect(ok(await shop.http.get('/tenant/messaging'))).toMatchObject({ provider: 'dev', simulated: true, homologated: false, connection: { status: 'active' } });
  });
  it('exige permissão, unidade e a própria empresa', async () => {
    const [a, b] = [await setup('Canal A'), await setup('Canal B')];
    const cashier = await api.staff(a.shop.http, { role: 'attendant', allUnits: true });
    expect((await cashier.http.get('/tenant/campaigns')).status).toBe(403);
    const manager = await api.staff(a.shop.http, { role: 'manager', unitIds: [a.shop.unitId] });
    expect((await manager.http.post('/tenant/messaging/connection/simulator')).status).toBe(403);
    expect((await manager.http.get('/tenant/automations')).status).toBe(403);
    const body = { name: 'Local', objective: '', templateId: a.templateId, segmentId: null, unitId: null, couponCampaignId: null, maxRecipients: null };
    expect((await manager.http.post('/tenant/campaigns', body)).status).toBe(403);
    ok(await manager.http.post('/tenant/campaigns', { ...body, unitId: a.shop.unitId }));
    const whole = await draft(a.shop.http, a.templateId);
    expect((await manager.http.get(`/tenant/campaigns/${whole}`)).status).toBe(404);
    expect((await manager.http.patch(`/tenant/campaigns/${whole}/status`, { action: 'cancel' })).status).toBe(404);
    expect((await b.shop.http.get(`/tenant/campaigns/${whole}`)).status).toBe(404);
    expect((await b.shop.http.post('/tenant/campaigns', body)).status).toBe(422);
    expect((await b.shop.http.post(`/tenant/message-templates/${a.templateId}/archive`)).status).toBe(404);
  });
});

describe('campanhas', () => {
  it('envia só a quem aceita, com texto certo, uma vez por cliente', async () => {
    const { shop, templateId } = await setup('Campanha');
    const [ana, bia] = [await member(shop, 'Ana Lima'), await member(shop, 'Bia', false)];
    const id = await draft(shop.http, templateId);
    expect(ok(await shop.http.post('/tenant/campaigns/preview', { name: 'x1', objective: '', templateId, segmentId: null, unitId: null, couponCampaignId: null, maxRecipients: null }))).toMatchObject({ matched: 2, withoutConsent: 1, eligible: 1, warnings: [] });
    expect((await shop.http.post(`/tenant/campaigns/${id}/schedule`, { at: null })).status).toBe(422);
    await approve(shop.http, id);
    // Dois workers ao mesmo tempo.
    await Promise.all([runCampaigns(api.db), runCampaigns(api.db), runCampaigns(api.db)]);
    await Promise.all([send(), send(), send()]);
    expect(provider.sent.map((m) => [m.to, m.parameters])).toEqual([[ana.phone, [{ name: 'nome', text: 'Ana' }]]]);
    await runCampaigns(api.db);
    expect(await get(shop.http, id)).toMatchObject({ status: 'completed', audience: { matched: 2, withoutConsent: 1 }, stats: { recipients: 1, sent: 1 } });
    expect(await one(bia)).toBeUndefined();
    const [message] = ok(await ana.http.get(`/me/cards/${ana.cardId}/messages`));
    expect(message.text).toBe('Olá Ana, temos uma novidade para você.\n\nPara não receber ofertas, responda SAIR.');
    expect((await bia.http.get(`/me/cards/${ana.cardId}/messages`)).status).toBe(404);
    const [log] = await api.sql(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'campaign.approved' AND resource_id = $1 AND actor_id IS NOT NULL`, [id]);
    expect(log.n).toBe(1);
  });
  it('respeita quem revogou depois do agendamento e depois do início', async () => {
    const { shop, templateId } = await setup('Revogação');
    const [ana, bia, caio] = [await member(shop, 'Ana'), await member(shop, 'Bia'), await member(shop, 'Caio')];
    const id = await draft(shop.http, templateId);
    await approve(shop.http, id, later(60));
    await runCampaigns(api.db);
    expect(await one(ana)).toBeUndefined();
    ok(await ana.http.patch('/me/preferences', { cardId: ana.cardId, marketing: false }));
    await runCampaigns(api.db, later(61));
    ok(await bia.http.patch('/me/preferences', { cardId: bia.cardId, marketing: false }));
    await send(later(61));
    expect(provider.sent.map((m) => m.to)).toEqual([caio.phone]);
    expect(await reasons(shop.http, id)).toEqual({ Bia: 'no_consent', Caio: 'sent' });
  });
  it('confere o segmento no início, não no agendamento, e respeita unidade e limite de envios', async () => {
    const { shop, templateId } = await setup('Público');
    const filter = { match: 'all', groups: [{ match: 'all', conditions: [{ field: 'frequency', op: 'gte', value: 1, withinDays: null }] }] };
    const segment = ok(await shop.http.post('/tenant/segments', { name: 'Ativos', filter }));
    const [ana, bia] = [await member(shop, 'Ana'), await member(shop, 'Bia')];
    await member(shop, 'Caio');
    const id = await draft(shop.http, templateId, { segmentId: segment.id, unitId: shop.unitId, maxRecipients: 1 });
    await approve(shop.http, id, later(60));
    expect((await shop.http.patch(`/tenant/segments/${segment.id}/status`, { status: 'inactive' })).body.code).toBe('SEGMENT_IN_USE');
    for (const m of [bia, ana]) ok(await shop.http.post('/tenant/visits', { customerId: m.cardId, unitId: shop.unitId }));
    await runCampaigns(api.db, later(61));
    expect(await reasons(shop.http, id)).toEqual({ Ana: 'pending' });
    expect((await get(shop.http, id)).audience).toEqual({ matched: 2, withoutConsent: 0, overLimit: 1 });
    await send(later(61));
  });
  it('segura ofertas no silêncio e aplica o limite semanal', async () => {
    const { shop, templateId } = await setup('Silêncio', { quietStart: 1200, quietEnd: 540, weeklyCap: 1 });
    const ana = await member(shop, 'Ana');
    const noon = new Date(`${new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10)}T15:00:00Z`);
    const night = new Date(noon.getTime() + 10 * 3_600_000);
    const first = await draft(shop.http, templateId);
    await approve(shop.http, first);
    await runCampaigns(api.db);
    await send(night);
    expect(provider.sent).toHaveLength(0);
    expect((await one(ana)).next_attempt_at).toEqual(new Date(noon.getTime() + 21 * 3_600_000));
    await send(new Date(noon.getTime() + 21 * 3_600_000));
    expect(provider.sent).toHaveLength(1);
    const second = await draft(shop.http, templateId, { name: 'Outra' });
    await approve(shop.http, second);
    await runCampaigns(api.db);
    await send(new Date(noon.getTime() + 23 * 3_600_000));
    expect(provider.sent).toHaveLength(1);
    expect(await reasons(shop.http, second)).toEqual({ Ana: 'frequency_cap' });
  });
  it('duas campanhas ao mesmo tempo não furam o limite semanal', async () => {
    const { shop, templateId } = await setup('Limite', { weeklyCap: 1 });
    await member(shop, 'Ana');
    for (const name of ['Uma', 'Duas']) await approve(shop.http, await draft(shop.http, templateId, { name }));
    await runCampaigns(api.db);
    await Promise.all([send(), send()]);
    expect(provider.sent).toHaveLength(1);
  });
  it('pausa, retoma e cancela sem mandar o que ficou na fila', async () => {
    const { shop, templateId } = await setup('Pausa', { perMinute: 1 });
    for (const n of ['Ana', 'Bia', 'Caio']) await member(shop, n);
    const id = await draft(shop.http, templateId);
    await approve(shop.http, id);
    await runCampaigns(api.db);
    await send();
    await send();
    expect(provider.sent).toHaveLength(1);
    ok(await shop.http.patch(`/tenant/campaigns/${id}/status`, { action: 'pause' }));
    await send(later(2));
    expect(provider.sent).toHaveLength(1);
    ok(await shop.http.patch(`/tenant/campaigns/${id}/status`, { action: 'resume' }));
    await send(later(2));
    expect(provider.sent).toHaveLength(2);
    ok(await shop.http.patch(`/tenant/campaigns/${id}/status`, { action: 'cancel' }));
    await send(later(4));
    expect(provider.sent).toHaveLength(2);
    expect(await get(shop.http, id)).toMatchObject({ status: 'cancelled', stats: { sent: 2, suppressed: 1, pending: 0 } });
    expect((await shop.http.patch(`/tenant/campaigns/${id}/status`, { action: 'resume' })).status).toBe(409);
  });
  it('entrega cupom individual, mede uso e retorno e não conta a mesma compra duas vezes', async () => {
    const { shop } = await setup('Cupom');
    const templateId = await api.template(shop.http, 'Olá {{nome}}, use o código {{cupom}} na próxima visita.');
    const coupon = await api.coupon(shop.http, {}, { mode: 'individual' });
    const ana = await member(shop, 'Ana');
    expect((await shop.http.post('/tenant/campaigns', { name: 'Sem cupom', objective: '', templateId, segmentId: null, unitId: null, couponCampaignId: null, maxRecipients: null })).status).toBe(422);
    const ids = [await draft(shop.http, templateId, { couponCampaignId: coupon.id }), await draft(shop.http, templateId, { couponCampaignId: coupon.id, name: 'Depois' })];
    for (const id of ids) {
      await approve(shop.http, id);
      await runCampaigns(api.db);
      await send(new Date());
    }
    const codes = provider.sent.map((m) => m.parameters.find((p) => p.name === 'cupom')!.text);
    expect(new Set(codes).size).toBe(2);
    await api.sql(`UPDATE messages SET sent_at = sent_at - interval '1 hour' WHERE tenant_customer_id = $1`, [ana.cardId]);
    const { id } = ok(await shop.http.post('/tenant/purchases', { customerId: ana.cardId, unitId: shop.unitId, grossCents: 10_000, couponCode: codes[1] }));
    ok(await shop.http.post(`/tenant/purchases/${id}/confirm`, {}));
    const [first, second] = [await get(shop.http, ids[0]!), await get(shop.http, ids[1]!)];
    expect(first.stats).toMatchObject({ returned: 0, salesCents: 0, couponUses: 0 });
    expect(second.stats).toMatchObject({ returned: 1, couponUses: 1 });
    expect(second.stats.salesCents).toBeGreaterThan(0);
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const report = ok(await shop.http.get(`/tenant/reports/campaigns?from=${today}&to=${today}`));
    expect(report.total).toMatchObject({ sent: 2, returned: 1, couponUses: 1 });
  });
});

describe('falhas do provedor', () => {
  const run = async (label: string, script: SendResult[]) => {
    const { shop, templateId } = await setup(label);
    const ana = await member(shop, 'Ana');
    const id = await draft(shop.http, templateId);
    await approve(shop.http, id);
    await runCampaigns(api.db);
    provider.script.push(...script);
    return { shop, ana, id };
  };
  it('repete falha temporária com espera e, esgotada, permite reenviar', async () => {
    const down: SendResult = { kind: 'temporary', code: 131016 };
    const { shop, ana, id } = await run('Temporária', Array<SendResult>(5).fill(down));
    await send();
    expect(await one(ana)).toMatchObject({ status: 'pending', attempts: 1, provider_code: 131016 });
    await send();
    expect((await one(ana)).attempts).toBe(1);
    for (const m of [2, 10, 40, 200]) await send(later(m));
    expect(await one(ana)).toMatchObject({ status: 'failed', reason: 'temporary', attempts: 5 });
    await runCampaigns(api.db);
    ok(await shop.http.patch(`/tenant/campaigns/${id}/status`, { action: 'retry' }));
    await send();
    expect(await one(ana)).toMatchObject({ status: 'sent' });
    expect((await shop.http.patch(`/tenant/campaigns/${id}/status`, { action: 'retry' })).body.code).toBe('NOTHING_TO_RETRY');
  });
  it('não repete quando não sabe se saiu, e o status tardio corrige', async () => {
    const { shop, ana, id } = await run('Incerta', [{ kind: 'unconfirmed' }]);
    await send();
    await send(later(60));
    expect(provider.sent).toHaveLength(0);
    const m = await one(ana);
    expect(m).toMatchObject({ status: 'failed', reason: 'unconfirmed' });
    expect((await shop.http.patch(`/tenant/campaigns/${id}/status`, { action: 'retry' })).status).toBe(409);
    expect((await hook(status(shop.tenantId, 'wamid.tardio', 'delivered', { biz_opaque_callback_data: m.id }))).status).toBe(200);
    expect(await one(ana)).toMatchObject({ status: 'delivered', reason: null, provider_id: 'wamid.tardio' });
    expect(await reasons(shop.http, id)).toEqual({ Ana: 'delivered' });
  });
  it('recupera o que ficou preso por queda do processo sem duplicar', async () => {
    const { ana } = await run('Queda', []);
    await api.sql(`UPDATE messages SET status = 'sending', attempted_at = now() - interval '11 minutes' WHERE tenant_customer_id = $1`, [ana.cardId]);
    await recoverStuck(api.db);
    expect((await one(ana)).status).toBe('pending');
    await api.sql(`UPDATE messages SET status = 'sending', attempts = 1, attempted_at = now() - interval '11 minutes' WHERE tenant_customer_id = $1`, [ana.cardId]);
    await recoverStuck(api.db);
    expect(await one(ana)).toMatchObject({ status: 'failed', reason: 'unconfirmed' });
  });
  it('problema na conta segura a fila até reconectar', async () => {
    const { shop, ana } = await run('Conta', [classify(190)]);
    await send();
    expect(ok(await shop.http.get('/tenant/messaging')).connection).toMatchObject({ status: 'error', lastError: '190' });
    await send(later(30));
    expect(await one(ana)).toMatchObject({ status: 'pending', attempts: 0 });
    ok(await shop.http.post('/tenant/messaging/connection/simulator'));
    await send(later(30));
    expect((await one(ana)).status).toBe('sent');
  });
  it('quem parou no WhatsApp perde o consentimento aqui', async () => {
    const { ana } = await run('Parou', [classify(131050)]);
    await send();
    expect(await one(ana)).toMatchObject({ status: 'suppressed', reason: 'provider_opt_out' });
    expect(ok(await ana.http.get(`/me/preferences?cardId=${ana.cardId}`))).toEqual({ marketing: false, operational: true });
  });
});

describe('webhooks', () => {
  const sent = async (label: string) => {
    const { shop, templateId } = await setup(label);
    const ana = await member(shop, 'Ana');
    await approve(shop.http, await draft(shop.http, templateId));
    await runCampaigns(api.db);
    await send();
    return { shop, ana, providerId: (await one(ana)).provider_id as string };
  };
  it('recusa assinatura inválida e responde à verificação', async () => {
    const raw = status(randomUUID(), 'x', 'sent');
    expect((await hook(raw, 'sha256=00')).status).toBe(401);
    expect((await fetch(`${api.base}/webhooks/whatsapp`, { method: 'POST', body: raw })).status).toBe(401);
    const verify = (token: string) => fetch(`${api.base}/webhooks/whatsapp?hub.mode=subscribe&hub.challenge=12345&hub.verify_token=${token}`);
    expect((await verify('errado')).status).toBe(403);
    expect(await (await verify(api.env.WHATSAPP_VERIFY_TOKEN!)).text()).toBe('12345');
  });
  it('ignora repetição e não volta o estado fora de ordem', async () => {
    const { shop, ana, providerId } = await sent('Ordem');
    const read = status(shop.tenantId, providerId, 'read');
    expect(await (await hook(read)).json()).toEqual({ applied: 1, ignored: 0 });
    expect(await (await hook(read)).json()).toEqual({ applied: 0, ignored: 1 });
    await Promise.all([hook(status(shop.tenantId, providerId, 'delivered')), hook(status(shop.tenantId, providerId, 'sent'))]);
    const m = await one(ana);
    expect(m.status).toBe('read');
    expect(m.delivered_at).not.toBeNull();
  });
  it('não altera mensagem de outra empresa', async () => {
    const [a, b] = [await sent('Hook A'), await sent('Hook B')];
    const m = await one(a.ana);
    await hook(status(b.shop.tenantId, a.providerId, 'read', { biz_opaque_callback_data: m.id }));
    await hook(value(b.shop.tenantId, 'messages', { messages: [{ id: 'in-1', from: a.ana.phone.slice(1), type: 'text', text: { body: 'SAIR' } }] }));
    expect((await one(a.ana)).status).toBe('sent');
    expect(ok(await a.ana.http.get(`/me/preferences?cardId=${a.ana.cardId}`)).marketing).toBe(true);
    expect(await (await hook(status(randomUUID(), 'x', 'read'))).json()).toEqual({ applied: 0, ignored: 1 });
  });
  it('SAIR, sem o nono dígito, e a preferência do WhatsApp encerram as ofertas e não os avisos', async () => {
    const { shop, ana } = await sent('Sair');
    const bia = await member(shop, 'Bia');
    const short = `55${ana.phone.slice(3, 5)}${ana.phone.slice(6)}`;
    await hook(value(shop.tenantId, 'messages', { messages: [{ id: 'in-2', from: short, type: 'text', text: { body: ' Sair. ' } }, { id: 'in-3', from: bia.phone.slice(1), type: 'text', text: { body: 'Quero sair com vocês' } }] }));
    expect(ok(await ana.http.get(`/me/preferences?cardId=${ana.cardId}`))).toEqual({ marketing: false, operational: true });
    expect(ok(await bia.http.get(`/me/preferences?cardId=${bia.cardId}`)).marketing).toBe(true);
    await hook(value(shop.tenantId, 'user_preferences', { user_preferences: [{ wa_id: bia.phone.slice(1), category: 'marketing_messages', value: 'stop', timestamp: 1 }] }));
    await hook(value(shop.tenantId, 'user_preferences', { user_preferences: [{ wa_id: bia.phone.slice(1), category: 'marketing_messages', value: 'resume', timestamp: 2 }] }));
    expect(ok(await bia.http.get(`/me/preferences?cardId=${bia.cardId}`)).marketing).toBe(false);
  });
});

describe('avisos operacionais e privacidade', () => {
  it('avisa resgate e estorno sem exigir consentimento de ofertas, uma vez, até o cliente desligar', async () => {
    const shop = await api.shop('Avisos', { target: 2 });
    await api.whatsapp(shop.http);
    const notice = await api.template(shop.http, 'Olá {{nome}}, você retirou {{beneficio}} em {{unidade}} no dia {{data}}. Obrigado.', 'utility');
    const offer = await api.template(shop.http);
    const settings = (templateId: string | null) => shop.http.send('PUT', '/tenant/messaging/settings', { quietStart: 0, quietEnd: 1439, weeklyCap: 1, perMinute: 60, attributionDays: 7, notifications: { redemption_confirmed: templateId, refund_confirmed: null } });
    expect((await settings(offer)).status).toBe(422);
    ok(await settings(notice));
    expect((await shop.http.post(`/tenant/message-templates/${notice}/archive`)).body.code).toBe('TEMPLATE_IN_USE');
    const ana = await member(shop, 'Ana', false);
    const redeem = async () => {
      for (let i = 0; i < 2; i++) ok(await shop.http.post('/tenant/visits', { customerId: ana.cardId, unitId: shop.unitId }));
      const [grant] = await api.sql(`SELECT id FROM reward_grants WHERE tenant_customer_id = $1 AND status = 'available'`, [ana.cardId]);
      const r = ok(await shop.http.post('/tenant/redemptions/reserve', { grantId: grant.id, unitId: shop.unitId }));
      ok(await shop.http.post(`/tenant/redemptions/${r.id}/confirm`, {}));
    };
    await redeem();
    await Promise.all([queueNotifications(api.db), queueNotifications(api.db)]);
    await send();
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0]!.parameters.find((p) => p.name === 'beneficio')!.text).toBe('Corte grátis');
    ok(await ana.http.patch('/me/preferences', { cardId: ana.cardId, operational: false }));
    await redeem();
    await queueNotifications(api.db);
    await send();
    expect(provider.sent).toHaveLength(1);
    expect(await one(ana)).toMatchObject({ status: 'suppressed', reason: 'notifications_off' });
  });
  it('excluir os dados tira da fila e apaga o conteúdo das mensagens', async () => {
    const { shop, templateId } = await setup('Exclusão');
    const ana = await member(shop, 'Ana');
    const id = await draft(shop.http, templateId);
    await approve(shop.http, id);
    await runCampaigns(api.db);
    ok(await shop.http.post(`/tenant/customers/${ana.cardId}/anonymize`, { confirm: 'EXCLUIR', reason: 'Pedido do cliente' }));
    await send();
    expect(provider.sent).toHaveLength(0);
    expect(await one(ana)).toMatchObject({ status: 'suppressed', reason: 'customer_removed', variables: {} });
  });
});
