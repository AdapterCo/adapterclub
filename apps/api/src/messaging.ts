/** Canal de WhatsApp: configuração, modelos, histórico por cliente e webhooks. O envio acontece no worker (packages/domain). */
import { Body, Controller, Get, Header, HttpCode, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import {
  type CommunicationItem, connectionInput, type MessageTemplate, type MessagingChannel, messagingSettingsInput, NOTIFICATION_KINDS, NOTIFICATIONS,
  templateInput, variablesIn,
} from '@club/contracts';
import { Db, type message_templates, Prisma, type Tx } from '@club/db';
import { accountOf, applyWebhook, type Channel, definitionOf, messagingSettings, messageText, type Notifications, ProviderError, seal, syncTemplate, verifyWebhook } from '@club/domain';
import type { Request } from 'express';
import type { z } from 'zod';
import { Ctx, Requires, Staff, type TenantCtx, Webhook } from './access.ts';
import { ApiException, audit, conflict, Doc, ENV, type Env, forbidden, Id, invalid, iso, notFound, rateLimit, sameHash, sha256, Zod } from './core.ts';

export const CHANNEL = Symbol('CHANNEL');
/** Modelos, regras de envio e automações valem para a empresa inteira. */
export function wholeCompany(ctx: TenantCtx) {
  if (!ctx.allUnits) throw forbidden('Só quem atua em todas as unidades pode fazer isso.');
}

export async function customerMessages(tx: Tx, customerId: string, tenant: { name: string; public_code: string }, cardUrl: string, take: number, sentOnly = false): Promise<CommunicationItem[]> {
  const customer = await tx.tenant_customers.findUniqueOrThrow({ where: { id: customerId } });
  const rows = await tx.messages.findMany({
    where: { tenant_customer_id: customerId, ...(sentOnly && { status: { in: ['sent', 'delivered', 'read'] } }) }, orderBy: { created_at: 'desc' }, take,
    include: { template: true, recipient: { include: { campaign: true } }, run: { include: { rule: true } } },
  });
  return rows.map((m) => ({
    id: m.id, purpose: m.purpose, status: m.status, reason: m.reason, source: m.recipient ? `Campanha ${m.recipient.campaign.name}` : m.run ? `Automação ${m.run.rule.name}` : 'Aviso operacional',
    text: customer.anonymized_at ? '' : messageText(m.template.body, m.template.category, m.variables, customer.name, tenant.name, `${cardUrl}/c/${tenant.public_code}`),
    createdAt: m.created_at.toISOString(), sentAt: iso(m.sent_at), deliveredAt: iso(m.delivered_at), readAt: iso(m.read_at),
  }));
}

/** Traduz a falha do provedor sem repassar o texto dele. */
async function provider<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (!(e instanceof ProviderError)) throw e;
    throw new ApiException(502, 'PROVIDER_ERROR', e.code === null ? 'O WhatsApp não respondeu. Tente de novo em instantes.' : `O WhatsApp recusou o pedido (código ${e.code}). Confira os dados e as permissões do token.`);
  }
}

@ApiTags('Mensagens')
@Controller('tenant/messaging')
export class MessagingController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(CHANNEL) private readonly channel: Channel | null, @Inject(ENV) private readonly env: Env) {}

  @Staff('campaign.manage') @Doc('Canal, horário de silêncio, limites e avisos operacionais')
  @Get()
  async get(@Ctx() ctx: TenantCtx): Promise<MessagingChannel> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const s = await messagingSettings(tx, ctx.tenantId);
      const c = await tx.messaging_connections.findUnique({ where: { tenant_id: ctx.tenantId } });
      const on = s.notifications as Notifications;
      return {
        provider: this.env.WHATSAPP_PROVIDER, simulated: this.env.WHATSAPP_PROVIDER === 'dev', homologated: false,
        connection: c?.provider === this.env.WHATSAPP_PROVIDER ? { displayPhone: c.display_phone, status: c.status as 'active', lastError: c.last_error } : null,
        settings: {
          quietStart: s.quiet_start, quietEnd: s.quiet_end, weeklyCap: s.weekly_cap, perMinute: s.per_minute, attributionDays: s.attribution_days,
          notifications: { redemption_confirmed: on.redemption_confirmed?.templateId ?? null, refund_confirmed: on.refund_confirmed?.templateId ?? null },
        },
      };
    });
  }

  @Staff('campaign.manage') @Doc('Alterar silêncio, limites e avisos operacionais', { body: messagingSettingsInput })
  @Put('settings')
  async settings(@Ctx() ctx: TenantCtx, @Body(new Zod(messagingSettingsInput)) body: z.output<typeof messagingSettingsInput>) {
    wholeCompany(ctx);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      await messagingSettings(tx, ctx.tenantId);
      await tx.$queryRaw`SELECT tenant_id FROM messaging_settings WHERE tenant_id = ${ctx.tenantId}::uuid FOR UPDATE`;
      const before = (await messagingSettings(tx, ctx.tenantId)).notifications as Notifications;
      const notifications: Record<string, { templateId: string; since: string }> = {};
      for (const kind of NOTIFICATION_KINDS) {
        const templateId = body.notifications[kind];
        if (!templateId) continue;
        const field = `notifications.${kind}`;
        const t = await tx.message_templates.findUnique({ where: { id: templateId } });
        if (t?.status !== 'approved') throw invalid(field, 'Escolha um modelo aprovado');
        if (t.category !== 'utility') throw invalid(field, 'Aviso operacional usa modelo de aviso, não de oferta');
        checkVariables(field, t.body, NOTIFICATIONS[kind].variables);
        // Ligar agora não avisa sobre o passado. Trocar o modelo não reinicia.
        notifications[kind] = { templateId, since: before[kind]?.since ?? new Date().toISOString() };
      }
      await tx.messaging_settings.update({
        where: { tenant_id: ctx.tenantId },
        data: { quiet_start: body.quietStart, quiet_end: body.quietEnd, weekly_cap: body.weeklyCap, per_minute: body.perMinute, attribution_days: body.attributionDays, notifications },
      });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'messaging.settings_updated', resource: 'messaging_settings', resourceId: ctx.tenantId, data: body });
      return { ok: true };
    });
  }

  private async save(ctx: TenantCtx, data: { provider: string; phone_number_id: string; waba_id: string | null; display_phone: string; secret: string | null }) {
    try {
      await this.db.tenant(ctx.tenantId, async (tx) => {
        const before = await tx.messaging_connections.findUnique({ where: { tenant_id: ctx.tenantId } });
        const row = { ...data, status: 'active', last_error: null };
        await tx.messaging_connections.upsert({ where: { tenant_id: ctx.tenantId }, update: row, create: { ...row, tenant_id: ctx.tenantId } });
        // Modelo pertence à conta do WhatsApp: em outra conta ele não existe.
        if (before && (before.provider !== data.provider || before.waba_id !== data.waba_id)) {
          await tx.message_templates.updateMany({ where: { status: { in: ['pending', 'approved', 'paused'] } }, data: { status: 'disabled', status_reason: 'ACCOUNT_CHANGED' } });
        }
        await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'messaging.connected', resource: 'messaging_connections', resourceId: ctx.tenantId, data: { provider: data.provider, phoneNumberId: data.phone_number_id } });
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw invalid('phoneNumberId', 'Este número já está conectado');
      throw e;
    }
    return { ok: true };
  }

  @Requires('whatsapp')
  @Staff('integration.manage') @Doc('Conectar o simulador (somente dev/test). Nada chega a um telefone.')
  @Post('connection/simulator') @HttpCode(200)
  simulator(@Ctx() ctx: TenantCtx) {
    wholeCompany(ctx);
    if (this.channel?.provider.name !== 'dev') throw notFound('Simulador');
    return this.save(ctx, { provider: 'dev', phone_number_id: `sim-${ctx.tenantId}`, waba_id: null, display_phone: 'Simulador', secret: null });
  }

  @Requires('whatsapp')
  @Staff('integration.manage') @Doc('Conectar um número da WhatsApp Cloud API. Integração não homologada.', { body: connectionInput })
  @Put('connection')
  async connect(@Ctx() ctx: TenantCtx, @Body(new Zod(connectionInput)) body: z.output<typeof connectionInput>) {
    wholeCompany(ctx);
    const { channel } = this;
    if (channel?.provider.name !== 'cloud') throw conflict('CHANNEL_OFF', 'A Cloud API não está ligada neste ambiente.');
    await rateLimit(this.db, 'messaging-connect', ctx.tenantId, 10, 3600);
    await provider(() => channel.provider.check({ phoneNumberId: body.phoneNumberId, wabaId: body.wabaId, token: body.accessToken }));
    return this.save(ctx, { provider: 'cloud', phone_number_id: body.phoneNumberId, waba_id: body.wabaId, display_phone: body.displayPhone, secret: seal(channel.credentialsKey!, ctx.tenantId, body.accessToken) });
  }

  @Staff('integration.manage') @Doc('Desligar o canal. As mensagens na fila esperam.')
  @Post('connection/disable') @HttpCode(200)
  async disable(@Ctx() ctx: TenantCtx) {
    wholeCompany(ctx);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const { count } = await tx.messaging_connections.updateMany({ where: { tenant_id: ctx.tenantId }, data: { status: 'disabled' } });
      if (!count) throw notFound('Conexão');
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'messaging.disabled', resource: 'messaging_connections', resourceId: ctx.tenantId });
      return { ok: true };
    });
  }
}

export function checkVariables(field: string, body: string, allowed: readonly string[]) {
  const wrong = variablesIn(body).filter((v) => !allowed.includes(v));
  if (wrong.length) throw invalid(field, `Este modelo usa ${wrong.map((v) => `{{${v}}}`).join(', ')}, que não existe neste envio`);
}

/** Usos em aberto que impedem arquivar. */
async function templateUse(tx: Tx, id: string): Promise<string | null> {
  if (await tx.campaigns.count({ where: { template_id: id, status: { in: ['scheduled', 'running', 'paused'] } } })) return 'uma campanha em aberto';
  if ((await tx.automation_rules.findMany({ where: { status: 'active' } })).some((r) => definitionOf(r).templateId === id)) return 'uma automação ativa';
  const settings = await tx.messaging_settings.findFirst();
  return settings && Object.values(settings.notifications as Notifications).some((n) => n?.templateId === id) ? 'um aviso operacional' : null;
}

@ApiTags('Mensagens')
@Controller('tenant/message-templates')
export class TemplatesController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(CHANNEL) private readonly channel: Channel | null) {}

  private view = (t: message_templates): MessageTemplate => ({
    id: t.id, name: t.name, version: t.version, category: t.category, body: t.body, status: t.status, statusReason: t.status_reason, variables: variablesIn(t.body), updatedAt: t.updated_at.toISOString(),
  });

  @Staff('campaign.manage') @Doc('Modelos de mensagem')
  @Get()
  async list(@Ctx() ctx: TenantCtx) {
    return (await this.db.tenant(ctx.tenantId, (tx) => tx.message_templates.findMany({ orderBy: [{ name: 'asc' }, { version: 'desc' }] }))).map(this.view);
  }

  @Staff('campaign.manage') @Doc('Criar modelo em rascunho', { body: templateInput })
  @Post()
  async create(@Ctx() ctx: TenantCtx, @Body(new Zod(templateInput)) body: z.output<typeof templateInput>) {
    wholeCompany(ctx);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${ctx.tenantId}::uuid FOR NO KEY UPDATE`;
      if (await tx.message_templates.count({ where: { name: body.name } })) throw invalid('name', 'Já existe um com este nome');
      const t = await tx.message_templates.create({ data: { ...body, tenant_id: ctx.tenantId } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'template.created', resource: 'message_templates', resourceId: t.id });
      return this.view(t);
    });
  }

  @Staff('campaign.manage') @Doc('Alterar o rascunho. Se o modelo já foi enviado para análise, cria uma nova versão.', { body: templateInput })
  @Patch(':id')
  async update(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(templateInput)) body: z.output<typeof templateInput>) {
    wholeCompany(ctx);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${ctx.tenantId}::uuid FOR NO KEY UPDATE`;
      const t = await tx.message_templates.findUnique({ where: { id } });
      if (!t) throw notFound('Modelo');
      if (body.name !== t.name && (await tx.message_templates.count({ where: { name: body.name } }))) throw invalid('name', 'Já existe um com este nome');
      if (t.status === 'draft') {
        const { count } = await tx.message_templates.updateMany({ where: { id, status: 'draft' }, data: body });
        if (!count) throw conflict('TEMPLATE_SUBMITTED', 'Este modelo acabou de ser enviado para análise. Recarregue a página.');
        return this.view(await tx.message_templates.findUniqueOrThrow({ where: { id } }));
      }
      const last = await tx.message_templates.findFirst({ where: { name: body.name }, orderBy: { version: 'desc' } });
      if (last?.status === 'draft') throw conflict('DRAFT_EXISTS', 'Já existe um rascunho mais novo deste modelo. Edite o rascunho.');
      const next = await tx.message_templates.create({ data: { ...body, tenant_id: ctx.tenantId, version: (last?.version ?? 0) + 1 } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'template.versioned', resource: 'message_templates', resourceId: next.id, data: { from: id, version: next.version } });
      return this.view(next);
    });
  }

  @Requires('whatsapp')
  @Staff('campaign.manage') @Doc('Enviar para análise do WhatsApp. Só modelo aprovado pode ser usado.')
  @Post(':id/submit') @HttpCode(200)
  async submit(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string) {
    wholeCompany(ctx);
    const { channel } = this;
    const { template, connection } = await this.db.tenant(ctx.tenantId, async (tx) => {
      const connection = await tx.messaging_connections.findUnique({ where: { tenant_id: ctx.tenantId } });
      if (!channel || connection?.provider !== channel.provider.name || connection.status === 'disabled') throw conflict('NO_CHANNEL', 'Conecte o WhatsApp antes de enviar modelos para análise.');
      const t = await tx.message_templates.findUnique({ where: { id } });
      if (!t) throw notFound('Modelo');
      // Sufixo aleatório: se a resposta se perder, a nova tentativa não esbarra no nome já criado.
      const slug = t.name.normalize('NFD').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'modelo';
      const { count } = await tx.message_templates.updateMany({ where: { id, status: 'draft' }, data: { status: 'pending', provider_name: `${slug}_v${t.version}_${sha256(`${id}${Date.now()}`).slice(0, 8)}`, status_reason: null } });
      if (!count) throw conflict('TEMPLATE_SUBMITTED', 'Este modelo já foi enviado para análise.');
      return { template: await tx.message_templates.findUniqueOrThrow({ where: { id } }), connection };
    });
    try {
      const state = await provider(() => channel!.provider.submitTemplate(accountOf(connection, channel!), { name: template.provider_name!, language: template.language, category: template.category, body: template.body }));
      return await this.db.tenant(ctx.tenantId, async (tx) => {
        const t = await tx.message_templates.update({ where: { id }, data: { provider_ref: state.ref, status: state.status, category: state.category, status_reason: state.reason } });
        await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'template.submitted', resource: 'message_templates', resourceId: id });
        return this.view(t);
      });
    } catch (e) {
      await this.db.tenant(ctx.tenantId, (tx) => tx.message_templates.updateMany({ where: { id, status: 'pending', provider_ref: null }, data: { status: 'draft', provider_name: null } }));
      throw e;
    }
  }

  @Staff('campaign.manage') @Doc('Consultar agora a situação no WhatsApp')
  @Post(':id/sync') @HttpCode(200)
  async sync(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string) {
    await rateLimit(this.db, 'template-sync', ctx.tenantId, 60, 600);
    const find = () => this.db.tenant(ctx.tenantId, (tx) => tx.message_templates.findUnique({ where: { id } }));
    if (!(await find())) throw notFound('Modelo');
    if (this.channel) await provider(() => syncTemplate(this.db, this.channel!, ctx.tenantId, id));
    return this.view((await find())!);
  }

  @Staff('campaign.manage') @Doc('Arquivar modelo')
  @Post(':id/archive') @HttpCode(200)
  async archive(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string) {
    wholeCompany(ctx);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      if (!(await tx.message_templates.findUnique({ where: { id } }))) throw notFound('Modelo');
      const use = await templateUse(tx, id);
      if (use) throw conflict('TEMPLATE_IN_USE', `Este modelo está em ${use}. Troque antes de arquivar.`);
      const t = await tx.message_templates.update({ where: { id }, data: { status: 'archived' } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'template.archived', resource: 'message_templates', resourceId: id });
      return this.view(t);
    });
  }
}

@ApiTags('Mensagens')
@Controller('tenant/customers/:id/messages')
export class CustomerMessagesController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env) {}

  @Staff('customer.read') @Doc('Mensagens do cliente: campanhas, automações e avisos')
  @Get()
  async list(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string): Promise<{ marketing: boolean; operational: boolean; items: CommunicationItem[] }> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const c = await tx.tenant_customers.findUnique({ where: { id } });
      if (!c) throw notFound('Cliente');
      return {
        marketing: (await tx.consents.count({ where: { tenant_customer_id: id, purpose: 'marketing', revoked_at: null } })) > 0, operational: !c.notifications_off_at,
        items: await customerMessages(tx, id, { name: ctx.tenantName, public_code: ctx.publicCode }, this.env.CARD_URL, 100),
      };
    });
  }
}

@ApiTags('Webhooks')
@Controller('webhooks/whatsapp')
export class WebhooksController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env) {}

  @Webhook() @ApiExcludeEndpoint()
  @Get() @Header('Content-Type', 'text/plain')
  verify(@Query() q: Record<string, unknown>) {
    const [token, challenge] = [q['hub.verify_token'], q['hub.challenge']];
    const expected = this.env.WHATSAPP_VERIFY_TOKEN;
    if (this.env.WHATSAPP_PROVIDER === 'off' || !expected || q['hub.mode'] !== 'subscribe' || typeof token !== 'string' || !sameHash(sha256(token), sha256(expected))) throw forbidden();
    if (typeof challenge !== 'string' || !/^[\w-]{1,200}$/.test(challenge)) throw forbidden();
    return challenge;
  }

  /** Só responde 200 depois de gravar: se o banco falhar, a Meta reenvia. */
  @Webhook() @Doc('Status, descadastros e preferências enviados pelo WhatsApp, com assinatura')
  @Post() @HttpCode(200)
  async receive(@Req() req: Request) {
    const secret = this.env.WHATSAPP_APP_SECRET;
    const raw: unknown = req.body;
    if (this.env.WHATSAPP_PROVIDER === 'off' || !secret || !Buffer.isBuffer(raw) || !verifyWebhook(secret, raw, req.header('x-hub-signature-256'))) throw new ApiException(401, 'INVALID_SIGNATURE', 'Assinatura inválida.');
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new ApiException(400, 'INVALID_PAYLOAD', 'Conteúdo inválido.');
    }
    return applyWebhook(this.db, payload);
  }
}

