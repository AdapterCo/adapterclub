/** Página pública do estabelecimento e área do cliente. */
import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  captureSession, type CardDetail, type CardSummary, type Establishment, joinTenant, pageQuery, preferencesQuery, preferencesUpdate,
  type JoinResult, type CardReferral, type OwnMessage, type OwnPrivacyRequest, privacyRequest, type PublicReferral, summarizeReferral, summarizeStampRules, summarizeValueRules, type ValueType,
} from '@club/contracts';
import { Db, type tenant_customers, type tenants, type Tx } from '@club/db';
import type { Request, Response } from 'express';
import QRCode from 'qrcode';
import type { z } from 'zod';
import { type ClubRequest, Ctx, Customer, type CustomerCtx, Public, Sessions } from './access.ts';
import { codeHash, customerHistory } from './attendance.ts';
import { transferCard } from './devices.ts';
import { type Actor, ApiException, audit, conflict, Doc, emit, ENV, type Env, hmac, Id, invalid, notFound, rateLimit, shortCode, Zod } from './core.ts';
import {
  associateReferral, captureReferral, cardPrograms, currentReferralRule, customerBalances, customerGrants, liveVersions, lockCustomer, referralLabelsOf, referralRulesOf, revokeMarketing, rewardOf, roomFor, rulesOf, suppressPending, valueRulesOf,
} from '@club/domain';
import { customerCatalog } from './catalog.ts';
import { customerCoupons } from './coupons.ts';
import { customerMessages } from './messaging.ts';
import { findOpenTenant, publishedBranding, toBranding } from './tenants.ts';

const IDENTIFICATION_SECONDS = 180;
/** Pseudônimo do telefone, por empresa. Guardado só quando o cadastro é removido. */
export const phoneGuard = (env: Env, tenantId: string, phone: string) => hmac(env.SESSION_SECRET, `guard:${tenantId}:${phone}`);

const communication = async (tx: Tx, cardId: string) => ({
  marketing: Boolean(await tx.consents.count({ where: { tenant_customer_id: cardId, purpose: 'marketing', revoked_at: null } })),
  operational: !(await tx.tenant_customers.findUniqueOrThrow({ where: { id: cardId } })).notifications_off_at,
});

async function referralTerms(tx: Tx): Promise<PublicReferral | null> {
  const rule = await currentReferralRule(tx);
  if (!rule?.active) return null;
  return { summary: summarizeReferral(referralRulesOf(rule), referralLabelsOf(rule)), terms: referralRulesOf(rule).terms };
}

@ApiTags('Público')
@Controller('public/establishments/:code')
export class PublicController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env, @Inject(Sessions) private readonly sessions: Sessions) {}

  @Public() @Doc('Marca e programas publicados, sem dados pessoais')
  @Get()
  async get(@Param('code') code: string): Promise<Establishment> {
    const tenant = await findOpenTenant(this.db, code);
    return this.db.tenant(tenant.id, async (tx) => ({
      code: tenant.public_code, name: tenant.name, segment: tenant.segment,
      branding: toBranding(this.env, (await publishedBranding(tx, tenant.id))!),
      programs: (await liveVersions(tx)).map((v) => {
        const { name, description, terms } = rewardOf(v);
        return {
          id: v.program_id, name: v.program.name, target: rulesOf(v).target, summary: summarizeStampRules(rulesOf(v), name),
          reward: { name, description, terms },
        };
      }),
      benefits: (await liveVersions(tx, ['points', 'cashback'])).map((v) => ({
        id: v.program_id, type: v.program.type as ValueType, name: v.program.name, summary: summarizeValueRules(valueRulesOf(v)),
      })),
      referral: await referralTerms(tx),
    }));
  }

  /** Mede acessos à página. Não identifica pessoa nem a origem (QR, NFC ou link). */
  @Public() @Doc('Registrar sessão de captação pseudônima', { body: captureSession })
  @Post('sessions') @HttpCode(204)
  async session(@Param('code') code: string, @Body(new Zod(captureSession)) { sessionId, referralCode }: z.output<typeof captureSession>, @Req() req: Request) {
    await rateLimit(this.db, 'capture-ip', req.ip ?? '', 120, 3600);
    const tenant = await findOpenTenant(this.db, code);
    await this.db.tenant(tenant.id, async (tx) => {
      await tx.capture_sessions.createMany({ data: { tenant_id: tenant.id, session_id: sessionId }, skipDuplicates: true });
      if (referralCode) await captureReferral(tx, tenant.id, referralCode, sessionId);
    });
  }

  /**
   * Sem código por mensagem, o aparelho vira a identidade: o cartão novo abre na hora e a loja confirma o celular depois.
   * Celular que já tem cartão neste clube não abre nada aqui: a loja libera o novo aparelho.
   */
  @Public() @Doc('Entrar no clube. Repetir no mesmo aparelho devolve o mesmo cartão.', { body: joinTenant })
  @Post('join') @HttpCode(200)
  async join(@Param('code') code: string, @Req() req: ClubRequest, @Res({ passthrough: true }) res: Response, @Body(new Zod(joinTenant)) body: z.output<typeof joinTenant>): Promise<JoinResult> {
    const codes = this.env.OTP_PROVIDER !== 'off';
    const session = await this.sessions.find(req, 'customer');
    if (codes && !session) throw new ApiException(401, 'UNAUTHENTICATED', 'Entre para continuar.');
    if (!codes) await rateLimit(this.db, 'join-ip', req.ip ?? '', 60, 3600);
    const tenant = await findOpenTenant(this.db, code);
    const contact = session && (await this.db.client.customer_contacts.findFirst({ where: { customer_id: session.customer_id!, channel: 'phone' } }));
    const phone = codes ? contact?.value : (body.phone ?? contact?.value);
    if (!phone) throw invalid('phone', 'Informe o celular com DDD');
    // Contato só existe para quem já digitou o código recebido naquele número.
    const proven = contact?.value === phone;
    const customerId = session?.customer_id ?? randomUUID();
    const actor: Actor = { type: 'customer', id: customerId, requestId: req.requestId };
    const result = await this.db.tenant(tenant.id, async (tx): Promise<JoinResult> => {
      // Na mesma transação: cadastro recusado não deixa identidade solta.
      if (!session) await tx.customers.create({ data: { id: customerId } });
      const [created] = await tx.tenant_customers.createManyAndReturn({
        data: {
          tenant_id: tenant.id, customer_id: customerId, name: body.name, phone, confirmed_at: proven ? new Date() : null,
          email: body.email ?? null, birth_date: body.birthDate ? new Date(body.birthDate) : null,
        },
        skipDuplicates: true,
      });
      if (!created) {
        const own = await tx.tenant_customers.findUnique({ where: { tenant_id_customer_id: { tenant_id: tenant.id, customer_id: customerId } } });
        if (own) return { cardId: own.id, created: false, referred: false };
        if (!proven) return { cardId: null, created: false, referred: false };
        const { id } = await tx.tenant_customers.findUniqueOrThrow({ where: { tenant_id_phone: { tenant_id: tenant.id, phone } } });
        await transferCard(tx, id, customerId, null, actor);
        return { cardId: id, created: false, referred: false };
      }
      // O próprio cadastro já está na conta: negativo quer dizer que passou do limite, e a transação se desfaz.
      if ((await roomFor(tx, tenant.id, 'customers')) < 0) throw conflict('CLUB_FULL', 'Este clube não está recebendo novos cadastros no momento. Fale com o estabelecimento.');
      const branding = (await publishedBranding(tx, tenant.id))!;
      const consent = { tenant_id: tenant.id, tenant_customer_id: created.id, notice_version: branding.version, source: 'join' };
      await tx.consents.createMany({
        data: [{ ...consent, purpose: 'terms', channel: 'web' }, ...(body.marketingOptIn ? [{ ...consent, purpose: 'marketing', channel: 'whatsapp' }] : [])],
      });
      if (body.captureSessionId) {
        await tx.capture_sessions.updateMany({ where: { session_id: body.captureSessionId, converted_at: null }, data: { converted_at: new Date() } });
      }
      await emit(tx, tenant.id, 'customer.joined', { customerId: created.id });
      await audit(tx, actor, { tenantId: tenant.id, action: 'customer.joined', resource: 'tenant_customers', resourceId: created.id, data: { confirmed: proven } });
      const referred = body.referral
        ? await associateReferral(tx, created, { code: body.referral.code, sessionId: body.referral.sessionId, phoneGuard: phoneGuard(this.env, tenant.id, phone) }, actor) : false;
      return { cardId: created.id, created: true, referred };
    });
    if (!session) await this.sessions.create(res, 'customer', customerId);
    return result;
  }
}

/** Abre o cartão só se pertencer ao cliente da sessão. O tenant vem do vínculo, não da requisição. */
export async function ownCard<T>(db: Db, ctx: CustomerCtx, id: string, fn: (tx: Tx, link: tenant_customers & { tenant: tenants }) => Promise<T>): Promise<T> {
  const link = await db.customer(ctx.customerId, (tx) => tx.tenant_customers.findUnique({ where: { id }, include: { tenant: true } }));
  if (!link || link.customer_id !== ctx.customerId || link.tenant.status === 'closed') throw notFound('Cartão');
  return db.tenant(link.tenant_id, (tx) => fn(tx, link));
}

@ApiTags('Cliente')
@Controller('me')
export class MeController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env) {}

  private card<T>(ctx: CustomerCtx, id: string, fn: (tx: Tx, link: tenant_customers & { tenant: tenants }) => Promise<T>): Promise<T> {
    return ownCard(this.db, ctx, id, fn);
  }

  private async summary(tx: Tx, link: tenant_customers & { tenant: tenants }) {
    return {
      id: link.id,
      establishment: { code: link.tenant.public_code, name: link.tenant.name, branding: toBranding(this.env, (await publishedBranding(tx, link.tenant_id))!) },
      programs: await cardPrograms(tx, link.id), balances: await customerBalances(tx, link.id),
    };
  }

  @Customer() @Doc('Cartões do cliente em todos os clubes')
  @Get('cards')
  async cards(@Ctx() ctx: CustomerCtx): Promise<CardSummary[]> {
    const links = await this.db.customer(ctx.customerId, (tx) => tx.tenant_customers.findMany({
      where: { customer_id: ctx.customerId, tenant: { status: { not: 'closed' } } }, orderBy: { joined_at: 'desc' }, take: 50, include: { tenant: true },
    }));
    const cards: CardSummary[] = [];
    // Os vínculos já vieram só os da própria pessoa. Cada clube continua lido no escopo dele, poucos por vez para não tomar as conexões dos outros.
    for (let i = 0; i < links.length; i += 3) {
      cards.push(...await Promise.all(links.slice(i, i + 3).map((link) => this.db.tenant(link.tenant_id, async (tx) => ({
        ...(await this.summary(tx, link)),
        availableRewards: await tx.reward_grants.count({ where: { tenant_customer_id: link.id, status: 'available', OR: [{ expires_at: null }, { expires_at: { gt: new Date() } }] } }),
      })))));
    }
    return cards;
  }

  @Customer() @Doc('Progresso e recompensas de um cartão')
  @Get('cards/:id')
  get(@Ctx() ctx: CustomerCtx, @Param('id', Id) id: string): Promise<CardDetail> {
    return this.card(ctx, id, async (tx, link) => ({ ...(await this.summary(tx, link)), name: link.name, confirmed: link.confirmed_at !== null, grants: await customerGrants(tx, id),
      catalog: await customerCatalog(tx, this.env, id, link.tenant.timezone), coupons: await customerCoupons(tx, id, link.tenant.timezone),
    }));
  }

  @Customer() @Doc('Histórico paginado', { query: pageQuery })
  @Get('cards/:id/history')
  history(@Ctx() ctx: CustomerCtx, @Param('id', Id) id: string, @Query(new Zod(pageQuery)) q: z.output<typeof pageQuery>) {
    return this.card(ctx, id, (tx) => customerHistory(tx, id, q));
  }

  @Customer() @Doc('Código temporário para mostrar no atendimento. Não concede benefício.')
  @Get('cards/:id/identification')
  async identification(@Ctx() ctx: CustomerCtx, @Param('id', Id) id: string) {
    await rateLimit(this.db, 'identification', ctx.customerId, 60, 600);
    const code = shortCode(8);
    const expires = new Date(Date.now() + IDENTIFICATION_SECONDS * 1000);
    await this.card(ctx, id, async (tx, link) => {
      if (link.status !== 'active') throw conflict('CARD_INACTIVE', 'Este cartão está inativo. Fale com o estabelecimento.');
      await tx.identification_codes.create({
        data: { tenant_id: link.tenant_id, tenant_customer_id: id, code_hash: codeHash(this.env, link.tenant_id, code), expires_at: expires },
      });
    });
    const svg = await QRCode.toString(`ACLUB:${code}`, { type: 'svg', errorCorrectionLevel: 'M', margin: 4 });
    return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt: expires.toISOString(), svg };
  }

  @Customer() @Doc('Link de indicação do cliente, com as regras. Nulo se o programa estiver pausado.')
  @Get('cards/:id/referral')
  referral(@Ctx() ctx: CustomerCtx, @Param('id', Id) id: string): Promise<CardReferral | null> {
    return this.card(ctx, id, async (tx, link) => {
      const terms = await referralTerms(tx);
      if (!terms || link.status !== 'active') return null;
      let code = link.referral_code;
      if (!code) {
        await tx.tenant_customers.updateMany({ where: { id, referral_code: null }, data: { referral_code: shortCode(8) } });
        code = (await tx.tenant_customers.findUniqueOrThrow({ where: { id } })).referral_code!;
      }
      const joined = { referrer_id: id, associated_at: { not: null } };
      return {
        ...terms, url: `${this.env.CARD_URL}/c/${link.tenant.public_code}?ref=${code}`,
        joined: await tx.referrals.count({ where: { ...joined, status: { not: 'rejected' } } }), rewarded: await tx.referrals.count({ where: { ...joined, status: 'rewarded' } }),
      };
    });
  }

  @Customer() @Doc('Pedidos de privacidade do cliente e as respostas')
  @Get('cards/:id/privacy-requests')
  privacyRequests(@Ctx() ctx: CustomerCtx, @Param('id', Id) id: string): Promise<OwnPrivacyRequest[]> {
    return this.card(ctx, id, async (tx) => (await tx.privacy_requests.findMany({ where: { tenant_customer_id: id }, orderBy: { created_at: 'desc' }, take: 20 })).map((r) => ({
      id: r.id, type: r.type as OwnPrivacyRequest['type'], status: r.status, response: r.response, createdAt: r.created_at.toISOString(),
    })));
  }

  @Customer() @Doc('Preferências de comunicação de um cartão', { query: preferencesQuery })
  @Get('preferences')
  preferences(@Ctx() ctx: CustomerCtx, @Query(new Zod(preferencesQuery)) { cardId }: z.output<typeof preferencesQuery>) {
    return this.card(ctx, cardId, (tx) => communication(tx, cardId));
  }

  @Customer() @Doc('Mensagens recebidas deste estabelecimento')
  @Get('cards/:id/messages')
  messages(@Ctx() ctx: CustomerCtx, @Param('id', Id) id: string): Promise<OwnMessage[]> {
    return this.card(ctx, id, async (tx, link) => {
      const tenant = await tx.tenants.findUniqueOrThrow({ where: { id: link.tenant_id } });
      return (await customerMessages(tx, id, tenant, this.env.CARD_URL, 50, true)).map((m) => ({ id: m.id, purpose: m.purpose, text: m.text, sentAt: m.sentAt! }));
    });
  }

  @Customer() @Doc('Aceitar ou revogar ofertas; ligar ou desligar avisos de resgate e estorno', { body: preferencesUpdate })
  @Patch('preferences')
  updatePreferences(@Ctx() ctx: CustomerCtx, @Body(new Zod(preferencesUpdate)) body: z.output<typeof preferencesUpdate>) {
    return this.card(ctx, body.cardId, async (tx, link) => {
      await lockCustomer(tx, link.id);
      if (body.marketing) {
        const branding = (await publishedBranding(tx, link.tenant_id))!;
        const { count } = await tx.consents.createMany({
          data: { tenant_id: link.tenant_id, tenant_customer_id: link.id, purpose: 'marketing', channel: 'whatsapp', notice_version: branding.version, source: 'preferences' },
          skipDuplicates: true,
        });
        if (count) await audit(tx, ctx.actor, { tenantId: link.tenant_id, action: 'consent.marketing', resource: 'consents', resourceId: link.id, data: { granted: true } });
      } else if (body.marketing === false) await revokeMarketing(tx, link.tenant_id, link.id, ctx.actor, 'card');
      if (body.operational !== undefined) {
        await tx.tenant_customers.update({ where: { id: link.id }, data: { notifications_off_at: body.operational ? null : new Date() } });
        if (!body.operational) await suppressPending(tx, { tenant_customer_id: link.id, purpose: 'utility' }, 'notifications_off');
        await audit(tx, ctx.actor, { tenantId: link.tenant_id, action: 'preference.operational', resource: 'tenant_customers', resourceId: link.id, data: { enabled: body.operational } });
      }
      return communication(tx, link.id);
    });
  }

  @Customer() @Doc('Pedir acesso, correção ou exclusão de dados', { body: privacyRequest })
  @Post('privacy-requests')
  async privacy(@Ctx() ctx: CustomerCtx, @Body(new Zod(privacyRequest)) body: z.output<typeof privacyRequest>) {
    await rateLimit(this.db, 'privacy', ctx.customerId, 10, 86_400);
    return this.card(ctx, body.cardId, async (tx, link) => {
      const open = await tx.privacy_requests.findFirst({ where: { tenant_customer_id: link.id, type: body.type, status: 'open' } });
      if (open) return { id: open.id, status: open.status };
      const request = await tx.privacy_requests.create({ data: { tenant_id: link.tenant_id, tenant_customer_id: link.id, type: body.type, details: body.details } });
      await audit(tx, ctx.actor, { tenantId: link.tenant_id, action: 'privacy.requested', resource: 'privacy_requests', resourceId: request.id, data: { type: body.type } });
      return { id: request.id, status: request.status };
    });
  }
}
