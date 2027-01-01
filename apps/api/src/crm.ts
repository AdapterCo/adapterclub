/** Etiquetas, segmentos, notas, pedidos de privacidade, anonimização e alertas de revisão. */
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type AlertKind, alertQuery, alertResolve, anonymizeCustomer, type CustomerNote, noteCreate, PRIVACY_REMOVED, privacyAnswer, privacyQuery, type PrivacyRequestItem,
  type ReviewAlert, type Segment, segmentDraft, type SegmentFilter, segmentInput, type SegmentPreview, segmentStatus, type Tag, tagAssign, tagInput, tagStatus,
} from '@club/contracts';
import { Db, Prisma, type segments, type Tx } from '@club/db';
import { compileFilter, countCustomers, filterContext, rejectReferral, releaseStale, revokePasses, suppressPending } from '@club/domain';
import type { z } from 'zod';
import { Ctx, Requires, Staff, type TenantCtx, WhileSuspended } from './access.ts';
import { AttendanceService, customerHistory } from './attendance.ts';
import { audit, conflict, Doc, ENV, type Env, Id, invalid, iso, notFound, rateLimit, Zod } from './core.ts';
import { customerMessages } from './messaging.ts';
import { phoneGuard } from './portal.ts';

/** Confere se tudo que o filtro cita existe nesta empresa. */
export async function validateFilter(tx: Tx, filter: SegmentFilter, path = 'filter') {
  for (const [g, group] of filter.groups.entries()) {
    for (const [i, c] of group.conditions.entries()) {
      const wrong = (field: string, message: string) => invalid(`${path}.groups.${g}.conditions.${i}.${field}`, message);
      if (c.field === 'unit' && (await tx.units.count({ where: { id: { in: c.value } } })) !== new Set(c.value).size) throw wrong('value', 'Unidade não encontrada');
      if (c.field === 'tag' && (await tx.customer_tags.count({ where: { id: { in: c.value }, status: 'active' } })) !== new Set(c.value).size) throw wrong('value', 'Etiqueta não encontrada');
      if (c.field === 'stampsToReward' || c.field === 'balance') {
        const type = (await tx.programs.findUnique({ where: { id: c.programId } }))?.type;
        if (!type || (type === 'stamp') !== (c.field === 'stampsToReward')) throw wrong('programId', c.field === 'balance' ? 'Escolha um programa de pontos ou cashback' : 'Escolha um programa de carimbos');
      }
    }
  }
}
const duplicated = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
export const uniqueName = async <T>(run: () => Promise<T>) => {
  try {
    return await run();
  } catch (e) {
    throw duplicated(e) ? invalid('name', 'Já existe um com este nome') : e;
  }
};
export const json = (value: unknown) => value as Prisma.InputJsonValue;

/** Troca o nome em todo objeto que representa este cliente. */
function withoutName(value: unknown, customerId: string): unknown {
  if (Array.isArray(value)) return value.map((v) => withoutName(v, customerId));
  if (!value || typeof value !== 'object') return value;
  const copy = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutName(v, customerId)]));
  return copy.id === customerId && 'name' in copy ? { ...copy, name: PRIVACY_REMOVED } : copy;
}
/** As respostas guardadas para repetição segura também têm o nome. O registro fica: sem ele, repetir a chave refaria a operação. */
async function forgetResponses(tx: Tx, customerId: string) {
  const rows = await tx.$queryRaw<{ tenant_id: string; namespace: string; key: string; response: unknown }[]>`
    SELECT tenant_id, namespace, key, response FROM idempotency_records WHERE strpos(response::text, ${customerId}) > 0`;
  for (const { response, ...id } of rows) await tx.idempotency_records.update({ where: { tenant_id_namespace_key: id }, data: { response: json(withoutName(response, customerId)) } });
}

@ApiTags('CRM')
@Controller('tenant/tags')
export class TagsController {
  constructor(@Inject(Db) private readonly db: Db) {}

  @Staff('customer.read') @Doc('Etiquetas, com a quantidade atual de clientes')
  @Get()
  list(@Ctx() ctx: TenantCtx): Promise<Tag[]> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const rows = await tx.customer_tags.findMany({ orderBy: [{ status: 'asc' }, { name: 'asc' }], include: { _count: { select: { assignments: true } } } });
      const context = await filterContext(tx, ctx.timezone);
      const tags: Tag[] = [];
      for (const t of rows) {
        const rule = t.rule as SegmentFilter | null;
        tags.push({ id: t.id, name: t.name, rule, status: t.status, customers: rule ? await countCustomers(tx, compileFilter(rule, context)) : t._count.assignments });
      }
      return tags;
    });
  }

  @Staff('campaign.manage') @Doc('Criar etiqueta manual ou automática', { body: tagInput })
  @Post()
  create(@Ctx() ctx: TenantCtx, @Body(new Zod(tagInput)) body: z.output<typeof tagInput>) {
    return uniqueName(() => this.db.tenant(ctx.tenantId, async (tx) => {
      if (body.rule) await validateFilter(tx, body.rule);
      const tag = await tx.customer_tags.create({ data: { tenant_id: ctx.tenantId, name: body.name, ...(body.rule && { rule: json(body.rule) }) } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'tag.created', resource: 'customer_tags', resourceId: tag.id, data: { automatic: Boolean(body.rule) } });
      return { id: tag.id };
    }));
  }

  @Staff('campaign.manage') @Doc('Renomear etiqueta ou mudar a regra', { body: tagInput })
  @Patch(':id')
  update(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(tagInput)) body: z.output<typeof tagInput>) {
    return uniqueName(() => this.db.tenant(ctx.tenantId, async (tx) => {
      const tag = await tx.customer_tags.findUnique({ where: { id } });
      if (!tag) throw notFound('Etiqueta');
      // Trocar o tipo perderia as atribuições feitas à mão.
      if ((tag.rule === null) !== (body.rule === null)) throw conflict('TAG_KIND', 'Uma etiqueta manual não vira automática, nem o contrário. Crie outra.');
      if (body.rule) await validateFilter(tx, body.rule);
      await tx.customer_tags.update({ where: { id }, data: { name: body.name, ...(body.rule && { rule: json(body.rule) }) } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'tag.updated', resource: 'customer_tags', resourceId: id });
      return { id };
    }));
  }

  @Staff('campaign.manage') @Doc('Arquivar ou reativar etiqueta', { body: tagStatus })
  @Patch(':id/status')
  async status(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(tagStatus)) { status }: z.output<typeof tagStatus>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      if (status === 'inactive' && (await tx.automation_rules.count({ where: { status: 'active', definition: { path: ['tagId'], equals: id } } }))) {
        throw conflict('TAG_IN_USE', 'Uma automação ativa coloca esta etiqueta. Pause ou altere a automação antes.');
      }
      const { count } = await tx.customer_tags.updateMany({ where: { id }, data: { status } });
      if (!count) throw notFound('Etiqueta');
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: `tag.${status}`, resource: 'customer_tags', resourceId: id });
      return { id, status };
    });
  }
}

@ApiTags('CRM')
@Controller('tenant/segments')
export class SegmentsController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(AttendanceService) private readonly attendance: AttendanceService) {}

  private view = (s: segments): Segment => ({ id: s.id, name: s.name, description: s.description, filter: s.filter as SegmentFilter, status: s.status, updatedAt: s.updated_at.toISOString() });

  private async preview(tx: Tx, ctx: TenantCtx, filter: SegmentFilter): Promise<SegmentPreview> {
    const where = compileFilter(filter, await filterContext(tx, ctx.timezone));
    const ids = await tx.$queryRaw<{ id: string }[]>`SELECT c.id FROM tenant_customers c WHERE c.anonymized_at IS NULL AND ${where} ORDER BY c.id DESC LIMIT 10`;
    const rows = await tx.tenant_customers.findMany({ where: { id: { in: ids.map((r) => r.id) } }, orderBy: { id: 'desc' } });
    return {
      count: await countCustomers(tx, where), total: await countCustomers(tx, Prisma.sql`TRUE`),
      sample: rows.map((c) => ({ id: c.id, name: c.name, phone: this.attendance.phone(ctx, c.phone), lastActivityAt: iso(c.last_activity_at) })),
    };
  }

  @Staff('customer.read') @Doc('Segmentos salvos')
  @Get()
  async list(@Ctx() ctx: TenantCtx) {
    return (await this.db.tenant(ctx.tenantId, (tx) => tx.segments.findMany({ orderBy: [{ status: 'asc' }, { name: 'asc' }] }))).map(this.view);
  }

  @Staff('customer.read', 'campaign.manage') @Doc('Testar um filtro sem salvar: contagem e até 10 clientes', { body: segmentDraft })
  @Post('preview') @HttpCode(200)
  async draft(@Ctx() ctx: TenantCtx, @Body(new Zod(segmentDraft)) { filter }: z.output<typeof segmentDraft>) {
    await rateLimit(this.db, 'segment-preview', ctx.staffId, 120, 600);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      await validateFilter(tx, filter);
      return this.preview(tx, ctx, filter);
    });
  }

  @Staff('customer.read') @Doc('Contagem atual e até 10 clientes do segmento')
  @Post(':id/preview') @HttpCode(200)
  async saved(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string) {
    await rateLimit(this.db, 'segment-preview', ctx.staffId, 120, 600);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const segment = await tx.segments.findUnique({ where: { id } });
      if (!segment) throw notFound('Segmento');
      return this.preview(tx, ctx, segment.filter as SegmentFilter);
    });
  }

  @Requires('segments')
  @Staff('campaign.manage') @Doc('Criar segmento dinâmico', { body: segmentInput })
  @Post()
  create(@Ctx() ctx: TenantCtx, @Body(new Zod(segmentInput)) body: z.output<typeof segmentInput>) {
    return uniqueName(() => this.db.tenant(ctx.tenantId, async (tx) => {
      await validateFilter(tx, body.filter);
      const segment = await tx.segments.create({ data: { tenant_id: ctx.tenantId, name: body.name, description: body.description, filter: json(body.filter) } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'segment.created', resource: 'segments', resourceId: segment.id });
      return this.view(segment);
    }));
  }

  @Requires('segments')
  @Staff('campaign.manage') @Doc('Alterar segmento', { body: segmentInput })
  @Patch(':id')
  update(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(segmentInput)) body: z.output<typeof segmentInput>) {
    return uniqueName(() => this.db.tenant(ctx.tenantId, async (tx) => {
      if (!(await tx.segments.findUnique({ where: { id } }))) throw notFound('Segmento');
      await validateFilter(tx, body.filter);
      const segment = await tx.segments.update({ where: { id }, data: { name: body.name, description: body.description, filter: json(body.filter) } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'segment.updated', resource: 'segments', resourceId: id });
      return this.view(segment);
    }));
  }

  @Staff('campaign.manage') @Doc('Arquivar ou reativar segmento', { body: segmentStatus })
  @Patch(':id/status')
  async status(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(segmentStatus)) { status }: z.output<typeof segmentStatus>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      if (!(await tx.segments.findUnique({ where: { id } }))) throw notFound('Segmento');
      if (status === 'inactive') {
        const used = await tx.coupon_campaigns.count({ where: { status: { not: 'ended' }, rules: { path: ['segmentId'], equals: id } } });
        if (used) throw conflict('SEGMENT_IN_USE', 'Um cupom em aberto usa este segmento. Altere o cupom antes.');
        if (await tx.campaigns.count({ where: { segment_id: id, status: 'scheduled' } })) throw conflict('SEGMENT_IN_USE', 'Uma campanha agendada usa este segmento. Cancele ou altere a campanha antes.');
      }
      const segment = await tx.segments.update({ where: { id }, data: { status } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: `segment.${status}`, resource: 'segments', resourceId: id });
      return this.view(segment);
    });
  }
}

@ApiTags('CRM')
@Controller('tenant/customers/:id')
export class CustomerCrmController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env, @Inject(AttendanceService) private readonly attendance: AttendanceService) {}

  private async customer(tx: Tx, id: string) {
    const customer = await tx.tenant_customers.findUnique({ where: { id } });
    if (!customer) throw notFound('Cliente');
    if (customer.anonymized_at) throw conflict('CUSTOMER_ANONYMIZED', 'Os dados deste cliente foram removidos.');
    return customer;
  }

  @Staff('customer.manage') @Doc('Colocar ou retirar uma etiqueta manual', { body: tagAssign })
  @Post('tags') @HttpCode(200)
  async tag(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(tagAssign)) body: z.output<typeof tagAssign>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      await this.customer(tx, id);
      const tag = await tx.customer_tags.findUnique({ where: { id: body.tagId } });
      if (tag?.status !== 'active') throw notFound('Etiqueta');
      if (tag.rule !== null) throw conflict('TAG_AUTOMATIC', 'Esta etiqueta é automática e segue a própria regra.');
      const key = { tag_id: tag.id, tenant_customer_id: id };
      if (body.assigned) await tx.tag_assignments.createMany({ data: { ...key, tenant_id: ctx.tenantId, assigned_by: ctx.staffId }, skipDuplicates: true });
      else await tx.tag_assignments.deleteMany({ where: key });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: body.assigned ? 'tag.assigned' : 'tag.removed', resource: 'tenant_customers', resourceId: id, data: { tagId: tag.id } });
      return { ok: true };
    });
  }

  @Staff('customer.manage') @Doc('Notas internas do cliente')
  @Get('notes')
  async notes(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string): Promise<CustomerNote[]> {
    const notes = await this.db.tenant(ctx.tenantId, (tx) => tx.customer_notes.findMany({ where: { tenant_customer_id: id }, orderBy: { created_at: 'desc' }, take: 100 }));
    const authors = await this.db.client.staff_users.findMany({ where: { id: { in: notes.map((n) => n.author_id) } }, select: { id: true, name: true } });
    return notes.map((n) => ({ id: n.id, body: n.body, author: authors.find((a) => a.id === n.author_id)?.name ?? 'Equipe', createdAt: n.created_at.toISOString() }));
  }

  @Staff('customer.manage') @Doc('Registrar nota interna', { body: noteCreate })
  @Post('notes')
  async note(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(noteCreate)) { body }: z.output<typeof noteCreate>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      await this.customer(tx, id);
      const note = await tx.customer_notes.create({ data: { tenant_id: ctx.tenantId, tenant_customer_id: id, author_id: ctx.staffId, body } });
      // O texto não vai para a auditoria, que não pode ser apagada.
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'note.created', resource: 'tenant_customers', resourceId: id, data: { noteId: note.id } });
      return { id: note.id };
    });
  }

  @Staff('customer.manage') @Doc('Apagar nota interna')
  @Post('notes/:noteId/remove') @HttpCode(200)
  async removeNote(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Param('noteId', Id) noteId: string) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const { count } = await tx.customer_notes.deleteMany({ where: { id: noteId, tenant_customer_id: id } });
      if (!count) throw notFound('Nota');
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'note.removed', resource: 'tenant_customers', resourceId: id, data: { noteId } });
      return { ok: true };
    });
  }

  @Staff('customer.manage') @Doc('Cópia dos dados do cliente, para responder a um pedido de acesso')
  @Get('data')
  async data(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string) {
    await rateLimit(this.db, 'customer-data', ctx.staffId, 30, 3600);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const c = await this.customer(tx, id);
      const consents = await tx.consents.findMany({ where: { tenant_customer_id: id }, orderBy: { granted_at: 'asc' } });
      const notes = await tx.customer_notes.findMany({ where: { tenant_customer_id: id }, orderBy: { created_at: 'asc' } });
      const passes = await tx.wallet_passes.findMany({ where: { tenant_customer_id: id }, orderBy: { created_at: 'asc' } });
      const messages = await customerMessages(tx, id, { name: ctx.tenantName, public_code: ctx.publicCode }, this.env.CARD_URL, 1000);
      const activity: unknown[] = [];
      let cursor: string | undefined;
      do {
        const page = await customerHistory(tx, id, { limit: 100, ...(cursor && { cursor }) });
        activity.push(...page.items.map(({ at, label, quantity, measure, unit }) => ({ at, label, quantity, measure, unit })));
        cursor = page.nextCursor ?? undefined;
      } while (cursor && activity.length < 10_000);
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'customer.data_copied', resource: 'tenant_customers', resourceId: id });
      return {
        establishment: ctx.tenantName, generatedAt: new Date().toISOString(),
        profile: { name: c.name, phone: c.phone, email: c.email, birthDate: iso(c.birth_date)?.slice(0, 10) ?? null, preferences: c.preferences, joinedAt: iso(c.joined_at), status: c.status },
        consents: consents.map((k) => ({ purpose: k.purpose, channel: k.channel, noticeVersion: k.notice_version, grantedAt: iso(k.granted_at), revokedAt: iso(k.revoked_at) })),
        walletCards: passes.map((p) => ({ wallet: p.provider, code: p.code, active: p.status === 'active', createdAt: iso(p.created_at) })),
        notes: notes.map((n) => ({ body: n.body, createdAt: iso(n.created_at) })),
        messages: messages.filter((m) => m.sentAt).map((m) => ({ purpose: m.purpose, text: m.text, sentAt: m.sentAt, deliveredAt: m.deliveredAt, readAt: m.readAt })), activity, truncated: Boolean(cursor),
      };
    });
  }

  /**
   * Remove o que identifica a pessoa e mantém movimentos e valores, que passam a apontar para um cadastro sem titular.
   * O login do cliente e os cartões dele em outros estabelecimentos não mudam.
   */
  @WhileSuspended()
  @Staff('customer.manage') @Doc('Excluir os dados pessoais do cliente. Não pode ser desfeito.', { body: anonymizeCustomer })
  @Post('anonymize') @HttpCode(200)
  async anonymize(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(anonymizeCustomer)) { reason }: z.output<typeof anonymizeCustomer>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const c = await this.attendance.lockedCustomer(tx, id);
      if (c.anonymized_at) throw conflict('CUSTOMER_ANONYMIZED', 'Os dados deste cliente já foram removidos.');
      await releaseStale(tx, id);
      const open = (await tx.purchases.count({ where: { tenant_customer_id: id, status: 'open' } })) + (await tx.redemptions.count({ where: { tenant_customer_id: id, status: 'reserved', expires_at: { gt: new Date() } } }));
      if (open) throw conflict('CUSTOMER_BUSY', 'Há uma compra ou um resgate em andamento. Conclua ou cancele antes de excluir.');
      const now = new Date();
      for (const r of await tx.referrals.findMany({ where: { OR: [{ referrer_id: id }, { referred_id: id }], status: { in: ['captured', 'associated', 'pending'] } }, orderBy: { id: 'asc' } })) {
        await rejectReferral(tx, r, 'customer_removed', ctx.actor);
      }
      const mine = { where: { tenant_customer_id: id } };
      await tx.customer_notes.deleteMany(mine);
      await tx.tag_assignments.deleteMany(mine);
      await tx.identification_codes.deleteMany(mine);
      await tx.device_requests.deleteMany(mine);
      await suppressPending(tx, mine.where, 'customer_removed');
      await revokePasses(tx, ctx.tenantId, mine.where, 'customer_removed', ctx.actor);
      await tx.messages.updateMany({ ...mine, data: { variables: {} } });
      await tx.consents.updateMany({ where: { ...mine.where, revoked_at: null }, data: { revoked_at: now } });
      await tx.coupons.updateMany({ ...mine, data: { status: 'inactive' } });
      await tx.reward_grants.updateMany({ where: { ...mine.where, status: { in: ['available', 'reserved'] } }, data: { status: 'cancelled', closed_at: now } });
      await tx.redemptions.updateMany({ where: { ...mine.where, status: 'reserved' }, data: { status: 'expired', closed_at: now } });
      await tx.privacy_requests.updateMany({ ...mine, data: { details: '' } });
      await tx.privacy_requests.updateMany({ where: { ...mine.where, status: 'open' }, data: { status: 'done', closed_at: now, closed_by: ctx.staffId } });
      // Arquivos já gerados podem conter esta pessoa.
      await tx.export_jobs.updateMany({ where: { kind: 'customers', status: 'ready' }, data: { status: 'expired', content: null } });
      await tx.tenant_customers.update({
        where: { id },
        data: {
          customer_id: null, name: PRIVACY_REMOVED, phone: null, email: null, birth_date: null, preferences: '', referral_code: null, whatsapp_user_id: null, status: 'inactive', anonymized_at: now,
          phone_guard: phoneGuard(this.env, ctx.tenantId, c.phone!),
        },
      });
      await forgetResponses(tx, id);
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'customer.anonymized', resource: 'tenant_customers', resourceId: id, data: { reason } });
      return { ok: true };
    });
  }
}

@ApiTags('CRM')
@Controller('tenant/privacy-requests')
export class PrivacyController {
  constructor(@Inject(Db) private readonly db: Db) {}

  @Staff('customer.manage') @Doc('Pedidos de acesso, correção e exclusão', { query: privacyQuery })
  @Get()
  async list(@Ctx() ctx: TenantCtx, @Query(new Zod(privacyQuery)) { status }: z.output<typeof privacyQuery>): Promise<PrivacyRequestItem[]> {
    const rows = await this.db.tenant(ctx.tenantId, (tx) => tx.privacy_requests.findMany({
      where: { status }, include: { customer: true }, orderBy: { created_at: status === 'open' ? 'asc' : 'desc' }, take: 200,
    }));
    return rows.map((r) => ({
      id: r.id, type: r.type as PrivacyRequestItem['type'], details: r.details, status: r.status, response: r.response, customer: { id: r.customer.id, name: r.customer.name },
      createdAt: r.created_at.toISOString(), closedAt: iso(r.closed_at),
    }));
  }

  @WhileSuspended()
  @Staff('customer.manage') @Doc('Responder ao pedido. O cliente vê a resposta no cartão.', { body: privacyAnswer })
  @Patch(':id')
  async answer(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(privacyAnswer)) body: z.output<typeof privacyAnswer>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const request = await tx.privacy_requests.findUnique({ where: { id } });
      if (!request) throw notFound('Pedido');
      if (request.type === 'deletion' && body.status === 'done') throw conflict('DELETION_PENDING', 'Para atender, exclua os dados pelo perfil do cliente. O pedido é encerrado junto.');
      const { count } = await tx.privacy_requests.updateMany({ where: { id, status: 'open' }, data: { status: body.status, response: body.response, closed_at: new Date(), closed_by: ctx.staffId } });
      if (!count) throw conflict('REQUEST_CLOSED', 'Este pedido já foi respondido.');
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: `privacy.${body.status}`, resource: 'privacy_requests', resourceId: id, data: { type: request.type } });
      return { ok: true };
    });
  }
}

@ApiTags('CRM')
@Controller('tenant/alerts')
export class AlertsController {
  constructor(@Inject(Db) private readonly db: Db) {}

  @Staff('customer.read', 'audit.read') @Doc('Atividades fora do comum para revisar', { query: alertQuery })
  @Get()
  async list(@Ctx() ctx: TenantCtx, @Query(new Zod(alertQuery)) { status }: z.output<typeof alertQuery>): Promise<ReviewAlert[]> {
    const rows = await this.db.tenant(ctx.tenantId, (tx) => tx.review_alerts.findMany({ where: { status }, include: { customer: true }, orderBy: { created_at: 'desc' }, take: 200 }));
    const staff = await this.db.client.staff_users.findMany({ where: { id: { in: rows.flatMap((r) => r.staff_id ?? []) } }, select: { id: true, name: true } });
    return rows.map((r) => ({
      id: r.id, kind: r.kind as AlertKind, status: r.status, customer: r.customer && { id: r.customer.id, name: r.customer.name }, staff: staff.find((s) => s.id === r.staff_id)?.name ?? null,
      data: r.data as Record<string, unknown>, note: r.note, createdAt: r.created_at.toISOString(), resolvedAt: iso(r.resolved_at),
    }));
  }

  @Staff('customer.read', 'audit.read') @Doc('Encerrar a revisão. Não altera saldo nem bloqueia ninguém.', { body: alertResolve })
  @Patch(':id')
  async resolve(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(alertResolve)) body: z.output<typeof alertResolve>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      if (!(await tx.review_alerts.findUnique({ where: { id } }))) throw notFound('Alerta');
      const { count } = await tx.review_alerts.updateMany({ where: { id, status: 'open' }, data: { ...body, resolved_by: ctx.staffId, resolved_at: new Date() } });
      if (!count) throw conflict('ALERT_CLOSED', 'Este alerta já foi revisado.');
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: `alert.${body.status}`, resource: 'review_alerts', resourceId: id });
      return { ok: true };
    });
  }
}
