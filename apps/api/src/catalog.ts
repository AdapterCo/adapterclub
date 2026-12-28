/** Recompensas e programas de fidelidade versionados. */
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import {
  type CatalogItem, catalogItemInput, catalogItemStatus, type CatalogReward, type Program, programInput, programPause, type Reward, rewardInput, rewardStatus, type StampRules, summarizeStampRules, summarizeValueRules, type UnitScope,
  type ValueRules,
} from '@club/contracts';
import { type catalog_items, Db, type program_versions, type rewards, type Tx } from '@club/db';
import { rewardOf, snapshotReward } from '@club/domain';
import type { z } from 'zod';
import { Ctx, Staff, type TenantCtx, requireFeature } from './access.ts';
import { processImage, Storage } from './adapters.ts';
import { audit, conflict, dayWindow, Doc, ENV, type Env, Id, invalid, localDay, notFound, rateLimit, validateUnits, Zod } from './core.ts';

const imageUrl = (env: Env, r: rewards) => (r.image_key ? `${env.API_URL}/v1/files/${r.image_key}` : null);
const lastDay = (r: rewards, timezone: string) => r.available_until && localDay(new Date(r.available_until.getTime() - 1), timezone);
const toReward = (env: Env, r: rewards, timezone: string): Reward => ({
  id: r.id, kind: r.kind, name: r.name, description: r.description, terms: r.terms, value: r.value, status: r.status, version: r.version,
  imageUrl: imageUrl(env, r), pointsProgramId: r.points_program_id, pointsCost: r.points_cost === null ? null : Number(r.points_cost), stock: r.stock,
  perCustomerLimit: r.per_customer_limit, availableUntil: lastDay(r, timezone), units: r.units as UnitScope,
});

/** Recompensas que o cliente pode trocar por pontos. */
export async function customerCatalog(tx: Tx, env: Env, customerId: string, timezone: string): Promise<CatalogReward[]> {
  const rows = await tx.rewards.findMany({
    where: { status: 'active', points_program: { status: 'published' }, OR: [{ available_until: null }, { available_until: { gt: new Date() } }] }, orderBy: { points_cost: 'asc' },
  });
  const taken = await tx.reward_grants.groupBy({
    by: ['reward_id'], where: { tenant_customer_id: customerId, points_cost: { not: null }, status: { in: ['reserved', 'redeemed'] } }, _count: true,
  });
  return rows.map((r) => ({
    id: r.id, name: r.name, description: r.description, terms: r.terms, imageUrl: imageUrl(env, r), pointsProgramId: r.points_program_id!, pointsCost: Number(r.points_cost),
    soldOut: r.stock === 0, limitReached: r.per_customer_limit !== null && (taken.find((t) => t.reward_id === r.id)?._count ?? 0) >= r.per_customer_limit,
    availableUntil: lastDay(r, timezone), units: r.units as UnitScope,
  }));
}

const toItem = (i: catalog_items): CatalogItem => ({ id: i.id, kind: i.kind, name: i.name, priceCents: Number(i.price_cents), eligible: i.eligible, status: i.status });

@ApiTags('Serviços e produtos')
@Controller('tenant/catalog-items')
export class CatalogItemsController {
  constructor(@Inject(Db) private readonly db: Db) {}

  private async fields(tx: Tx, tenantId: string, body: z.output<typeof catalogItemInput>, id?: string) {
    // Uma alteração da lista por vez, para dois cadastros simultâneos não disputarem o mesmo nome.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`catalog:${tenantId}`}, 0))`;
    const [same] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM catalog_items WHERE lower(name) = lower(${body.name})`;
    if (same && same.id !== id) throw invalid('name', 'Já existe um item com este nome');
    return { kind: body.kind, name: body.name, price_cents: body.priceCents, eligible: body.eligible };
  }

  @Staff() @Doc('Lista de serviços e produtos, usada para registrar compras')
  @Get()
  async list(@Ctx() ctx: TenantCtx): Promise<CatalogItem[]> {
    return (await this.db.tenant(ctx.tenantId, (tx) => tx.catalog_items.findMany({ orderBy: [{ kind: 'asc' }, { name: 'asc' }], take: 500 }))).map(toItem);
  }

  @Staff('campaign.manage') @Doc('Cadastrar serviço ou produto', { body: catalogItemInput })
  @Post()
  create(@Ctx() ctx: TenantCtx, @Body(new Zod(catalogItemInput)) body: z.output<typeof catalogItemInput>): Promise<CatalogItem> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const data = await this.fields(tx, ctx.tenantId, body);
      if ((await tx.catalog_items.count()) >= 500) throw conflict('LIMIT_REACHED', 'A lista aceita até 500 itens.');
      const item = await tx.catalog_items.create({ data: { tenant_id: ctx.tenantId, ...data } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'catalog_item.created', resource: 'catalog_items', resourceId: item.id, data: { priceCents: body.priceCents } });
      return toItem(item);
    });
  }

  @Staff('campaign.manage') @Doc('Alterar serviço ou produto. Compras já registradas mantêm o preço da época.', { body: catalogItemInput })
  @Patch(':id')
  update(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(catalogItemInput)) body: z.output<typeof catalogItemInput>): Promise<CatalogItem> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const data = await this.fields(tx, ctx.tenantId, body, id);
      const before = await tx.catalog_items.findUnique({ where: { id } });
      if (!before) throw notFound('Item');
      const item = await tx.catalog_items.update({ where: { id }, data });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'catalog_item.updated', resource: 'catalog_items', resourceId: id, data: { fromCents: Number(before.price_cents), toCents: body.priceCents } });
      return toItem(item);
    });
  }

  @Staff('campaign.manage') @Doc('Ativar ou tirar da lista. O histórico fica.', { body: catalogItemStatus })
  @Patch(':id/status')
  status(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(catalogItemStatus)) body: z.output<typeof catalogItemStatus>): Promise<CatalogItem> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      if (!(await tx.catalog_items.findUnique({ where: { id } }))) throw notFound('Item');
      const item = await tx.catalog_items.update({ where: { id }, data: { status: body.status } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'catalog_item.updated', resource: 'catalog_items', resourceId: id, data: { status: body.status } });
      return toItem(item);
    });
  }
}

@ApiTags('Recompensas')
@Controller('tenant/rewards')
export class RewardsController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env, @Inject(Storage) private readonly storage: Storage) {}

  private async fields(tx: Tx, ctx: TenantCtx, body: z.output<typeof rewardInput>) {
    await validateUnits(tx, 'units', body.units);
    if (body.pointsProgramId && (await tx.programs.findUnique({ where: { id: body.pointsProgramId } }))?.type !== 'points') throw invalid('pointsProgramId', 'Escolha um programa de pontos');
    const { end } = await dayWindow(tx, null, body.availableUntil, ctx.timezone);
    return {
      kind: body.kind, name: body.name, description: body.description, terms: body.terms, value: body.value ?? null, points_program_id: body.pointsProgramId, points_cost: body.pointsCost,
      per_customer_limit: body.perCustomerLimit, available_until: end, units: body.units, ...(body.stock !== undefined && { stock: body.stock }),
    };
  }

  @Staff() @Doc('Catálogo de recompensas')
  @Get()
  async list(@Ctx() ctx: TenantCtx) {
    return (await this.db.tenant(ctx.tenantId, (tx) => tx.rewards.findMany({ orderBy: { created_at: 'desc' } }))).map((r) => toReward(this.env, r, ctx.timezone));
  }

  @Staff('campaign.manage') @Doc('Criar recompensa', { body: rewardInput })
  @Post()
  async create(@Ctx() ctx: TenantCtx, @Body(new Zod(rewardInput)) body: z.output<typeof rewardInput>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const reward = await tx.rewards.create({ data: { tenant_id: ctx.tenantId, ...(await this.fields(tx, ctx, body)) } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'reward.created', resource: 'rewards', resourceId: reward.id });
      return toReward(this.env, reward, ctx.timezone);
    });
  }

  @Staff('campaign.manage') @Doc('Alterar recompensa. Direitos já conquistados não mudam.', { body: rewardInput })
  @Patch(':id')
  async update(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(rewardInput)) body: z.output<typeof rewardInput>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      if (!(await tx.rewards.findUnique({ where: { id } }))) throw notFound('Recompensa');
      const reward = await tx.rewards.update({ where: { id }, data: { ...(await this.fields(tx, ctx, body)), version: { increment: 1 } } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'reward.updated', resource: 'rewards', resourceId: id, data: { version: reward.version } });
      return toReward(this.env, reward, ctx.timezone);
    });
  }

  @Staff('campaign.manage') @Doc('Enviar imagem da recompensa (campo "image")')
  @Post(':id/image') @UseInterceptors(FileInterceptor('image', { limits: { fileSize: 2 * 1024 * 1024, files: 1 } }))
  async image(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @UploadedFile() file: Express.Multer.File | undefined) {
    await rateLimit(this.db, 'reward-image', ctx.tenantId, 60, 3600);
    if (!file) throw invalid('image', 'Escolha uma imagem');
    const { key, data } = await processImage(file.buffer, 'image');
    if (!(await this.db.tenant(ctx.tenantId, (tx) => tx.rewards.findUnique({ where: { id } })))) throw notFound('Recompensa');
    await this.storage.put(key, data);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const reward = await tx.rewards.update({ where: { id }, data: { image_key: key } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'reward.image_updated', resource: 'rewards', resourceId: id });
      return toReward(this.env, reward, ctx.timezone);
    });
  }

  @Staff('campaign.manage') @Doc('Ativar ou inativar recompensa', { body: rewardStatus })
  @Patch(':id/status')
  async status(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(rewardStatus)) { status }: z.output<typeof rewardStatus>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      if (!(await tx.rewards.findUnique({ where: { id } }))) throw notFound('Recompensa');
      if (status === 'inactive') {
        const used = await tx.$queryRaw<unknown[]>`
          SELECT 1 FROM programs p JOIN program_versions v ON v.program_id = p.id AND v.version = p.current_version
          WHERE p.status = 'published' AND v.reward_id = ${id}::uuid LIMIT 1`;
        if (used.length) throw conflict('REWARD_IN_USE', 'Esta recompensa está em um programa publicado. Troque a recompensa do programa antes.');
      }
      const reward = await tx.rewards.update({ where: { id }, data: { status } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: `reward.${status}`, resource: 'rewards', resourceId: id });
      return toReward(this.env, reward, ctx.timezone);
    });
  }
}

type Input = z.output<typeof programInput>;
const rewardId = (input: Input) => (input.type === 'stamp' ? input.rewardId : null);

@ApiTags('Programas')
@Controller('tenant/programs')
export class ProgramsController {
  constructor(@Inject(Db) private readonly db: Db) {}

  private async load(tx: Tx, id?: string): Promise<Program[]> {
    const rows = await tx.programs.findMany({
      where: id ? { id } : {}, orderBy: { created_at: 'desc' },
      include: { versions: { include: { reward: true }, orderBy: { version: 'desc' } } },
    });
    const view = (v?: program_versions & { reward: rewards | null }) => {
      if (!v) return null;
      if (!v.reward) return { version: v.version, rules: v.rules, rewardId: null, rewardName: null, summary: summarizeValueRules(v.rules as ValueRules) };
      const rules = v.rules as StampRules;
      const rewardName = v.published_at ? rewardOf(v).name : v.reward.name;
      return { version: v.version, rules, rewardId: v.reward_id, rewardName, summary: summarizeStampRules(rules, rewardName) };
    };
    return rows.map((p) => ({
      id: p.id, name: p.name, type: p.type, status: p.status, currentVersion: p.current_version,
      published: view(p.versions.find((v) => v.version === p.current_version)), draft: view(p.versions.find((v) => !v.published_at)),
    }) as Program); // regras validadas pelo schema do tipo na gravação
  }

  private async validate(tx: Tx, input: Input) {
    if (input.type === 'stamp') {
      const reward = await tx.rewards.findUnique({ where: { id: input.rewardId } });
      if (reward?.status !== 'active') throw invalid('rewardId', 'Escolha uma recompensa ativa');
    }
    for (const field of ['accrualUnits', 'redemptionUnits'] as const) await validateUnits(tx, `rules.${field}`, input.rules[field]);
  }

  @Staff() @Doc('Programas com versão publicada e rascunho')
  @Get()
  list(@Ctx() ctx: TenantCtx) {
    return this.db.tenant(ctx.tenantId, (tx) => this.load(tx));
  }

  @Staff('campaign.manage') @Doc('Criar programa em rascunho', { body: programInput })
  @Post()
  async create(@Ctx() ctx: TenantCtx, @Body(new Zod(programInput)) body: Input) {
    if (body.type !== 'stamp') requireFeature(ctx, body.type);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      await this.validate(tx, body);
      const program = await tx.programs.create({ data: { tenant_id: ctx.tenantId, type: body.type, name: body.name } });
      await tx.program_versions.create({ data: { tenant_id: ctx.tenantId, program_id: program.id, version: 1, rules: body.rules, reward_id: rewardId(body) } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'program.created', resource: 'programs', resourceId: program.id });
      return (await this.load(tx, program.id))[0];
    });
  }

  @Staff('campaign.manage') @Doc('Salvar rascunho. A versão publicada continua valendo.', { body: programInput })
  @Patch(':id')
  async update(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(programInput)) body: Input) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const program = await tx.programs.findUnique({ where: { id }, include: { versions: { orderBy: { version: 'desc' }, take: 1 } } });
      if (!program) throw notFound('Programa');
      if (program.type !== body.type) throw invalid('type', 'O tipo do programa não muda. Crie outro programa.');
      await this.validate(tx, body);
      await tx.programs.update({ where: { id }, data: { name: body.name } });
      const last = program.versions[0]!;
      const data = { rules: body.rules, reward_id: rewardId(body) };
      if (last.published_at) await tx.program_versions.create({ data: { tenant_id: ctx.tenantId, program_id: id, version: last.version + 1, ...data } });
      else await tx.program_versions.update({ where: { id: last.id }, data });
      return (await this.load(tx, id))[0];
    });
  }

  @Staff('campaign.manage') @Doc('Publicar o rascunho como nova versão')
  @Post(':id/publish') @HttpCode(200)
  async publish(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const program = await tx.programs.findUnique({ where: { id } });
      if (!program) throw notFound('Programa');
      const draft = await tx.program_versions.findFirst({ where: { program_id: id, published_at: null } });
      if (!draft) throw conflict('NOTHING_TO_PUBLISH', 'Não há alterações para publicar.');
      // Programa já publicado pode ser ajustado: o plano não prende o cliente a uma regra antiga.
      if (!program.current_version && program.type !== 'stamp') requireFeature(ctx, program.type);
      const { rules } = programInput.parse({ type: program.type, name: program.name, rewardId: draft.reward_id ?? undefined, rules: draft.rules });
      await this.validate(tx, { type: program.type, name: program.name, rewardId: draft.reward_id, rules } as Input);
      if (rules.accrualUnits !== 'all' || rules.redemptionUnits !== 'all') {
        const units = await tx.units.findMany({ select: { id: true } });
        const allowed = (list: 'all' | string[], unit: string) => list === 'all' || list.includes(unit);
        await tx.program_units.createMany({
          data: units.map((u) => ({
            tenant_id: ctx.tenantId, program_version_id: draft.id, unit_id: u.id,
            can_accrue: allowed(rules.accrualUnits, u.id), can_redeem: allowed(rules.redemptionUnits, u.id),
          })).filter((u) => u.can_accrue || u.can_redeem),
        });
      }
      const now = new Date();
      await tx.program_versions.update({ where: { id: draft.id }, data: { published_at: now, ...(draft.reward_id && { reward_snapshot: snapshotReward(await tx.rewards.findUniqueOrThrow({ where: { id: draft.reward_id } })) }) } });
      await tx.programs.update({ where: { id }, data: { status: 'published', current_version: draft.version, published_at: program.published_at ?? now } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'program.published', resource: 'programs', resourceId: id, data: { version: draft.version, rules } });
      return (await this.load(tx, id))[0];
    });
  }

  @Staff('campaign.manage') @Doc('Pausar ou retomar. Pausado não emite benefícios; saldos e recompensas conquistados continuam válidos.', { body: programPause })
  @Patch(':id/status')
  async status(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(programPause)) { status }: z.output<typeof programPause>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const program = await tx.programs.findUnique({ where: { id } });
      if (!program) throw notFound('Programa');
      if (!program.current_version) throw conflict('NOT_PUBLISHED', 'Publique o programa antes.');
      if (status === 'published' && program.status !== 'published' && program.type !== 'stamp') requireFeature(ctx, program.type);
      await tx.programs.update({ where: { id }, data: { status } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: `program.${status}`, resource: 'programs', resourceId: id });
      return (await this.load(tx, id))[0];
    });
  }
}
