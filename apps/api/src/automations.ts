/** Automações: regra versionada, simulação, ativação e histórico. A execução acontece no worker (packages/domain). */
import { assertRoom } from '@club/domain';
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type Automation, automationInput, type AutomationInput, type AutomationRun, automationStatusInput, automationVariables, type DryRun, type Page, PROMOTIONAL_TRIGGERS, runQuery, type SendStats,
} from '@club/contracts';
import { type automation_rules, Db, Prisma, type Tx } from '@club/db';
import { definitionOf, dryRunAutomation, NO_STATS, sendStats, suppressPending } from '@club/domain';
import type { z } from 'zod';
import { Ctx, Requires, Staff, type TenantCtx, requireFeature } from './access.ts';
import { audit, conflict, cursorFilter, Doc, ENV, type Env, Id, invalid, iso, notFound, page, rateLimit, Zod } from './core.ts';
import { json, uniqueName, validateFilter } from './crm.ts';
import { checkVariables, wholeCompany } from './messaging.ts';
import { benefitLabel } from './referrals.ts';

@ApiTags('Automações')
@Controller('tenant/automations')
export class AutomationsController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env) {}

  /** Tudo que a regra cita precisa existir e valer hoje. `ready`: também o que falta para agir de verdade. */
  private async validate(tx: Tx, { definition: d }: AutomationInput, ready: boolean) {
    if (d.conditions) await validateFilter(tx, d.conditions, 'definition.conditions');
    if (d.trigger.type === 'near_reward') {
      const program = await tx.programs.findUnique({ where: { id: d.trigger.programId } });
      if (program?.type !== 'stamp' || program.status !== 'published') throw invalid('definition.trigger.programId', 'Escolha um programa de carimbos publicado');
    }
    const benefit = await benefitLabel(tx, 'definition.benefit', d.benefit);
    const tag = d.tagId ? await tx.customer_tags.findUnique({ where: { id: d.tagId } }) : null;
    if (d.tagId && (tag?.status !== 'active' || tag.rule !== null)) throw invalid('definition.tagId', 'Escolha uma etiqueta manual ativa');
    const template = d.templateId ? await tx.message_templates.findUnique({ where: { id: d.templateId } }) : null;
    if (d.templateId) {
      if (!template || template.status === 'archived') throw invalid('definition.templateId', 'Escolha um modelo');
      if (PROMOTIONAL_TRIGGERS.includes(d.trigger.type) && template.category !== 'marketing') throw invalid('definition.templateId', 'Este gatilho convida o cliente a voltar: use um modelo de oferta');
      checkVariables('definition.templateId', template.body, automationVariables(d.trigger.type, d.benefit.kind));
      if (ready && template.status !== 'approved') throw conflict('TEMPLATE_NOT_APPROVED', 'O modelo ainda não foi aprovado pelo WhatsApp.');
      const connection = ready && (await tx.messaging_connections.findFirst());
      if (ready && (!connection || connection.provider !== this.env.WHATSAPP_PROVIDER)) throw conflict('NO_CHANNEL', 'Conecte o WhatsApp antes de ativar uma automação com mensagem.');
    }
    return { benefit, template, tag };
  }

  /** Um aniversário por empresa: a execução é única por cliente e ano. */
  private async assertBirthday(tx: Tx, ctx: TenantCtx, input: AutomationInput, id: string) {
    if (input.definition.trigger.type !== 'birthday') return;
    await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${ctx.tenantId}::uuid FOR NO KEY UPDATE`;
    const others = await tx.automation_rules.findMany({ where: { status: 'active', id: { not: id } } });
    if (others.some((r) => definitionOf(r).trigger.type === 'birthday')) throw conflict('BIRTHDAY_EXISTS', 'Já há uma automação de aniversário ativa. Pause a outra antes.');
  }

  private async views(tx: Tx, rules: automation_rules[]): Promise<Automation[]> {
    if (!rules.length) return [];
    const ids = rules.map((r) => r.id);
    const stats: Map<string, SendStats> = await sendStats(tx, 'automation', Prisma.sql`x.rule_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})`);
    const runs = await tx.automation_runs.groupBy({ by: ['rule_id'], where: { rule_id: { in: ids }, status: 'done' }, _count: true, _max: { created_at: true } });
    const definitions = rules.map(definitionOf);
    const templates = await tx.message_templates.findMany({ where: { id: { in: definitions.flatMap((d) => d.templateId ?? []) } } });
    const tags = await tx.customer_tags.findMany({ where: { id: { in: definitions.flatMap((d) => d.tagId ?? []) } } });
    const views: Automation[] = [];
    for (const [i, r] of rules.entries()) {
      const d = definitions[i]!;
      const run = runs.find((x) => x.rule_id === r.id);
      views.push({
        id: r.id, name: r.name, version: r.version, definition: d, status: r.status, activatedAt: iso(r.activated_at), templateName: templates.find((t) => t.id === d.templateId)?.name ?? null,
        // O benefício pode ter saído do ar depois: mostra isso em vez de falhar.
        benefitLabel: await benefitLabel(tx, 'benefit', d.benefit).catch(() => 'benefício indisponível'),
        tagName: tags.find((t) => t.id === d.tagId)?.name ?? null, runs: run?._count ?? 0, lastRunAt: iso(run?._max.created_at ?? null), stats: stats.get(r.id) ?? NO_STATS,
      });
    }
    return views;
  }
  private async locked(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT id FROM automation_rules WHERE id = ${id}::uuid FOR UPDATE`;
    const rule = await tx.automation_rules.findUnique({ where: { id } });
    if (!rule) throw notFound('Automação');
    return rule;
  }

  @Staff('campaign.manage') @Doc('Automações com resultado')
  @Get()
  list(@Ctx() ctx: TenantCtx): Promise<Automation[]> {
    wholeCompany(ctx);
    return this.db.tenant(ctx.tenantId, async (tx) => this.views(tx, await tx.automation_rules.findMany({ orderBy: [{ status: 'asc' }, { name: 'asc' }] })));
  }

  @Requires('automations')
  @Staff('campaign.manage') @Doc('Criar automação em rascunho', { body: automationInput })
  @Post()
  create(@Ctx() ctx: TenantCtx, @Body(new Zod(automationInput)) body: z.output<typeof automationInput>) {
    wholeCompany(ctx);
    return uniqueName(() => this.db.tenant(ctx.tenantId, async (tx) => {
      await this.validate(tx, body, false);
      const rule = await tx.automation_rules.create({ data: { tenant_id: ctx.tenantId, name: body.name, definition: json(body.definition) } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'automation.created', resource: 'automation_rules', resourceId: rule.id });
      return (await this.views(tx, [rule]))[0]!;
    }));
  }

  @Requires('automations')
  @Staff('campaign.manage') @Doc('Alterar. Gera nova versão; se estiver ativa, só acontecimentos a partir de agora contam.', { body: automationInput })
  @Patch(':id')
  update(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(automationInput)) body: z.output<typeof automationInput>) {
    wholeCompany(ctx);
    return uniqueName(() => this.db.tenant(ctx.tenantId, async (tx) => {
      const rule = await this.locked(tx, id);
      if (rule.status === 'archived') throw conflict('AUTOMATION_ARCHIVED', 'Esta automação foi arquivada.');
      const active = rule.status === 'active';
      await this.validate(tx, body, active);
      if (active) await this.assertBirthday(tx, ctx, body, id);
      const next = await tx.automation_rules.update({ where: { id }, data: { name: body.name, definition: json(body.definition), version: rule.version + 1, ...(active && { activated_at: new Date() }) } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'automation.updated', resource: 'automation_rules', resourceId: id, data: { version: next.version, definition: body.definition } });
      return (await this.views(tx, [next]))[0]!;
    }));
  }

  @Staff('campaign.manage') @Doc('Ativar, pausar ou arquivar. Parar também tira da fila as mensagens que ainda não saíram.', { body: automationStatusInput })
  @Patch(':id/status')
  status(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(automationStatusInput)) { status }: z.output<typeof automationStatusInput>) {
    wholeCompany(ctx);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const rule = await this.locked(tx, id);
      if (rule.status === 'archived') throw conflict('AUTOMATION_ARCHIVED', 'Esta automação foi arquivada.');
      if (rule.status === status) return (await this.views(tx, [rule]))[0]!;
      const input = { name: rule.name, definition: definitionOf(rule) };
      if (status === 'active') {
        requireFeature(ctx, 'automations');
        await assertRoom(tx, ctx.tenantId, 'automations');
        await this.validate(tx, input, true);
        await this.assertBirthday(tx, ctx, input, id);
      } else await suppressPending(tx, { run: { rule_id: id } }, 'automation_stopped');
      const next = await tx.automation_rules.update({ where: { id }, data: { status, ...(status === 'active' && { activated_at: new Date() }) } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: `automation.${status}`, resource: 'automation_rules', resourceId: id, data: { version: rule.version } });
      return (await this.views(tx, [next]))[0]!;
    });
  }

  @Staff('campaign.manage', 'customer.read') @Doc('Simular: quem seria atingido e com qual texto. Não envia, não concede e não grava.')
  @Post(':id/dry-run') @HttpCode(200)
  async dryRun(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string): Promise<DryRun> {
    wholeCompany(ctx);
    await rateLimit(this.db, 'segment-preview', ctx.staffId, 120, 600);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const rule = await tx.automation_rules.findUnique({ where: { id } });
      if (!rule) throw notFound('Automação');
      const input = { name: rule.name, definition: definitionOf(rule) };
      const { benefit, template, tag } = await this.validate(tx, input, false);
      const result = await dryRunAutomation(tx, rule, await tx.tenants.findUniqueOrThrow({ where: { id: ctx.tenantId } }), this.env.CARD_URL, benefit);
      const connection = await tx.messaging_connections.findFirst();
      const each = [...(benefit ? [`recebe ${benefit}`] : []), ...(tag ? [`recebe a etiqueta ${tag.name}`] : [])];
      return {
        ...result,
        warnings: [
          ...(template && template.status !== 'approved' ? ['O modelo ainda não foi aprovado pelo WhatsApp.'] : []),
          ...(template && connection?.provider !== this.env.WHATSAPP_PROVIDER ? ['O WhatsApp não está conectado.'] : []),
          ...(result.basis === 'now' && rule.status !== 'active' && result.matches ? ['Ao ativar, todos estes clientes entram de uma vez, respeitados os limites.'] : []),
          ...(each.length ? [`Cada cliente atingido ${each.join(' e ')}, mesmo que a mensagem não saia.`] : []),
        ],
      };
    });
  }

  @Staff('campaign.manage', 'customer.read') @Doc('Histórico de execuções', { query: runQuery })
  @Get(':id/runs')
  runs(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Query(new Zod(runQuery)) q: z.output<typeof runQuery>): Promise<Page<AutomationRun>> {
    wholeCompany(ctx);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      if (!(await tx.automation_rules.findUnique({ where: { id } }))) throw notFound('Automação');
      const rows = await tx.automation_runs.findMany({ where: { rule_id: id, ...cursorFilter(q.cursor), ...(q.status && { status: q.status }) }, include: { customer: true, message: true }, orderBy: { id: 'desc' }, take: q.limit + 1 });
      return page(rows, q.limit, (r) => {
        const result = r.result as { benefit?: string; tag?: boolean };
        return {
          id: r.id, customer: { id: r.customer.id, name: r.customer.name }, status: r.status, reason: r.reason, benefit: result.benefit ?? null, tag: result.tag ?? false,
          message: r.message?.status ?? null, messageReason: r.message?.reason ?? null, at: r.created_at.toISOString(),
        };
      });
    });
  }
}
