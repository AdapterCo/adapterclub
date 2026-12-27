/** Cartão na Apple Wallet e na Google Wallet: emissão para o cliente, serviço de atualização da Apple e situação no painel. */
import { Body, Controller, Delete, Get, HttpCode, Inject, Logger, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type CardWallet, type WalletIssued, type WalletProvider, walletProvider, type WalletStatus } from '@club/contracts';
import { Db, type wallet_passes } from '@club/db';
import { type AppleWallet, enabledWallets, entitlementsOf, issuePass, passContent, type PassContent, publishPass, revokePasses, type Wallets } from '@club/domain';
import type { Request, Response } from 'express';
import sharp from 'sharp';
import { z } from 'zod';
import { Ctx, Customer, type CustomerCtx, Public, Staff, type TenantCtx, Webhook } from './access.ts';
import { Storage } from './adapters.ts';
import { ApiException, conflict, Doc, Id, notFound, rateLimit, sameHash, Zod } from './core.ts';
import { ownCard } from './portal.ts';
import { findOpenTenant, publishedBranding } from './tenants.ts';

export const WALLETS = Symbol('WALLETS');
const PKPASS = 'application/vnd.apple.pkpass';
const Provider = new Zod(walletProvider);

// ---------- Imagens ----------
type Brand = Pick<PassContent, 'logoKey' | 'primaryColor'>;
/** Sem logo: o selo do cartão na cor da marca. Sem texto, porque o servidor pode não ter fontes. */
const seal = (color: string) => {
  const points = Array.from({ length: 48 }, (_, i) => {
    const angle = (i / 48) * Math.PI * 2;
    const r = i % 2 ? 44 : 48;
    return `${(50 + r * Math.cos(angle)).toFixed(1)},${(50 + r * Math.sin(angle)).toFixed(1)}`;
  }).join(' ');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="660" height="660"><polygon points="${points}" fill="${color}"/><circle cx="50" cy="50" r="36" fill="none" stroke="#fff" stroke-width="2.5"/><path d="M33 51l12 12 23-25" fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/></svg>`);
};
async function source(storage: Storage, brand: Brand) {
  return (brand.logoKey && (await storage.get(brand.logoKey))) || seal(brand.primaryColor);
}
/** Quadrado branco com margem: a máscara circular do Google e o ícone do iPhone não cortam o logo. */
const square = (image: Buffer, size: number, margin: number) => {
  const inner = Math.round(size * (1 - margin * 2));
  return sharp(image).resize(inner, inner, { fit: 'inside' }).toBuffer({ resolveWithObject: true }).then(({ data, info }) => {
    const [x, y] = [size - info.width, size - info.height];
    return sharp(data).extend({ left: x >> 1, right: x - (x >> 1), top: y >> 1, bottom: y - (y >> 1), background: '#ffffff' }).flatten({ background: '#ffffff' }).png().toBuffer();
  });
};
async function appleImages(storage: Storage, brand: Brand): Promise<Record<string, Buffer>> {
  const image = await source(storage, brand);
  const scales = [[1, ''], [2, '@2x'], [3, '@3x']] as const;
  const files = await Promise.all(scales.flatMap(([n, suffix]) => [
    square(image, 29 * n, 0.08).then((data) => [`icon${suffix}.png`, data] as const),
    sharp(image).resize(160 * n, 50 * n, { fit: 'inside' }).png().toBuffer().then((data) => [`logo${suffix}.png`, data] as const),
  ]));
  return Object.fromEntries(files);
}

/** Arquivo assinado com o estado atual do banco. */
async function appleFile(db: Db, storage: Storage, wallets: Wallets, apple: AppleWallet, pass: wallet_passes) {
  const content = await db.tenant(pass.tenant_id, (tx) => passContent(tx, pass, wallets.cardUrl));
  return apple.file(pass.id, content, pass.content_at, await appleImages(storage, content));
}

// ---------- Cliente ----------
@ApiTags('Cliente')
@Controller('me/cards/:id/wallet')
export class CardWalletsController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(WALLETS) private readonly wallets: Wallets, @Inject(Storage) private readonly storage: Storage) {}

  private get(provider: WalletProvider) {
    const wallet = this.wallets[provider];
    if (!wallet) throw new ApiException(404, 'WALLET_UNAVAILABLE', 'Esta carteira não está disponível. Use o cartão web.');
    return wallet;
  }

  @Customer() @Doc('Carteiras configuradas e se o cartão já foi emitido em cada uma. Lista vazia: use o cartão web.')
  @Get()
  list(@Ctx() ctx: CustomerCtx, @Param('id', Id) id: string): Promise<CardWallet[]> {
    return ownCard(this.db, ctx, id, async (tx, link) => {
      if (link.status !== 'active' || !(await entitlementsOf(tx, link.tenant_id)).features.has('wallets')) return [];
      const passes = await tx.wallet_passes.findMany({ where: { tenant_customer_id: id, status: 'active' } });
      return enabledWallets(this.wallets).map((provider) => ({ provider, simulated: this.wallets[provider]!.simulated, active: passes.some((p) => p.provider === provider) }));
    });
  }

  private async issue(ctx: CustomerCtx, id: string, provider: WalletProvider) {
    const wallet = this.get(provider);
    await rateLimit(this.db, 'wallet-issue', ctx.customerId, 30, 3600);
    return { simulated: wallet.simulated, pass: await ownCard(this.db, ctx, id, async (tx, link) => {
      // Cartão já emitido continua atualizando se o plano mudar; só a emissão depende dele.
      if (!(await entitlementsOf(tx, link.tenant_id)).features.has('wallets')) throw new ApiException(404, 'WALLET_UNAVAILABLE', 'Esta carteira não está disponível. Use o cartão web.');
      return issuePass(tx, this.wallets, link.tenant_id, id, provider, ctx.actor);
    }) };
  }

  @Customer() @Doc('Solicitar o passe da Apple. Repetir devolve o mesmo cartão.')
  @Post('apple') @HttpCode(200)
  async apple(@Ctx() ctx: CustomerCtx, @Param('id', Id) id: string): Promise<WalletIssued> {
    const { simulated } = await this.issue(ctx, id, 'apple');
    return { simulated, url: `${this.wallets.apiUrl}/v1/me/cards/${id}/wallet/apple.pkpass` };
  }

  @Customer() @Doc('Arquivo .pkpass do cartão, para abrir no iPhone')
  @Get('apple.pkpass')
  async file(@Ctx() ctx: CustomerCtx, @Param('id', Id) id: string, @Res() res: Response) {
    this.get('apple');
    await rateLimit(this.db, 'wallet-file', ctx.customerId, 60, 3600);
    const pass = await ownCard(this.db, ctx, id, (tx) => tx.wallet_passes.findFirst({ where: { tenant_customer_id: id, provider: 'apple', status: 'active' } }));
    if (!pass) throw notFound('Cartão');
    res.set({ 'Content-Type': PKPASS, 'Content-Disposition': 'attachment; filename="adapter-club.pkpass"' }).send(await appleFile(this.db, this.storage, this.wallets, this.wallets.apple!, pass));
  }

  @Customer() @Doc('Solicitar o link de salvar na Google Wallet. Repetir devolve o mesmo cartão.')
  @Post('google') @HttpCode(200)
  async google(@Ctx() ctx: CustomerCtx, @Param('id', Id) id: string): Promise<WalletIssued> {
    const { simulated, pass } = await this.issue(ctx, id, 'google');
    // O objeto precisa existir no Google antes do link. Nas atualizações seguintes, o worker cuida.
    if (!pass.synced_version) {
      // Quem espera na tela não aguarda o intervalo da última falha.
      if (pass.last_error) await ownCard(this.db, ctx, id, (tx) => tx.wallet_passes.updateMany({ where: { id: pass.id, last_error: { not: null } }, data: { due_at: new Date() } }));
      await publishPass(this.db, this.wallets, pass);
      const { synced_version } = await ownCard(this.db, ctx, id, (tx) => tx.wallet_passes.findUniqueOrThrow({ where: { id: pass.id } }));
      if (!synced_version) throw new ApiException(503, 'WALLET_TEMPORARY', 'A Google Wallet não respondeu agora. Tente de novo em instantes. Seu cartão web continua funcionando.');
    }
    return { simulated, url: this.wallets.google!.saveUrl(pass.provider_ref) };
  }

  @Customer() @Doc('Desativar o cartão da carteira. O cartão web continua.')
  @Delete(':provider')
  async revoke(@Ctx() ctx: CustomerCtx, @Param('id', Id) id: string, @Param('provider', Provider) provider: WalletProvider) {
    const revoked = await ownCard(this.db, ctx, id, (tx, link) => revokePasses(tx, link.tenant_id, { tenant_customer_id: id, provider }, 'customer', ctx.actor));
    if (!revoked) throw conflict('WALLET_NOT_ACTIVE', 'Não há cartão ativo nesta carteira.');
    return { ok: true };
  }
}

// ---------- Painel e logo público ----------
@ApiTags('Carteiras')
@Controller()
export class WalletsController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(WALLETS) private readonly wallets: Wallets, @Inject(Storage) private readonly storage: Storage) {}

  @Staff('tenant.manage') @Doc('Situação das carteiras: configuração, cartões emitidos e atualizações pendentes')
  @Get('tenant/wallets')
  async status(@Ctx() ctx: TenantCtx): Promise<WalletStatus[]> {
    const rows = await this.db.tenant(ctx.tenantId, (tx) => tx.$queryRaw<Pick<WalletStatus, 'provider' | 'active' | 'saved' | 'pending' | 'failing'>[]>`
      SELECT p.provider::text AS provider, count(*) FILTER (WHERE p.status = 'active')::int AS active,
        count(*) FILTER (WHERE p.status = 'active' AND (p.saved OR EXISTS (SELECT 1 FROM wallet_devices d WHERE d.pass_id = p.id)))::int AS saved,
        count(*) FILTER (WHERE p.last_error IS NULL AND p.due_at <= now())::int AS pending, count(*) FILTER (WHERE p.last_error IS NOT NULL)::int AS failing
      FROM wallet_passes p GROUP BY p.provider`);
    return walletProvider.options.map((provider) => {
      const wallet = this.wallets[provider];
      const { active = 0, saved = 0, pending = 0, failing = 0 } = rows.find((r) => r.provider === provider) ?? {};
      const problem = this.wallets.problems[provider];
      return { provider, mode: problem ? 'on' : !wallet ? 'off' : wallet.simulated ? 'dev' : 'on', problem, active, saved, pending, failing };
    });
  }

  @Public() @Doc('Logo do estabelecimento em PNG, no formato que o Google Wallet busca')
  @Get('wallet/logos/:file')
  async logo(@Param('file') file: string, @Res() res: Response) {
    const tenant = await findOpenTenant(this.db, file.replace(/\.png$/, ''));
    const branding = (await this.db.tenant(tenant.id, (tx) => publishedBranding(tx, tenant.id)))!;
    const image = await source(this.storage, { logoKey: branding.logo_ref, primaryColor: branding.primary_color });
    res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400', 'Cross-Origin-Resource-Policy': 'cross-origin' }).send(await square(image, 660, 0.15));
  }
}

// ---------- Serviço que o iPhone chama ----------
const registration = z.object({ pushToken: z.string().regex(/^[0-9a-fA-F]{32,200}$/) });
const deviceId = new Zod(z.string().regex(/^[\w-]{8,100}$/));
const logs = z.object({ logs: z.array(z.string()).max(50) });

/** Caminhos, cabeçalhos e respostas definidos pela Apple. Autenticado pelo token do próprio cartão, sem sessão. */
@ApiTags('Carteiras')
@Controller('wallet/apple/v1')
export class AppleWebServiceController {
  private readonly log = new Logger('AppleWallet');
  constructor(@Inject(Db) private readonly db: Db, @Inject(WALLETS) private readonly wallets: Wallets, @Inject(Storage) private readonly storage: Storage) {}

  private apple(passTypeId: string) {
    const { apple } = this.wallets;
    if (apple?.passTypeId !== passTypeId) throw notFound('Cartão');
    return apple;
  }
  /** Mesma resposta para cartão inexistente e token errado. */
  private async authorize(req: Request, passTypeId: string, serial: string) {
    const apple = this.apple(passTypeId);
    const denied = new ApiException(401, 'UNAUTHENTICATED', 'Cartão não reconhecido.');
    if (!z.uuid().safeParse(serial).success || !sameHash(req.header('authorization') ?? '', `ApplePass ${apple.token(serial)}`)) throw denied;
    await rateLimit(this.db, 'wallet-apple', serial, 300, 3600);
    const pass = await this.db.system((tx) => tx.wallet_passes.findFirst({ where: { id: serial, provider: 'apple' } }));
    if (!pass) throw denied;
    return { apple, pass };
  }

  @Webhook() @Doc('Apple: registrar aparelho para avisos de atualização', { body: registration })
  @Post('devices/:device/registrations/:type/:serial')
  async register(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('device', deviceId) device: string, @Param('type') type: string, @Param('serial') serial: string, @Body(new Zod(registration)) { pushToken }: z.output<typeof registration>) {
    const { pass } = await this.authorize(req, type, serial);
    const created = await this.db.tenant(pass.tenant_id, async (tx) => {
      const { count } = await tx.wallet_devices.createMany({ data: { tenant_id: pass.tenant_id, pass_id: pass.id, device_id: device, push_token: pushToken }, skipDuplicates: true });
      if (!count) await tx.wallet_devices.updateMany({ where: { pass_id: pass.id, device_id: device }, data: { push_token: pushToken } });
      return count > 0;
    });
    res.status(created ? 201 : 200);
    return {};
  }

  @Webhook() @Doc('Apple: remover o registro quando o cliente apaga o cartão')
  @Delete('devices/:device/registrations/:type/:serial')
  async unregister(@Req() req: Request, @Param('device', deviceId) device: string, @Param('type') type: string, @Param('serial') serial: string) {
    const { pass } = await this.authorize(req, type, serial);
    await this.db.tenant(pass.tenant_id, (tx) => tx.wallet_devices.deleteMany({ where: { pass_id: pass.id, device_id: device } }));
    return {};
  }

  @Webhook() @Doc('Apple: cartões deste aparelho que mudaram')
  @Get('devices/:device/registrations/:type')
  async updated(@Param('device', deviceId) device: string, @Param('type') type: string, @Query('passesUpdatedSince') since: string | undefined, @Res({ passthrough: true }) res: Response) {
    this.apple(type);
    await rateLimit(this.db, 'wallet-device', device, 300, 3600);
    const after = /^\d{10,15}$/.test(since ?? '') ? new Date(Number(since)) : new Date(0);
    // O protocolo não identifica a empresa aqui: a chave é o identificador aleatório do aparelho.
    const passes = await this.db.system((tx) => tx.wallet_passes.findMany({ where: { provider: 'apple', content_at: { gt: after }, devices: { some: { device_id: device } } }, select: { id: true, content_at: true } }));
    if (!passes.length) return void res.status(204);
    return { serialNumbers: passes.map((p) => p.id), lastUpdated: String(Math.max(...passes.map((p) => p.content_at.getTime()))) };
  }

  @Webhook() @Doc('Apple: versão atual do cartão')
  @Get('passes/:type/:serial')
  async latest(@Req() req: Request, @Param('type') type: string, @Param('serial') serial: string, @Res() res: Response) {
    const { apple, pass } = await this.authorize(req, type, serial);
    // Sem 304: a data HTTP tem precisão de segundos e esconderia duas mudanças seguidas.
    res.set({ 'Content-Type': PKPASS }).send(await appleFile(this.db, this.storage, this.wallets, apple, pass));
  }

  @Webhook() @Doc('Apple: erros relatados pelo aparelho', { body: logs })
  @Post('log') @HttpCode(200)
  async report(@Req() req: Request, @Body(new Zod(logs)) body: z.output<typeof logs>) {
    await rateLimit(this.db, 'wallet-log', req.ip ?? '', 60, 3600);
    // Sequências longas podem ser token ou identificador de aparelho.
    for (const line of body.logs.slice(0, 10)) this.log.warn(line.replace(/[^\x20-\x7e]/g, ' ').replace(/[\w-]{24,}/g, '[oculto]').slice(0, 300));
    return {};
  }
}
