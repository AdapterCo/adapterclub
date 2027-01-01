/** Empresa, unidades, identidade visual e link de captação. */
import { assertRoom, startSubscription } from '@club/domain';
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import {
  type Branding, brandingUpdate, type CaptureLink, publicationUpdate, tenantCreate, tenantUpdate, type Unit, unitCreate, unitUpdate,
} from '@club/contracts';
import { Db, type tenant_branding, type Tx, type units } from '@club/db';
import QRCode from 'qrcode';
import type { z } from 'zod';
import { Ctx, Staff, StaffSession, type StaffSessionCtx, type TenantCtx } from './access.ts';
import { processImage, Storage } from './adapters.ts';
import { ApiException, audit, conflict, Doc, ENV, type Env, Id, invalid, notFound, rateLimit, shortCode, Zod } from './core.ts';

export const toBranding = (env: Env, b: tenant_branding): Branding => ({
  version: b.version, logoUrl: b.logo_ref && `${env.API_URL}/v1/files/${b.logo_ref}`, primaryColor: b.primary_color,
  secondaryColor: b.secondary_color, headline: b.headline, description: b.description, terms: b.terms, privacyNotice: b.privacy_notice,
});
export const publishedBranding = (tx: Tx, tenantId: string) =>
  tx.tenant_branding.findFirst({ where: { tenant_id: tenantId, published_at: { not: null } }, orderBy: { version: 'desc' } });

const toUnit = (u: units): Unit => ({ id: u.id, name: u.name, address: u.address, phone: u.phone, status: u.status });

const initialBranding = (name: string) => ({
  version: 1, primary_color: '#006afd', secondary_color: '#ffc933', headline: `Clube de vantagens ${name}`.slice(0, 80),
  terms: `Os benefícios são oferecidos por ${name} e valem somente neste estabelecimento. Carimbos e recompensas não têm valor em dinheiro e não podem ser transferidos.`,
  privacy_notice: `${name} usa seu nome e telefone para identificar seu cartão e registrar suas visitas. Você pode pedir acesso, correção ou exclusão dos seus dados na área do cliente.`,
});

const isUniqueViolation = (e: unknown) => (e as { code?: string }).code === 'P2002';

@ApiTags('Estabelecimento')
@Controller()
export class TenantsController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env, @Inject(Storage) private readonly storage: Storage) {}

  @StaffSession() @Doc('Criar empresa com a primeira unidade', { body: tenantCreate })
  @Post('tenants')
  async create(@Ctx() ctx: StaffSessionCtx, @Body(new Zod(tenantCreate)) body: z.output<typeof tenantCreate>) {
    await rateLimit(this.db, 'tenant-create', ctx.staffId, 10, 86_400);
    const id = crypto.randomUUID();
    await this.db.tenant(id, async (tx) => {
      await tx.tenants.create({
        data: {
          id, public_code: shortCode(12), name: body.name, segment: body.segment, timezone: body.timezone,
          contact_email: body.contactEmail ?? null, contact_phone: body.contactPhone ?? null,
        },
      });
      await startSubscription(tx, id);
      await tx.units.create({ data: { tenant_id: id, name: body.unitName, address: body.unitAddress || null } });
      await tx.memberships.create({ data: { tenant_id: id, staff_id: ctx.staffId, role: 'owner', all_units: true, status: 'active' } });
      await tx.tenant_branding.create({ data: { tenant_id: id, ...initialBranding(body.name) } });
      await audit(tx, ctx.actor, { tenantId: id, action: 'tenant.created', resource: 'tenants', resourceId: id });
    });
    await this.db.client.auth_sessions.update({ where: { id: ctx.sessionId }, data: { active_tenant_id: id } });
    return { id };
  }

  @StaffSession() @Doc('Empresas do operador')
  @Get('tenants')
  async list(@Ctx() ctx: StaffSessionCtx) {
    const rows = await this.db.staff(ctx.staffId, (tx) => tx.memberships.findMany({
      where: { staff_id: ctx.staffId, status: 'active' }, include: { tenant: true },
    }));
    return rows.map((m) => ({ id: m.tenant_id, name: m.tenant.name, role: m.role, status: m.tenant.status }));
  }

  @Staff() @Doc('Empresa ativa')
  @Get('tenant')
  async get(@Ctx() ctx: TenantCtx) {
    const t = await this.db.client.tenants.findUniqueOrThrow({ where: { id: ctx.tenantId } });
    return {
      id: t.id, name: t.name, segment: t.segment, timezone: t.timezone, contactEmail: t.contact_email, contactPhone: t.contact_phone,
      status: t.status, publicationStatus: t.publication_status,
    };
  }

  @Staff('tenant.manage') @Doc('Alterar dados da empresa', { body: tenantUpdate })
  @Patch('tenant')
  async update(@Ctx() ctx: TenantCtx, @Body(new Zod(tenantUpdate)) body: z.output<typeof tenantUpdate>) {
    await this.db.tenant(ctx.tenantId, async (tx) => {
      await tx.tenants.update({
        where: { id: ctx.tenantId },
        data: { name: body.name, segment: body.segment, timezone: body.timezone, contact_email: body.contactEmail, contact_phone: body.contactPhone },
      });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'tenant.updated', resource: 'tenants', resourceId: ctx.tenantId, data: { fields: Object.keys(body) } });
    });
    return { ok: true };
  }

  @Staff('tenant.manage') @Doc('Publicar ou pausar a página pública', { body: publicationUpdate })
  @Post('tenant/publication') @HttpCode(200)
  async publication(@Ctx() ctx: TenantCtx, @Body(new Zod(publicationUpdate)) { status }: z.output<typeof publicationUpdate>) {
    await this.db.tenant(ctx.tenantId, async (tx) => {
      if (status === 'published') {
        if (!(await publishedBranding(tx, ctx.tenantId))) throw conflict('BRANDING_NOT_PUBLISHED', 'Publique a personalização antes.');
        if (!(await tx.programs.count({ where: { status: 'published' } }))) throw conflict('NO_PUBLISHED_PROGRAM', 'Publique um programa de fidelidade antes.');
        const owner = { role: 'owner', status: 'active' } as const;
        if (!(await tx.memberships.count({ where: { ...owner, staff: { email_verified_at: { not: null } } } }))) {
          throw conflict('EMAIL_NOT_CONFIRMED', ctx.role === 'owner' ? 'Confirme o seu e-mail antes de publicar. Enviamos um link para ele.' : 'O proprietário da empresa precisa confirmar o e-mail dele antes.');
        }
      }
      await tx.tenants.update({ where: { id: ctx.tenantId }, data: { publication_status: status } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: `tenant.${status}`, resource: 'tenants', resourceId: ctx.tenantId });
    });
    return { ok: true };
  }

  // ---------- Unidades ----------
  @Staff() @Doc('Unidades visíveis ao operador')
  @Get('tenant/units')
  async units(@Ctx() ctx: TenantCtx): Promise<Unit[]> {
    const rows = await this.db.tenant(ctx.tenantId, (tx) => tx.units.findMany({
      where: ctx.allUnits ? {} : { id: { in: ctx.unitIds } }, orderBy: { name: 'asc' },
    }));
    return rows.map(toUnit);
  }

  @Staff('unit.manage') @Doc('Criar unidade', { body: unitCreate })
  @Post('tenant/units')
  async createUnit(@Ctx() ctx: TenantCtx, @Body(new Zod(unitCreate)) body: z.output<typeof unitCreate>): Promise<Unit> {
    try {
      return await this.db.tenant(ctx.tenantId, async (tx) => {
        await assertRoom(tx, ctx.tenantId, 'units');
        const unit = await tx.units.create({ data: { tenant_id: ctx.tenantId, name: body.name, address: body.address || null, phone: body.phone ?? null } });
        await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'unit.created', resource: 'units', resourceId: unit.id });
        return toUnit(unit);
      });
    } catch (e) {
      throw isUniqueViolation(e) ? invalid('name', 'Já existe uma unidade com este nome') : e;
    }
  }

  @Staff('unit.manage') @Doc('Alterar unidade', { body: unitUpdate })
  @Patch('tenant/units/:id')
  async updateUnit(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(unitUpdate)) body: z.output<typeof unitUpdate>): Promise<Unit> {
    try {
      return await this.db.tenant(ctx.tenantId, async (tx) => {
        const before = await tx.units.findUnique({ where: { id } });
        if (!before) throw notFound('Unidade');
        if (body.status === 'active' && before.status !== 'active') await assertRoom(tx, ctx.tenantId, 'units');
        const unit = await tx.units.update({ where: { id }, data: body });
        if (body.status === 'inactive' && !(await tx.units.count({ where: { status: 'active' } }))) {
          throw conflict('LAST_UNIT', 'Mantenha ao menos uma unidade ativa.');
        }
        await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'unit.updated', resource: 'units', resourceId: id, data: { fields: Object.keys(body) } });
        return toUnit(unit);
      });
    } catch (e) {
      throw isUniqueViolation(e) ? invalid('name', 'Já existe uma unidade com este nome') : e;
    }
  }

  // ---------- Personalização ----------
  /** Devolve o rascunho atual ou cria um a partir da última versão publicada. */
  private async draft(tx: Tx, tenantId: string) {
    const draft = await tx.tenant_branding.findFirst({ where: { tenant_id: tenantId, published_at: null } });
    if (draft) return draft;
    const { id: _id, published_at: _p, created_at: _c, updated_at: _u, ...last } = (await publishedBranding(tx, tenantId))!;
    return tx.tenant_branding.create({ data: { ...last, version: last.version + 1 } });
  }

  @Staff('tenant.manage') @Doc('Rascunho e versão publicada da identidade visual')
  @Get('tenant/branding')
  async branding(@Ctx() ctx: TenantCtx) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const draft = await tx.tenant_branding.findFirst({ where: { published_at: null } });
      const published = await publishedBranding(tx, ctx.tenantId);
      return { draft: draft && toBranding(this.env, draft), published: published && toBranding(this.env, published) };
    });
  }

  @Staff() @Doc('Marca para exibir o cartão no painel: a publicada ou, antes dela, o rascunho')
  @Get('tenant/branding/current')
  async currentBranding(@Ctx() ctx: TenantCtx) {
    return this.db.tenant(ctx.tenantId, async (tx) =>
      toBranding(this.env, (await publishedBranding(tx, ctx.tenantId)) ?? (await tx.tenant_branding.findFirstOrThrow({ where: { published_at: null } }))));
  }

  @Staff('tenant.manage') @Doc('Salvar rascunho da identidade visual', { body: brandingUpdate })
  @Patch('tenant/branding')
  async updateBranding(@Ctx() ctx: TenantCtx, @Body(new Zod(brandingUpdate)) b: z.output<typeof brandingUpdate>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const { id } = await this.draft(tx, ctx.tenantId);
      const saved = await tx.tenant_branding.update({
        where: { id },
        data: {
          primary_color: b.primaryColor, secondary_color: b.secondaryColor, headline: b.headline, description: b.description,
          terms: b.terms, privacy_notice: b.privacyNotice,
        },
      });
      return toBranding(this.env, saved);
    });
  }

  @Staff('tenant.manage') @Doc('Enviar logo para o rascunho (multipart, campo "logo")')
  @Post('tenant/branding/logo') @UseInterceptors(FileInterceptor('logo', { limits: { fileSize: 2 * 1024 * 1024, files: 1 } }))
  async logo(@Ctx() ctx: TenantCtx, @UploadedFile() file: Express.Multer.File | undefined) {
    await rateLimit(this.db, 'logo', ctx.tenantId, 30, 3600);
    if (!file) throw invalid('logo', 'Escolha uma imagem');
    const { key, data } = await processImage(file.buffer, 'logo');
    await this.storage.put(key, data);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const { id } = await this.draft(tx, ctx.tenantId);
      return toBranding(this.env, await tx.tenant_branding.update({ where: { id }, data: { logo_ref: key } }));
    });
  }

  @Staff('tenant.manage') @Doc('Publicar o rascunho')
  @Post('tenant/branding/publish') @HttpCode(200)
  async publishBranding(@Ctx() ctx: TenantCtx) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const draft = await tx.tenant_branding.findFirst({ where: { published_at: null } });
      if (!draft) throw conflict('NOTHING_TO_PUBLISH', 'Não há alterações para publicar.');
      const saved = await tx.tenant_branding.update({ where: { id: draft.id }, data: { published_at: new Date() } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'branding.published', resource: 'tenant_branding', resourceId: draft.id, data: { version: draft.version } });
      return toBranding(this.env, saved);
    });
  }

  @Staff() @Doc('URL permanente e QR Code. A mesma URL serve para a tag NFC.')
  @Get('tenant/capture-link')
  async captureLink(@Ctx() ctx: TenantCtx): Promise<CaptureLink> {
    const url = `${this.env.CARD_URL}/c/${ctx.publicCode}`;
    const [svg, png] = await Promise.all([
      QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 4 }),
      QRCode.toDataURL(url, { errorCorrectionLevel: 'M', margin: 4, width: 1024 }),
    ]);
    return { url, publicationStatus: ctx.publicationStatus, svg, png };
  }
}

/** Estabelecimento acessível ao público: publicado e em operação. Caso contrário, 404 uniforme. */
export async function findOpenTenant(db: Db, code: string) {
  const tenant = /^[A-Z2-9]{12}$/.test(code) ? await db.client.tenants.findUnique({ where: { public_code: code } }) : null;
  if (!tenant || tenant.publication_status !== 'published' || !['trial', 'active'].includes(tenant.status)) {
    throw new ApiException(404, 'NOT_FOUND', 'Este clube não está disponível no momento.');
  }
  return tenant;
}
