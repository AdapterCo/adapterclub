/** Campanhas: rascunho, prévia, aprovação, acompanhamento e relatório de desempenho. */
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type Campaign, campaignAction, campaignInput, type CampaignInput, type CampaignPreview, type CampaignRecipient, campaignSchedule, exampleValues, MARKETING_FOOTER, overviewQuery, type Page, recipientQuery,
  renderTemplate, type SendReport, type SendStats,
} from '@club/contracts';
import { type campaigns, Db, Prisma, type Tx } from '@club/db';
import { addStats, cancelCampaign, countAudience, lockCampaign, messagingSettings, nextAllowed, NO_STATS, sendStats } from '@club/domain';
import type { z } from 'zod';
import { assertUnit, Ctx, Requires, Staff, type TenantCtx } from './access.ts';
import { audit, conflict, cursorFilter, dayWindow, Doc, ENV, type Env, forbidden, Id, invalid, iso, notFound, page, rateLimit, Zod } from './core.ts';
import { checkVariables, wholeCompany } from './messaging.ts';

const DAY = 86_400_000;
/** Campanha da empresa toda exige atuar em todas as unidades. */
function assertScope(ctx: TenantCtx, unitId: string | null) {
  if (unitId) assertUnit(ctx, unitId);
  else wholeCompany(ctx);
}
const visible = (ctx: TenantCtx): Prisma.campaignsWhereInput => (ctx.allUnits ? {} : { unit_id: { in: ctx.unitIds } });
const include = { template: true, segment: true, unit: true, coupon: true } satisfies Prisma.campaignsInclude;
type Full = Prisma.campaignsGetPayload<{ include: typeof include }>;

@ApiTags('Campanhas')
@Controller('tenant/campaigns')
export class CampaignsController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env) {}

  private view = (c: Full, stats: SendStats | undefined): Campaign => ({
    id: c.id, name: c.name, objective: c.objective, templateId: c.template_id, segmentId: c.segment_id, unitId: c.unit_id, couponCampaignId: c.coupon_campaign_id, maxRecipients: c.max_recipients,
    status: c.status, statusReason: c.status_reason, scheduleAt: iso(c.schedule_at), startedAt: iso(c.started_at), finishedAt: iso(c.finished_at), attributionDays: c.attribution_days, createdAt: c.created_at.toISOString(),
    templateName: c.template.name, segmentName: c.segment?.name ?? null, unitName: c.unit?.name ?? null, couponName: c.coupon?.name ?? null, audience: c.audience as Campaign['audience'], stats: stats ?? NO_STATS,
  });
  private async one(tx: Tx, ctx: TenantCtx, id: string) {
    const c = await tx.campaigns.findFirst({ where: { id, ...visible(ctx) }, include });
    if (!c) throw notFound('Campanha');
    return this.view(c, (await sendStats(tx, 'campaign', Prisma.sql`x.campaign_id = ${id}::uuid`)).get(id));
  }
  /** Trava e confere o escopo. Campanha de outra unidade aparece como inexistente. */
  private async locked(tx: Tx, ctx: TenantCtx, id: string): Promise<campaigns> {
    const c = await lockCampaign(tx, id);
    if (!c || (!ctx.allUnits && !(c.unit_id && ctx.unitIds.includes(c.unit_id)))) throw notFound('Campanha');
    return c;
  }

  private async validate(tx: Tx, ctx: TenantCtx, b: CampaignInput, ready: boolean) {
    assertScope(ctx, b.unitId);
    const template = await tx.message_templates.findUnique({ where: { id: b.templateId } });
    if (!template || template.status === 'archived') throw invalid('templateId', 'Escolha um modelo');
    if (template.category !== 'marketing') throw invalid('templateId', 'Campanha usa modelo de oferta');
    if (ready && template.status !== 'approved') throw invalid('templateId', 'O modelo ainda não foi aprovado pelo WhatsApp');
    checkVariables('templateId', template.body, ['nome', 'empresa', 'link', ...(b.couponCampaignId ? ['cupom'] : [])]);
    if (b.segmentId && (await tx.segments.findUnique({ where: { id: b.segmentId } }))?.status !== 'active') throw invalid('segmentId', 'Escolha um segmento ativo');
    if (b.unitId && !(await tx.units.findUnique({ where: { id: b.unitId } }))) throw invalid('unitId', 'Unidade não encontrada');
    if (b.couponCampaignId) {
      const coupon = await tx.coupon_campaigns.findUnique({ where: { id: b.couponCampaignId } });
      if (coupon?.status !== 'active' || (coupon.ends_at && coupon.ends_at <= new Date())) throw invalid('couponCampaignId', 'Escolha um cupom ativo');
      if (!template.body.includes('{{cupom}}')) throw invalid('couponCampaignId', 'O modelo precisa mostrar o código. Escolha um modelo com {{cupom}}');
    }
    return template;
  }
  private data = (b: CampaignInput) => ({ name: b.name, objective: b.objective, template_id: b.templateId, segment_id: b.segmentId, unit_id: b.unitId, coupon_campaign_id: b.couponCampaignId, max_recipients: b.maxRecipients });

  @Staff('campaign.manage') @Doc('Campanhas com resultado')
  @Get()
  list(@Ctx() ctx: TenantCtx): Promise<Campaign[]> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const rows = await tx.campaigns.findMany({ where: visible(ctx), include, orderBy: { created_at: 'desc' }, take: 200 });
      const stats = rows.length ? await sendStats(tx, 'campaign', Prisma.sql`x.campaign_id IN (${Prisma.join(rows.map((r) => Prisma.sql`${r.id}::uuid`))})`) : new Map<string, SendStats>();
      return rows.map((r) => this.view(r, stats.get(r.id)));
    });
  }

  @Staff('campaign.manage') @Doc('Público, tempo estimado e texto, sem salvar nem enviar', { body: campaignInput })
  @Post('preview') @HttpCode(200)
  async preview(@Ctx() ctx: TenantCtx, @Body(new Zod(campaignInput)) body: z.output<typeof campaignInput>): Promise<CampaignPreview> {
    await rateLimit(this.db, 'segment-preview', ctx.staffId, 120, 600);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const template = await this.validate(tx, ctx, body, false);
      const audience = (await countAudience(tx, body, ctx.timezone))!;
      const s = await messagingSettings(tx, ctx.tenantId);
      const connection = await tx.messaging_connections.findUnique({ where: { tenant_id: ctx.tenantId } });
      const warnings = [
        ...(connection?.status === 'active' && connection.provider === this.env.WHATSAPP_PROVIDER ? [] : ['O WhatsApp não está conectado. Nada será enviado até conectar.']),
        ...(template.status === 'approved' ? [] : ['O modelo ainda não foi aprovado pelo WhatsApp.']),
        ...(audience.eligible ? [] : ['Nenhum cliente deste público aceita ofertas.']),
        ...(nextAllowed(new Date(), ctx.timezone, s.quiet_start, s.quiet_end) > new Date() ? ['Agora é horário de silêncio. Se enviar agora, as mensagens saem quando ele terminar.'] : []),
      ];
      return {
        ...audience, minutes: Math.ceil(audience.eligible / s.per_minute), footer: MARKETING_FOOTER, warnings,
        text: renderTemplate(template.body, { ...exampleValues, empresa: ctx.tenantName, link: `${this.env.CARD_URL}/c/${ctx.publicCode}` }),
      };
    });
  }

  @Requires('campaigns')
  @Staff('campaign.manage') @Doc('Criar rascunho', { body: campaignInput })
  @Post()
  create(@Ctx() ctx: TenantCtx, @Body(new Zod(campaignInput)) body: z.output<typeof campaignInput>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      await this.validate(tx, ctx, body, false);
      const c = await tx.campaigns.create({ data: { ...this.data(body), tenant_id: ctx.tenantId } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'campaign.created', resource: 'campaigns', resourceId: c.id });
      return this.one(tx, ctx, c.id);
    });
  }

  @Staff('campaign.manage') @Doc('Uma campanha com resultado')
  @Get(':id')
  get(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string) {
    return this.db.tenant(ctx.tenantId, (tx) => this.one(tx, ctx, id));
  }

  @Staff('campaign.manage') @Doc('Alterar rascunho', { body: campaignInput })
  @Patch(':id')
  update(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(campaignInput)) body: z.output<typeof campaignInput>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const c = await this.locked(tx, ctx, id);
      if (c.status !== 'draft') throw conflict('CAMPAIGN_NOT_DRAFT', 'Só um rascunho pode ser alterado.');
      await this.validate(tx, ctx, body, false);
      await tx.campaigns.update({ where: { id }, data: this.data(body) });
      return this.one(tx, ctx, id);
    });
  }

  @Requires('campaigns')
  @Staff('campaign.manage') @Doc('Aprovar e agendar, ou enviar agora. Registra quem aprovou.', { body: campaignSchedule })
  @Post(':id/schedule') @HttpCode(200)
  schedule(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(campaignSchedule)) { at }: z.output<typeof campaignSchedule>) {
    const now = new Date();
    const when = at ? new Date(at) : now;
    if (at && when <= now) throw invalid('at', 'Escolha um horário no futuro');
    if (when.getTime() > now.getTime() + 365 * DAY) throw invalid('at', 'Escolha uma data em até um ano');
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const c = await this.locked(tx, ctx, id);
      if (c.status !== 'draft') throw conflict('CAMPAIGN_NOT_DRAFT', 'Esta campanha já foi aprovada.');
      await this.validate(tx, ctx, { name: c.name, objective: c.objective, templateId: c.template_id, segmentId: c.segment_id, unitId: c.unit_id, couponCampaignId: c.coupon_campaign_id, maxRecipients: c.max_recipients }, true);
      const connection = await tx.messaging_connections.findUnique({ where: { tenant_id: ctx.tenantId } });
      if (connection?.status !== 'active' || connection.provider !== this.env.WHATSAPP_PROVIDER) throw conflict('NO_CHANNEL', 'Conecte o WhatsApp antes de enviar.');
      const { attribution_days } = await messagingSettings(tx, ctx.tenantId);
      await tx.campaigns.update({ where: { id }, data: { status: 'scheduled', schedule_at: when, approved_by: ctx.staffId, approved_at: now, attribution_days, status_reason: null } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'campaign.approved', resource: 'campaigns', resourceId: id, data: { scheduleAt: when.toISOString() } });
      return this.one(tx, ctx, id);
    });
  }

  @Staff('campaign.manage') @Doc('Voltar a rascunho, pausar, retomar, cancelar ou repetir falhas temporárias', { body: campaignAction })
  @Patch(':id/status')
  act(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(campaignAction)) { action }: z.output<typeof campaignAction>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const c = await this.locked(tx, ctx, id);
      const from = { unschedule: ['scheduled'], pause: ['running'], resume: ['paused'], cancel: ['draft', 'scheduled', 'running', 'paused'], retry: ['running', 'completed'] }[action];
      if (!from.includes(c.status)) throw conflict('CAMPAIGN_STATE', 'A campanha mudou de situação. Recarregue a página.');
      if (action === 'cancel') {
        await cancelCampaign(tx, c, ctx.actor);
        return this.one(tx, ctx, id);
      }
      if (action === 'retry') {
        const failed = { recipient: { campaign_id: id }, status: 'failed' as const, reason: 'temporary' };
        const rows = await tx.messages.updateManyAndReturn({ where: failed, data: { status: 'pending', reason: null, provider_code: null, failed_at: null, attempted_at: null, provider_id: null, sent_at: null, attempts: 0, next_attempt_at: new Date() } });
        if (!rows.length) throw conflict('NOTHING_TO_RETRY', 'Nenhuma falha desta campanha pode ser repetida.');
        await tx.campaign_recipients.updateMany({ where: { id: { in: rows.map((r) => r.recipient_id!) } }, data: { status: 'pending', reason: null } });
      }
      const data = {
        unschedule: { status: 'draft' as const, schedule_at: null, approved_by: null, approved_at: null }, pause: { status: 'paused' as const }, resume: { status: 'running' as const },
        retry: { status: 'running' as const, finished_at: null },
      }[action];
      await tx.campaigns.update({ where: { id }, data });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: `campaign.${action}`, resource: 'campaigns', resourceId: id });
      return this.one(tx, ctx, id);
    });
  }

  @Staff('campaign.manage', 'customer.read') @Doc('Destinatários e motivo de cada um', { query: recipientQuery })
  @Get(':id/recipients')
  recipients(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Query(new Zod(recipientQuery)) q: z.output<typeof recipientQuery>): Promise<Page<CampaignRecipient>> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      if (!(await tx.campaigns.findFirst({ where: { id, ...visible(ctx) } }))) throw notFound('Campanha');
      const rows = await tx.campaign_recipients.findMany({
        where: { campaign_id: id, ...cursorFilter(q.cursor), ...(q.status && { status: q.status === 'pending' ? { in: ['pending', 'sending'] } : q.status }) },
        include: { customer: true, message: true }, orderBy: { id: 'desc' }, take: q.limit + 1,
      });
      return page(rows, q.limit, (r) => ({ id: r.id, customer: { id: r.customer.id, name: r.customer.name }, status: r.status, reason: r.reason, sentAt: iso(r.message?.sent_at ?? null) }));
    });
  }
}

@ApiTags('Relatórios')
@Controller('tenant/reports/campaigns')
export class SendReportController {
  constructor(@Inject(Db) private readonly db: Db) {}

  @Staff('report.read') @Doc('Resultado de campanhas e automações. Vendas e retornos são correlação, não prova de causa.', { query: overviewQuery })
  @Get()
  report(@Ctx() ctx: TenantCtx, @Query(new Zod(overviewQuery)) q: z.output<typeof overviewQuery>): Promise<SendReport> {
    if (q.unitId && !ctx.allUnits && !ctx.unitIds.includes(q.unitId)) throw forbidden();
    const whole = ctx.allUnits && !q.unitId;
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const { start, end } = await dayWindow(tx, q.from, q.to, ctx.timezone);
      const rows = await tx.campaigns.findMany({ where: { ...(q.unitId ? { unit_id: q.unitId } : visible(ctx)), started_at: { gte: start!, lt: end! } }, orderBy: { started_at: 'desc' }, take: 200 });
      const stats = rows.length ? await sendStats(tx, 'campaign', Prisma.sql`x.campaign_id IN (${Prisma.join(rows.map((r) => Prisma.sql`${r.id}::uuid`))})`) : new Map<string, SendStats>();
      const window = Prisma.sql`x.created_at >= ${start} AND x.created_at < ${end}`;
      const auto = whole ? await sendStats(tx, 'automation', window) : new Map<string, SendStats>();
      const rules = whole ? await tx.$queryRaw<{ id: string; name: string; status: 'active'; runs: number; benefits: number }[]>`
        SELECT r.id, r.name, r.status::text AS status, count(x.id)::int AS runs, count(x.id) FILTER (WHERE x.result ? 'benefit')::int AS benefits
        FROM automation_rules r JOIN automation_runs x ON x.rule_id = r.id AND x.status = 'done' AND ${window} GROUP BY r.id ORDER BY r.name` : [];
      const campaigns = rows.map((c) => ({ id: c.id, name: c.name, status: c.status, attributionDays: c.attribution_days, stats: stats.get(c.id) ?? NO_STATS }));
      const automations = rules.map((r) => ({ ...r, stats: auto.get(r.id) ?? NO_STATS }));
      return {
        campaigns, automations, total: [...campaigns, ...automations].reduce((t, x) => addStats(t, x.stats), NO_STATS),
        windowNote: 'Retornos, vendas e saídas contam só depois do envio e dentro da janela de cada campanha, para a última mensagem recebida. Parte desses clientes voltaria sem a mensagem.',
      };
    });
  }
}
