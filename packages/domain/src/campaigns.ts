/** Campanhas: público, início, fim e cancelamento. O envio em si é da fila de mensagens. */
import type { CampaignAudience, SegmentFilter } from '@club/contracts';
import { hasFeature } from './plans.ts';
import { type campaigns, type Db, Prisma, type Tx } from '@club/db';
import { type Actor, audit, emit } from './index.ts';
import { suppressPending, WORKER } from './messages.ts';
import { ACTIVITY, compileFilter, filterContext } from './segments.ts';

export type AudienceTarget = { segmentId: string | null; unitId: string | null; maxRecipients: number | null };
const CONSENT = Prisma.sql`EXISTS (SELECT 1 FROM consents k WHERE k.tenant_id = c.tenant_id AND k.tenant_customer_id = c.id AND k.purpose = 'marketing' AND k.revoked_at IS NULL)`;

/** Clientes ativos e com telefone confirmado que atendem ao segmento e à unidade. Nulo: segmento arquivado. */
async function audienceWhere(tx: Tx, target: AudienceTarget, timezone: string): Promise<Prisma.Sql | null> {
  const parts = [Prisma.sql`c.anonymized_at IS NULL AND c.status = 'active' AND c.phone IS NOT NULL AND c.confirmed_at IS NOT NULL`];
  if (target.segmentId) {
    const segment = await tx.segments.findUnique({ where: { id: target.segmentId } });
    if (segment?.status !== 'active') return null;
    parts.push(compileFilter(segment.filter as SegmentFilter, await filterContext(tx, timezone)));
  }
  if (target.unitId) parts.push(Prisma.sql`EXISTS (SELECT 1 FROM ${ACTIVITY} s WHERE s.unit_id = ${target.unitId}::uuid)`);
  return Prisma.join(parts, ' AND ');
}

export async function countAudience(tx: Tx, target: AudienceTarget, timezone: string): Promise<CampaignAudience | null> {
  const where = await audienceWhere(tx, target, timezone);
  if (!where) return null;
  const [row] = await tx.$queryRaw<{ matched: number; consented: number }[]>`SELECT count(*)::int AS matched, count(*) FILTER (WHERE ${CONSENT})::int AS consented FROM tenant_customers c WHERE ${where}`;
  const { matched, consented } = row!;
  const eligible = Math.min(consented, target.maxRecipients ?? consented);
  return { matched, withoutConsent: matched - consented, eligible, overLimit: consented - eligible };
}

export async function lockCampaign(tx: Tx, id: string): Promise<campaigns | null> {
  await tx.$queryRaw`SELECT id FROM campaigns WHERE id = ${id}::uuid FOR UPDATE`;
  return tx.campaigns.findUnique({ where: { id } });
}
const note = (tx: Tx, actor: Actor, c: { id: string; tenant_id: string }, event: string, data: Prisma.InputJsonObject = {}) =>
  audit(tx, actor, { tenantId: c.tenant_id, action: `campaign.${event}`, resource: 'campaigns', resourceId: c.id, data });

/** Inicia uma campanha na hora: calcula o segmento, congela o público e enfileira, tudo na mesma transação. */
async function launch(tx: Tx, id: string, timezone: string, now: Date) {
  const campaign = await lockCampaign(tx, id);
  // Outro worker começou, ou alguém pausou, cancelou ou adiou enquanto este esperava.
  if (campaign?.status !== 'scheduled' || campaign.schedule_at! > now) return null;
  const fail = async (reason: string) => {
    await tx.campaigns.update({ where: { id }, data: { status: 'failed', status_reason: reason, finished_at: now } });
    await note(tx, WORKER, campaign, 'failed', { reason });
    await emit(tx, campaign.tenant_id, 'campaign.failed', { campaignId: id, reason });
    return 'failed' as const;
  };
  const template = await tx.message_templates.findUniqueOrThrow({ where: { id: campaign.template_id } });
  if (template.status !== 'approved') return fail('template_unavailable');
  if (!(await tx.messaging_connections.count())) return fail('no_channel');
  if (campaign.coupon_campaign_id) {
    const coupon = await tx.coupon_campaigns.findUniqueOrThrow({ where: { id: campaign.coupon_campaign_id } });
    if (coupon.status !== 'active' || (coupon.ends_at && coupon.ends_at <= now)) return fail('coupon_unavailable');
  }
  const target = { segmentId: campaign.segment_id, unitId: campaign.unit_id, maxRecipients: campaign.max_recipients };
  const where = await audienceWhere(tx, target, timezone);
  const audience = await countAudience(tx, target, timezone);
  if (!where || !audience) return fail('segment_unavailable');
  if (!audience.eligible) return fail('empty_audience');
  // Com limite de envios, entra primeiro quem teve atividade mais recente.
  await tx.$executeRaw`
    WITH chosen AS (
      INSERT INTO campaign_recipients (id, tenant_id, campaign_id, tenant_customer_id, created_at)
      SELECT gen_random_uuid(), c.tenant_id, ${id}::uuid, c.id, ${now} FROM tenant_customers c WHERE ${where} AND ${CONSENT}
      ORDER BY c.last_activity_at DESC NULLS LAST, c.id LIMIT ${audience.eligible}
      ON CONFLICT DO NOTHING RETURNING id, tenant_id, tenant_customer_id)
    INSERT INTO messages (id, tenant_id, tenant_customer_id, purpose, template_id, recipient_id, idempotency_key, created_at, next_attempt_at)
    SELECT gen_random_uuid(), tenant_id, tenant_customer_id, 'marketing', ${template.id}::uuid, id, 'campaign:' || id, ${now}, ${now} FROM chosen`;
  const { eligible: _, ...rest } = audience;
  await tx.campaigns.update({ where: { id }, data: { status: 'running', started_at: now, status_reason: null, audience: rest } });
  await note(tx, WORKER, campaign, 'started', { recipients: audience.eligible });
  return 'started' as const;
}

/** Inicia as agendadas que chegaram na hora e conclui as que terminaram a fila. */
export async function runCampaigns(db: Db, now = new Date()) {
  const totals = { started: 0, failed: 0, completed: 0 };
  const due = await db.system((tx) => tx.$queryRaw<{ id: string; tenant_id: string; timezone: string }[]>`
    SELECT k.id, k.tenant_id, t.timezone FROM campaigns k JOIN tenants t ON t.id = k.tenant_id WHERE k.status = 'scheduled' AND k.schedule_at <= ${now} AND t.status IN ('trial', 'active') AND ${hasFeature('campaigns')} ORDER BY k.schedule_at LIMIT 50`);
  for (const c of due) {
    const result = await db.tenant(c.tenant_id, (tx) => launch(tx, c.id, c.timezone, now), 60_000);
    if (result) totals[result]++;
  }
  const finished = await db.system((tx) => tx.$queryRaw<{ id: string; tenant_id: string }[]>`
    SELECT k.id, k.tenant_id FROM campaigns k WHERE k.status = 'running' AND NOT EXISTS (SELECT 1 FROM campaign_recipients r WHERE r.campaign_id = k.id AND r.status IN ('pending', 'sending')) LIMIT 200`);
  for (const c of finished) {
    await db.tenant(c.tenant_id, async (tx) => {
      const { count } = await tx.campaigns.updateMany({ where: { id: c.id, status: 'running' }, data: { status: 'completed', finished_at: now } });
      if (!count) return;
      await note(tx, WORKER, c, 'completed');
      await emit(tx, c.tenant_id, 'campaign.completed', { campaignId: c.id });
      totals.completed++;
    });
  }
  return totals;
}

/** Cancela o que ainda não saiu. Mensagem já entregue ao provedor não volta. A campanha deve estar travada. */
export async function cancelCampaign(tx: Tx, campaign: campaigns, actor: Actor) {
  await tx.campaigns.update({ where: { id: campaign.id }, data: { status: 'cancelled', finished_at: new Date() } });
  const stopped = await suppressPending(tx, { recipient: { campaign_id: campaign.id } }, 'campaign_cancelled');
  await note(tx, actor, campaign, 'cancelled', { stopped });
  return stopped;
}
