/**
 * Fila durável de mensagens no PostgreSQL. O Redis só acorda o worker: se ele cair, nada se perde.
 * Cada mensagem sai no máximo uma vez. Consentimento e regras são conferidos de novo logo antes do provedor.
 */
import { MARKETING_FOOTER, renderTemplate, type SendStats, type Variable, variablesIn } from '@club/contracts';
import { type Db, type message_status, type messages, type messaging_settings, Prisma, type template_category, type Tx } from '@club/db';
import { type Actor, audit, shortCode } from './index.ts';
import { entitlementsOf, roomFor } from './plans.ts';
import { ACTIVITY } from './segments.ts';
import { lockCustomer } from './value.ts';
import { type Account, classify, CloudWhatsApp, ProviderError, type SendResult, signWebhook, SimulatedWhatsApp, statusPayload, type TemplateMessage, unseal, type WhatsAppProvider } from './whatsapp.ts';

const MINUTE = 60_000;
const DAY = 86_400_000;
export const MAX_SENDS = 5;
export const WORKER: Actor = { type: 'system', id: null, requestId: 'worker' };
export type Channel = { provider: WhatsAppProvider; cardUrl: string; credentialsKey: string | undefined };

type ChannelEnv = { WHATSAPP_PROVIDER: 'dev' | 'cloud' | 'off'; WHATSAPP_API_VERSION: string; WHATSAPP_APP_SECRET?: string | undefined; CREDENTIALS_KEY?: string | undefined; API_URL: string; CARD_URL: string };
/** Canal configurado no ambiente. O simulador devolve os status pelo mesmo webhook assinado que a Meta usaria. */
export function channelFrom(env: ChannelEnv): Channel | null {
  if (env.WHATSAPP_PROVIDER === 'off') return null;
  const common = { cardUrl: env.CARD_URL, credentialsKey: env.CREDENTIALS_KEY };
  if (env.WHATSAPP_PROVIDER === 'cloud') return { ...common, provider: new CloudWhatsApp(env.WHATSAPP_API_VERSION) };
  return {
    ...common,
    provider: new SimulatedWhatsApp((account, message, providerId, statuses) => void (async () => {
      for (const status of statuses) {
        await new Promise((r) => setTimeout(r, 500));
        const raw = statusPayload(account.phoneNumberId, [{ id: providerId, status, timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: message.to.slice(1), biz_opaque_callback_data: message.id }]);
        await fetch(`${env.API_URL}/v1/webhooks/whatsapp`, { method: 'POST', body: raw, headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': signWebhook(env.WHATSAPP_APP_SECRET!, raw) } });
      }
    })().catch(() => undefined)),
  };
}
export type Notifications = Partial<Record<string, { templateId: string; since: string }>>;
type Values = Partial<Record<Variable, string>>;

export async function messagingSettings(tx: Tx, tenantId: string): Promise<messaging_settings> {
  await tx.messaging_settings.createMany({ data: { tenant_id: tenantId }, skipDuplicates: true });
  return tx.messaging_settings.findUniqueOrThrow({ where: { tenant_id: tenantId } });
}

/** Próximo instante em que uma oferta pode sair, no fuso da empresa. Início igual ao fim: sem silêncio. */
export function nextAllowed(now: Date, timezone: string, quietStart: number, quietEnd: number): Date {
  const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now).split(':').map(Number) as [number, number];
  const minute = h * 60 + m;
  const quiet = quietStart < quietEnd ? minute >= quietStart && minute < quietEnd : quietStart > quietEnd && (minute >= quietStart || minute < quietEnd);
  if (!quiet) return now;
  return new Date(Math.floor(now.getTime() / MINUTE) * MINUTE + ((quietEnd - minute + 1440) % 1440) * MINUTE);
}

// ---------- Estado ----------
export type NewMessage = {
  tenantId: string; customerId: string; templateId: string; purpose: template_category; key: string; variables?: Values; recipientId?: string; runId?: string; now: Date; expiresAt?: Date | null;
};
export const queueMessage = (tx: Tx, m: NewMessage) => tx.messages.createMany({
  data: {
    tenant_id: m.tenantId, tenant_customer_id: m.customerId, template_id: m.templateId, purpose: m.purpose, idempotency_key: m.key, variables: m.variables ?? {}, recipient_id: m.recipientId ?? null, run_id: m.runId ?? null,
    created_at: m.now, next_attempt_at: m.now, expires_at: m.expiresAt ?? null,
  }, skipDuplicates: true,
});

/** Muda a mensagem e o destinatário da campanha juntos. `from`: só vale se ainda estiver nesse estado. */
async function change(tx: Tx, id: string, from: message_status[], data: Prisma.messagesUncheckedUpdateManyInput): Promise<boolean> {
  const [row] = await tx.messages.updateManyAndReturn({ where: { id, status: { in: from } }, data });
  if (row?.recipient_id) await tx.campaign_recipients.update({ where: { id: row.recipient_id }, data: { status: row.status, reason: row.reason } });
  return Boolean(row);
}
const suppress = (tx: Tx, id: string, reason: string) => change(tx, id, ['pending', 'sending'], { status: 'suppressed', reason, attempted_at: null });
/** Tira da fila tudo que ainda não saiu. */
export async function suppressPending(tx: Tx, where: Prisma.messagesWhereInput, reason: string): Promise<number> {
  const rows = await tx.messages.updateManyAndReturn({ where: { ...where, status: 'pending' }, data: { status: 'suppressed', reason } });
  const recipients = rows.flatMap((r) => r.recipient_id ?? []);
  if (recipients.length) await tx.campaign_recipients.updateMany({ where: { id: { in: recipients } }, data: { status: 'suppressed', reason } });
  return rows.length;
}

/** Revoga o consentimento de ofertas e esvazia a fila de ofertas do cliente. Avisos operacionais continuam. */
export async function revokeMarketing(tx: Tx, tenantId: string, customerId: string, actor: Actor, via: string): Promise<boolean> {
  const { count } = await tx.consents.updateMany({ where: { tenant_customer_id: customerId, purpose: 'marketing', revoked_at: null }, data: { revoked_at: new Date() } });
  await suppressPending(tx, { tenant_customer_id: customerId, purpose: 'marketing' }, 'no_consent');
  if (count) await audit(tx, actor, { tenantId, action: 'consent.marketing', resource: 'consents', resourceId: customerId, data: { granted: false, via } });
  return count > 0;
}
const hasConsent = async (tx: Tx, customerId: string) => (await tx.consents.count({ where: { tenant_customer_id: customerId, purpose: 'marketing', revoked_at: null } })) > 0;

// ---------- Envio ----------
/** Reserva para envio o que cabe no limite por minuto. A trava nas regras da empresa serializa workers paralelos. */
async function claim(db: Db, tenantId: string, now: Date): Promise<string[]> {
  return db.tenant(tenantId, async (tx) => {
    await messagingSettings(tx, tenantId);
    const [settings] = await tx.$queryRaw<{ per_minute: number }[]>`SELECT per_minute FROM messaging_settings WHERE tenant_id = ${tenantId}::uuid FOR UPDATE`;
    const recent = await tx.messages.count({ where: { attempted_at: { gt: new Date(now.getTime() - MINUTE) } } });
    const plan = await entitlementsOf(tx, tenantId);
    // Sem WhatsApp no plano ou com o limite do mês atingido, as mensagens esperam na fila.
    if (!plan.features.has('whatsapp')) return [];
    const room = Math.min(settings!.per_minute - recent, 100, await roomFor(tx, tenantId, 'messagesPerMonth'));
    if (room <= 0) return [];
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE messages SET status = 'sending', attempted_at = ${now} WHERE id IN (
        SELECT m.id FROM messages m LEFT JOIN campaign_recipients r ON r.id = m.recipient_id LEFT JOIN campaigns k ON k.id = r.campaign_id
        WHERE m.tenant_id = ${tenantId}::uuid AND m.status = 'pending' AND m.next_attempt_at <= ${now} AND (k.id IS NULL OR k.status = 'running')
        ORDER BY (m.purpose = 'utility') DESC, m.next_attempt_at, m.id LIMIT ${room} FOR UPDATE OF m SKIP LOCKED) RETURNING id`;
    return rows.map((r) => r.id);
  });
}

type Ready = { account: Account; message: TemplateMessage };
/** Última conferência. Devolve nulo quando a mensagem não deve sair agora ou nunca. */
async function prepare(tx: Tx, tenantId: string, id: string, channel: Channel, now: Date): Promise<Ready | null> {
  const found = await tx.messages.findUniqueOrThrow({ where: { id } });
  // Trava o cliente: duas ofertas ao mesmo tempo não furam o limite semanal.
  const customer = (await lockCustomer(tx, found.tenant_customer_id))!;
  const m = await tx.messages.findUniqueOrThrow({ where: { id }, include: { template: true, recipient: { include: { campaign: true } }, run: { include: { rule: true } } } });
  if (m.status !== 'sending') return null;
  const stop = async (reason: string) => { await suppress(tx, id, reason); return null; };
  const wait = async (until: Date) => { await change(tx, id, ['sending'], { status: 'pending', next_attempt_at: until, attempted_at: null }); return null; };

  if (customer.anonymized_at) return stop('customer_removed');
  if (customer.status !== 'active' || !customer.phone) return stop('customer_inactive');
  // O número pode ser de outra pessoa até a loja confirmar.
  if (!customer.confirmed_at) return stop('customer_unconfirmed');
  if (m.expires_at && m.expires_at <= now) return stop('expired');
  if (m.recipient?.campaign.status === 'cancelled') return stop('campaign_cancelled');
  if (m.recipient && m.recipient.campaign.status !== 'running') return wait(now);
  if (m.run && m.run.rule.status !== 'active') return stop('automation_stopped');
  const plan = await entitlementsOf(tx, tenantId);
  if ((m.recipient && !plan.features.has('campaigns')) || (m.run && !plan.features.has('automations'))) return wait(new Date(now.getTime() + 60 * MINUTE));
  if (m.template.status !== 'approved') return stop('template_unavailable');
  const settings = await messagingSettings(tx, tenantId);
  const tenant = await tx.tenants.findUniqueOrThrow({ where: { id: tenantId } });
  // Aviso que a Meta reclassificou como marketing passa a exigir consentimento.
  const purpose = m.purpose === 'marketing' || m.template.category === 'marketing' ? 'marketing' : 'utility';
  if (purpose === 'marketing') {
    if (!(await hasConsent(tx, customer.id))) return stop('no_consent');
    const [recent] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM messages WHERE tenant_customer_id = ${customer.id}::uuid AND id <> ${id}::uuid AND purpose = 'marketing'
        AND ((status IN ('sent', 'delivered', 'read') AND sent_at > ${new Date(now.getTime() - 7 * DAY)}) OR (status = 'sending' AND attempts > 0))`;
    if (recent!.n >= settings.weekly_cap) return stop('frequency_cap');
    const allowed = nextAllowed(now, tenant.timezone, settings.quiet_start, settings.quiet_end);
    if (allowed > now) return wait(allowed);
  } else if (customer.notifications_off_at) return stop('notifications_off');

  const connection = await tx.messaging_connections.findUnique({ where: { tenant_id: tenantId } });
  if (connection?.status !== 'active' || connection.provider !== channel.provider.name) return wait(new Date(now.getTime() + 5 * MINUTE));

  const values: Values = { ...(m.variables as Values), nome: firstName(customer.name), empresa: tenant.name, link: `${channel.cardUrl}/c/${tenant.public_code}` };
  const couponId = m.recipient?.campaign.coupon_campaign_id;
  if (m.recipient && couponId) {
    const code = await campaignCoupon(tx, tenantId, couponId, m.recipient.id, customer.id, now);
    if (!code) return stop('coupon_unavailable');
    values.cupom = code;
  }
  const names = variablesIn(m.template.body) as Variable[];
  if (names.some((n) => !values[n])) return stop('template_unavailable');
  await tx.messages.update({ where: { id }, data: { attempts: { increment: 1 }, purpose, variables: { ...(m.variables as Values), ...(values.cupom && { cupom: values.cupom }) } } });
  return {
    account: accountOf(connection, channel),
    message: { id, to: customer.phone, template: m.template.provider_name!, language: m.template.language, parameters: names.map((name) => ({ name, text: values[name]!.replace(/\s+/g, ' ').slice(0, 200) })) },
  };
}
export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? name;
export const accountOf = (c: { tenant_id: string; phone_number_id: string; waba_id: string | null; secret: string | null }, channel: Pick<Channel, 'credentialsKey'>): Account => ({
  phoneNumberId: c.phone_number_id, wabaId: c.waba_id, token: c.secret && unseal(channel.credentialsKey ?? '', c.tenant_id, c.secret),
});

/** Código do cupom para este destinatário. O individual nasce aqui, só para quem vai mesmo receber, e a nova tentativa reaproveita. */
async function campaignCoupon(tx: Tx, tenantId: string, campaignId: string, recipientId: string, customerId: string, now: Date): Promise<string | null> {
  const campaign = await tx.coupon_campaigns.findUniqueOrThrow({ where: { id: campaignId } });
  if (campaign.status !== 'active' || (campaign.ends_at && campaign.ends_at <= now)) return null;
  if (campaign.mode === 'public') return (await tx.coupons.findFirst({ where: { campaign_id: campaignId, status: 'active' } }))?.code ?? null;
  const existing = await tx.coupons.findFirst({ where: { recipient_id: recipientId } });
  return (existing ?? (await tx.coupons.create({ data: { tenant_id: tenantId, campaign_id: campaignId, code: shortCode(10), max_uses: 1, tenant_customer_id: customerId, recipient_id: recipientId } }))).code;
}

async function record(tx: Tx, tenantId: string, id: string, result: SendResult, now: Date) {
  const { tenant_customer_id } = await tx.messages.findUniqueOrThrow({ where: { id } });
  // Ordem única de travas: cliente, depois mensagem.
  await lockCustomer(tx, tenant_customer_id);
  const { attempts } = await tx.messages.findUniqueOrThrow({ where: { id } });
  const fail = (reason: string, code: number | null = null) => change(tx, id, ['sending'], { status: 'failed', reason, provider_code: code, failed_at: now });
  const later = (ms: number) => ({ status: 'pending' as const, attempted_at: null, next_attempt_at: new Date(now.getTime() + ms) });
  switch (result.kind) {
    case 'accepted':
      // O webhook pode ter chegado antes desta linha: aí o estado já avançou e só falta o identificador.
      if (!(await change(tx, id, ['sending'], { status: 'sent', sent_at: now, provider_id: result.providerId, reason: null, provider_code: null }))) {
        await tx.messages.updateMany({ where: { id, provider_id: null }, data: { provider_id: result.providerId } });
      }
      return 'sent';
    case 'temporary':
      if (attempts >= MAX_SENDS) { await fail('temporary', result.code); return 'failed'; }
      await change(tx, id, ['sending'], { ...later(4 ** (attempts - 1) * MINUTE), provider_code: result.code });
      return 'retry';
    case 'unconfirmed': await fail('unconfirmed'); return 'failed';
    case 'account':
      await tx.messaging_connections.updateMany({ where: { tenant_id: tenantId }, data: { status: 'error', last_error: String(result.code) } });
      await change(tx, id, ['sending'], { ...later(5 * MINUTE), provider_code: result.code, attempts: { decrement: 1 } });
      return 'retry';
    case 'rejected':
      if (result.reason === 'provider_opt_out') {
        await change(tx, id, ['sending'], { status: 'suppressed', reason: result.reason, provider_code: result.code });
        await revokeMarketing(tx, tenantId, tenant_customer_id, WORKER, 'whatsapp');
        return 'failed';
      }
      await fail(result.reason, result.code);
      return 'failed';
  }
}

/** Envia o que está na hora. Pode rodar em paralelo e depois de um reinício. */
export async function dispatchMessages(db: Db, channel: Channel, now = new Date()) {
  const totals = { sent: 0, retry: 0, failed: 0, held: 0 };
  const tenants = await db.system((tx) => tx.$queryRaw<{ tenant_id: string }[]>`
    SELECT DISTINCT m.tenant_id FROM messages m JOIN tenants t ON t.id = m.tenant_id JOIN messaging_connections x ON x.tenant_id = m.tenant_id
    WHERE m.status = 'pending' AND m.next_attempt_at <= ${now} AND t.status IN ('trial', 'active') AND x.status = 'active' AND x.provider = ${channel.provider.name} LIMIT 200`);
  for (const { tenant_id: tenantId } of tenants) {
    const ids = await claim(db, tenantId, now);
    for (let i = 0; i < ids.length; i += 5) {
      await Promise.all(ids.slice(i, i + 5).map(async (id) => {
        const ready = await db.tenant(tenantId, (tx) => prepare(tx, tenantId, id, channel, now));
        if (!ready) { totals.held++; return; }
        const result = await channel.provider.send(ready.account, ready.message).catch((): SendResult => ({ kind: 'unconfirmed' }));
        totals[await db.tenant(tenantId, (tx) => record(tx, tenantId, id, result, now))]++;
      }));
    }
  }
  return totals;
}

/** Processo que caiu no meio de um envio: o que nem chegou ao provedor volta à fila; o que pode ter saído não se repete. */
export async function recoverStuck(db: Db, now = new Date()) {
  const stuck = await db.system((tx) => tx.messages.findMany({ where: { status: 'sending', attempted_at: { lte: new Date(now.getTime() - 10 * MINUTE) } }, take: 200, select: { id: true, tenant_id: true, attempts: true } }));
  for (const m of stuck) {
    await db.tenant(m.tenant_id, (tx) => change(tx, m.id, ['sending'], m.attempts === 0
      ? { status: 'pending', attempted_at: null, next_attempt_at: now } : { status: 'failed', reason: 'unconfirmed', failed_at: now }));
  }
  return stuck.length;
}

/** Avisos operacionais de resgates e estornos. Só acontecimentos depois de ligar o aviso, com até um dia. */
export async function queueNotifications(db: Db, now = new Date()) {
  const rows = await db.system((tx) => tx.$queryRaw<{ tenant_id: string; notifications: Notifications; timezone: string }[]>`
    SELECT s.tenant_id, s.notifications, t.timezone FROM messaging_settings s JOIN tenants t ON t.id = s.tenant_id WHERE s.notifications <> '{}'::jsonb AND t.status IN ('trial', 'active')`);
  let queued = 0;
  for (const s of rows) {
    const from = (kind: string) => new Date(Math.max(Date.parse(s.notifications[kind]!.since), now.getTime() - DAY));
    await db.tenant(s.tenant_id, async (tx) => {
      const add = async (kind: string, events: { id: string; customer_id: string; unit: string; at: Date; benefit?: string }[]) => {
        for (const e of events) {
          const { count } = await queueMessage(tx, {
            tenantId: s.tenant_id, customerId: e.customer_id, templateId: s.notifications[kind]!.templateId, purpose: 'utility', key: `${kind}:${e.id}`, now, expiresAt: new Date(now.getTime() + DAY),
            variables: { unidade: e.unit, data: formatDay(e.at, s.timezone), ...(e.benefit && { beneficio: e.benefit }) },
          });
          queued += count;
        }
      };
      if (s.notifications.redemption_confirmed) {
        await add('redemption_confirmed', await tx.$queryRaw`
          SELECT r.id, r.tenant_customer_id AS customer_id, u.name AS unit, r.closed_at AS at, g.reward_snapshot->>'name' AS benefit
          FROM redemptions r JOIN reward_grants g ON g.id = r.grant_id JOIN units u ON u.id = r.unit_id
          WHERE r.status = 'confirmed' AND r.closed_at >= ${from('redemption_confirmed')} AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.tenant_id = r.tenant_id AND m.idempotency_key = 'redemption_confirmed:' || r.id) LIMIT 200`);
      }
      if (s.notifications.refund_confirmed) {
        await add('refund_confirmed', await tx.$queryRaw`
          SELECT f.id, p.tenant_customer_id AS customer_id, u.name AS unit, f.created_at AS at FROM refunds f JOIN purchases p ON p.id = f.purchase_id JOIN units u ON u.id = p.unit_id
          WHERE f.created_at >= ${from('refund_confirmed')} AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.tenant_id = f.tenant_id AND m.idempotency_key = 'refund_confirmed:' || f.id) LIMIT 200`);
      }
    });
  }
  return queued;
}
export const formatDay = (at: Date, timezone: string) => new Intl.DateTimeFormat('pt-BR', { timeZone: timezone, dateStyle: 'short' }).format(at).replace(/\/(\d{2})$/, '/20$1');

/** Atualiza a situação dos modelos enviados à Meta: em análise, a cada 5 minutos; os demais, a cada 6 horas. */
export async function syncTemplates(db: Db, channel: Channel, now = new Date()) {
  const due = await db.system((tx) => tx.message_templates.findMany({
    where: { provider_ref: { not: null }, OR: [{ status: 'pending', updated_at: { lte: new Date(now.getTime() - 5 * MINUTE) } }, { status: { in: ['approved', 'paused'] }, updated_at: { lte: new Date(now.getTime() - 6 * 60 * MINUTE) } }] },
    take: 100, select: { id: true, tenant_id: true },
  }));
  let changed = 0;
  for (const t of due) if (await syncTemplate(db, channel, t.tenant_id, t.id).catch((e) => { if (e instanceof ProviderError) return false; throw e; })) changed++;
  return changed;
}
export async function syncTemplate(db: Db, channel: Channel, tenantId: string, id: string): Promise<boolean> {
  const { template, connection } = await db.tenant(tenantId, async (tx) => ({
    template: await tx.message_templates.findUniqueOrThrow({ where: { id } }), connection: await tx.messaging_connections.findUnique({ where: { tenant_id: tenantId } }),
  }));
  if (!template.provider_ref || template.status === 'archived' || !connection || connection.provider !== channel.provider.name) return false;
  const remote = await channel.provider.templateState(accountOf(connection, channel), template.provider_ref);
  return db.tenant(tenantId, async (tx) => {
    await tx.message_templates.updateMany({ where: { id, status: { not: 'archived' } }, data: { status: remote.status, category: remote.category, status_reason: remote.reason, updated_at: new Date() } });
    const changed = remote.status !== template.status || remote.category !== template.category;
    if (changed) await audit(tx, WORKER, { tenantId, action: 'template.status', resource: 'message_templates', resourceId: id, data: { status: remote.status, category: remote.category } });
    return changed;
  });
}

// ---------- Webhooks ----------
const STOP_WORDS = new Set(['SAIR', 'PARAR', 'PARE', 'STOP', 'CANCELAR', 'DESCADASTRAR', 'REMOVER']);
const isStop = (text: string) => STOP_WORDS.has(text.normalize('NFD').replace(/[^\p{L}\s]/gu, '').trim().toUpperCase());
/** O WhatsApp pode informar celulares brasileiros sem o nono dígito. */
export function phoneForms(waId: string): string[] {
  const br = /^55(\d{2})9?(\d{8})$/.exec(waId);
  return br ? [`+55${br[1]}9${br[2]}`, `+55${br[1]}${br[2]}`] : [`+${waId}`];
}
const object = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const list = (v: unknown) => (Array.isArray(v) ? v.map(object) : []);
const str = (v: unknown) => (typeof v === 'string' && v.length <= 300 ? v : typeof v === 'number' ? String(v) : undefined);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Aplica um webhook já autenticado. Repetição e ordem trocada não alteram o resultado. */
export async function applyWebhook(db: Db, payload: unknown) {
  const totals = { applied: 0, ignored: 0 };
  for (const entry of list(object(payload).entry)) {
    for (const { field, value: raw } of list(entry.changes)) {
      const value = object(raw);
      const number = str(object(value.metadata).phone_number_id);
      const connection = number && (await db.system((tx) => tx.messaging_connections.findUnique({ where: { phone_number_id: number } })));
      if (!connection) { totals.ignored++; continue; }
      const tenantId = connection.tenant_id;
      const once = async (key: string, fn: (tx: Tx) => Promise<unknown>) => {
        const done = await db.tenant(tenantId, async (tx) => {
          const { count } = await tx.webhook_events.createMany({ data: { tenant_id: tenantId, dedupe_key: key, provider: connection.provider }, skipDuplicates: true });
          if (count) await fn(tx);
          return count > 0;
        });
        totals[done ? 'applied' : 'ignored']++;
      };
      if (field === 'messages') {
        for (const s of list(value.statuses)) if (str(s.id) && str(s.status)) await once(`status:${str(s.id)}:${str(s.status)}`, (tx) => applyStatus(tx, tenantId, s));
        for (const m of list(value.messages)) {
          const text = str(object(m.text).body) ?? str(object(m.button).text) ?? '';
          if (str(m.id) && isStop(text)) await once(`message:${str(m.id)}`, (tx) => optOut(tx, tenantId, str(m.from), str(m.from_user_id)));
        }
      } else if (field === 'user_preferences') {
        // "resume" não recria o consentimento: ele é dado no cartão, com o aviso vigente.
        for (const p of list(value.user_preferences)) {
          if (p.category === 'marketing_messages' && p.value === 'stop') await once(`preference:${str(p.wa_id) ?? str(p.user_id)}:${str(p.timestamp)}`, (tx) => optOut(tx, tenantId, str(p.wa_id), str(p.user_id)));
        }
      }
    }
  }
  return totals;
}

async function optOut(tx: Tx, tenantId: string, waId: string | undefined, userId: string | undefined) {
  const or = [...(waId && /^\d{8,15}$/.test(waId) ? [{ phone: { in: phoneForms(waId) } }] : []), ...(userId ? [{ whatsapp_user_id: userId }] : [])];
  if (!or.length) return;
  for (const c of await tx.tenant_customers.findMany({ where: { OR: or }, select: { id: true }, orderBy: { id: 'asc' } })) {
    await lockCustomer(tx, c.id);
    await revokeMarketing(tx, tenantId, c.id, { type: 'customer', id: null, requestId: 'whatsapp' }, 'whatsapp');
  }
}

async function applyStatus(tx: Tx, tenantId: string, s: Record<string, unknown>) {
  const [providerId, status, own] = [str(s.id)!, str(s.status)!, str(s.biz_opaque_callback_data)];
  // O dado próprio liga o status à mensagem mesmo quando a resposta do envio se perdeu.
  const found = await tx.messages.findFirst({ where: own && UUID.test(own) ? { id: own, OR: [{ provider_id: null }, { provider_id: providerId }] } : { provider_id: providerId } });
  if (!found) return;
  await lockCustomer(tx, found.tenant_customer_id);
  await tx.$queryRaw`SELECT id FROM messages WHERE id = ${found.id}::uuid FOR UPDATE`;
  const m: messages = await tx.messages.findUniqueOrThrow({ where: { id: found.id } });
  const seconds = Number(str(s.timestamp));
  const at = Number.isFinite(seconds) && seconds > 0 ? new Date(Math.min(seconds * 1000, Date.now())) : new Date();
  const userId = str(s.recipient_user_id);
  if (userId && /^[A-Z]{2}\.[A-Za-z0-9.]{1,140}$/.test(userId)) await tx.tenant_customers.updateMany({ where: { id: m.tenant_customer_id, anonymized_at: null }, data: { whatsapp_user_id: userId } });

  if (status === 'failed') {
    const code = Number(str(object(list(s.errors)[0]).code) ?? Number.NaN);
    const result = Number.isInteger(code) ? classify(code) : null;
    const reason = result?.kind === 'rejected' ? result.reason : result?.kind === 'temporary' ? 'temporary' : 'rejected';
    await change(tx, m.id, ['pending', 'sending', 'sent'], { status: reason === 'provider_opt_out' ? 'suppressed' : 'failed', reason, provider_id: providerId, provider_code: result ? code : null, failed_at: at });
    if (reason === 'provider_opt_out') await revokeMarketing(tx, tenantId, m.tenant_customer_id, WORKER, 'whatsapp');
    if (result?.kind === 'account') await tx.messaging_connections.updateMany({ where: { tenant_id: tenantId }, data: { status: 'error', last_error: String(code) } });
    return;
  }
  // Só avança. "Entregue" que chega depois de "lida" completa a data sem voltar o estado.
  const rank = { sent: 1, delivered: 2, read: 3 }[status];
  if (!rank) return;
  const current = { sent: 1, delivered: 2, read: 3 }[m.status as string] ?? 0;
  const next = (['sent', 'delivered', 'read'] as const)[Math.max(rank, current) - 1]!;
  await change(tx, m.id, [m.status], {
    status: next, reason: null, provider_code: null, provider_id: providerId, sent_at: m.sent_at ?? at, failed_at: null,
    ...(rank >= 2 && { delivered_at: rank === 2 ? at : (m.delivered_at ?? at) }), ...(rank === 3 && { read_at: at }),
  });
}

// ---------- Histórico e números ----------
export const messageText = (body: string, category: string, variables: unknown, name: string, empresa: string, link: string) =>
  `${renderTemplate(body, { ...(variables as Values), nome: firstName(name), empresa, link })}${category === 'marketing' ? `\n\n${MARKETING_FOOTER}` : ''}`;

export const NO_STATS: SendStats = { recipients: 0, pending: 0, sent: 0, delivered: 0, read: 0, failed: 0, suppressed: 0, returned: 0, salesCents: 0, couponUses: 0, discountCents: 0, optOuts: 0 };
export const addStats = (a: SendStats, b: SendStats) => Object.fromEntries(Object.keys(NO_STATS).map((k) => [k, a[k as keyof SendStats] + b[k as keyof SendStats]])) as SendStats;

/**
 * Números por campanha ou automação. Uma visita, compra ou descadastro é atribuído só à última mensagem recebida antes dele,
 * dentro da janela. `filter` usa o apelido `x` (source_id, created_at).
 */
export async function sendStats(tx: Tx, source: 'campaign' | 'automation', filter: Prisma.Sql): Promise<Map<string, SendStats>> {
  const id = source === 'campaign' ? Prisma.sql`x.campaign_id` : Prisma.sql`x.rule_id`;
  const rows = await tx.$queryRaw<(SendStats & { id: string })[]>`
    WITH every AS (
      SELECT m.*, r.campaign_id, u.rule_id, k.coupon_campaign_id, coalesce(k.attribution_days, s.attribution_days, 7) AS days,
        lead(m.sent_at) OVER (PARTITION BY m.tenant_customer_id ORDER BY m.sent_at NULLS LAST, m.id) AS next_at
      FROM messages m LEFT JOIN campaign_recipients r ON r.id = m.recipient_id LEFT JOIN campaigns k ON k.id = r.campaign_id LEFT JOIN automation_runs u ON u.id = m.run_id LEFT JOIN messaging_settings s ON s.tenant_id = m.tenant_id
      WHERE m.recipient_id IS NOT NULL OR m.run_id IS NOT NULL
    ), x AS (SELECT e.*, least(e.sent_at + make_interval(days => e.days), coalesce(e.next_at, 'infinity')) AS until FROM every e)
    SELECT ${id} AS id, count(*)::int AS recipients, count(*) FILTER (WHERE x.status IN ('pending', 'sending'))::int AS pending,
      count(*) FILTER (WHERE x.status IN ('sent', 'delivered', 'read'))::int AS sent, count(*) FILTER (WHERE x.status IN ('delivered', 'read'))::int AS delivered, count(*) FILTER (WHERE x.status = 'read')::int AS read,
      count(*) FILTER (WHERE x.status = 'failed')::int AS failed, count(*) FILTER (WHERE x.status = 'suppressed')::int AS suppressed,
      count(*) FILTER (WHERE a.n > 0)::int AS returned, coalesce(sum(p.cents), 0)::float8 AS "salesCents",
      coalesce(sum(g.n), 0)::int AS "couponUses", coalesce(sum(g.cents), 0)::float8 AS "discountCents", coalesce(sum(o.n), 0)::int AS "optOuts"
    FROM x JOIN tenant_customers c ON c.id = x.tenant_customer_id
      LEFT JOIN LATERAL (SELECT count(*) AS n FROM ${ACTIVITY} v WHERE v.at > x.sent_at AND v.at <= x.until) a ON TRUE
      LEFT JOIN LATERAL (SELECT sum(b.net_cents - coalesce((SELECT sum(f.cash_cents) FROM refunds f WHERE f.purchase_id = b.id), 0)) AS cents FROM purchases b
        WHERE b.tenant_customer_id = c.id AND b.confirmed_at > x.sent_at AND b.confirmed_at <= x.until) p ON TRUE
      LEFT JOIN LATERAL (SELECT count(*) AS n, sum(w.discount_cents) AS cents FROM coupon_usages w JOIN coupons q ON q.id = w.coupon_id
        WHERE w.tenant_customer_id = c.id AND w.status = 'confirmed' AND w.closed_at > x.sent_at AND w.closed_at <= x.until
          AND (q.recipient_id = x.recipient_id OR q.automation_run_id = x.run_id OR (q.tenant_customer_id IS NULL AND q.campaign_id = x.coupon_campaign_id))) g ON TRUE
      LEFT JOIN LATERAL (SELECT count(*) AS n FROM consents k WHERE k.tenant_customer_id = c.id AND k.purpose = 'marketing' AND k.revoked_at > x.sent_at AND k.revoked_at <= x.until AND c.anonymized_at IS NULL) o ON TRUE
    WHERE ${id} IS NOT NULL AND ${filter} GROUP BY 1`;
  return new Map(rows.map(({ id: key, ...stats }) => [key, stats]));
}
