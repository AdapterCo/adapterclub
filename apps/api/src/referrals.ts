/** Programa de indicações e acompanhamento pela equipe. A qualificação acontece em visitas e compras (packages/domain). */
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  type CouponRules, describeCoupon, formatCents, type Page, referralActive, type ReferralBenefit, type ReferralItem, type ReferralLabels, type ReferralProgram, referralQuery,
  referralReason, referralRelink, referralRules, type ReferralRewardView, summarizeReferral,
} from '@club/contracts';
import { Db, type referral_rules, type Tx } from '@club/db';
import { currentReferralRule, lockWholeReferral, referralLabelsOf, referralRulesOf, rejectReferral, retryReferral, reverseReferral } from '@club/domain';
import type { z } from 'zod';
import { Ctx, Requires, IdempotencyKey, Staff, type TenantCtx, requireFeature } from './access.ts';
import { audit, conflict, cursorFilter, Doc, Id, idempotent, invalid, iso, notFound, page, validateUnits, Zod } from './core.ts';

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;

/** Confere se o benefício pode ser concedido hoje e devolve o nome mostrado ao cliente. */
export async function benefitLabel(tx: Tx, field: string, b: ReferralBenefit): Promise<string | null> {
  switch (b.kind) {
    case 'none': return null;
    case 'stamps': case 'points': case 'cashback': {
      const program = await tx.programs.findUnique({ where: { id: b.programId } });
      const type = b.kind === 'stamps' ? 'stamp' : b.kind;
      if (program?.type !== type || program.status !== 'published') throw invalid(`${field}.programId`, 'Escolha um programa publicado deste tipo');
      if (b.kind === 'cashback') return `${formatCents(b.amount)} em ${program.name}`;
      return `${b.kind === 'stamps' ? plural(b.amount, 'carimbo', 'carimbos') : plural(b.amount, 'ponto', 'pontos')} em ${program.name}`;
    }
    case 'coupon': {
      const campaign = await tx.coupon_campaigns.findUnique({ where: { id: b.campaignId } });
      if (campaign?.mode !== 'individual' || campaign.status !== 'active') throw invalid(`${field}.campaignId`, 'Escolha uma campanha ativa de cupom individual');
      return `cupom de ${describeCoupon(campaign.rules as CouponRules)}`;
    }
    case 'reward': {
      const reward = await tx.rewards.findUnique({ where: { id: b.rewardId } });
      if (reward?.status !== 'active') throw invalid(`${field}.rewardId`, 'Escolha uma recompensa ativa');
      return reward.name;
    }
  }
}

@ApiTags('Indicações')
@Controller('tenant/referrals')
export class ReferralsController {
  constructor(@Inject(Db) private readonly db: Db) {}

  private view(r: referral_rules): ReferralProgram {
    const [rules, labels] = [referralRulesOf(r), referralLabelsOf(r)];
    return { version: r.version, active: r.active, rules, labels, summary: summarizeReferral(rules, labels) };
  }

  @Staff() @Doc('Regras vigentes do programa de indicações')
  @Get('program')
  async program(@Ctx() ctx: TenantCtx): Promise<{ program: ReferralProgram | null }> {
    const rule = await this.db.tenant(ctx.tenantId, currentReferralRule);
    return { program: rule && this.view(rule) };
  }

  @Requires('referrals')
  @Staff('campaign.manage') @Doc('Publicar nova versão das regras. Indicações em andamento mantêm a versão delas.', { body: referralRules })
  @Post('program')
  async publish(@Ctx() ctx: TenantCtx, @Body(new Zod(referralRules)) rules: z.output<typeof referralRules>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${ctx.tenantId}::uuid FOR NO KEY UPDATE`;
      await validateUnits(tx, 'units', rules.units);
      const labels: ReferralLabels = { referrer: await benefitLabel(tx, 'referrer', rules.referrer), referred: await benefitLabel(tx, 'referred', rules.referred) };
      const last = await currentReferralRule(tx);
      const rule = await tx.referral_rules.create({ data: { tenant_id: ctx.tenantId, version: (last?.version ?? 0) + 1, rules, labels } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'referral.program_published', resource: 'referral_rules', resourceId: rule.id, data: { version: rule.version, rules } });
      return this.view(rule);
    });
  }

  @Staff('campaign.manage') @Doc('Pausar ou retomar novas indicações', { body: referralActive })
  @Patch('program')
  async active(@Ctx() ctx: TenantCtx, @Body(new Zod(referralActive)) { active }: z.output<typeof referralActive>) {
    if (active) requireFeature(ctx, 'referrals');
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const last = await currentReferralRule(tx);
      if (!last) throw notFound('Programa de indicações');
      const rule = await tx.referral_rules.update({ where: { id: last.id }, data: { active } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: active ? 'referral.program_resumed' : 'referral.program_paused', resource: 'referral_rules', resourceId: rule.id });
      return this.view(rule);
    });
  }

  @Staff('customer.read') @Doc('Indicações, da mais recente à mais antiga', { query: referralQuery })
  @Get()
  async list(@Ctx() ctx: TenantCtx, @Query(new Zod(referralQuery)) q: z.output<typeof referralQuery>): Promise<Page<ReferralItem>> {
    const rows = await this.db.tenant(ctx.tenantId, (tx) => tx.referrals.findMany({
      where: { ...cursorFilter(q.cursor), ...(q.status && { status: q.status }), ...(q.customerId && { OR: [{ referrer_id: q.customerId }, { referred_id: q.customerId }] }) },
      include: { referrer: true, referred: true, rewards: { orderBy: { beneficiary: 'desc' } } }, orderBy: { id: 'desc' }, take: q.limit + 1,
    }));
    return page(rows, q.limit, (r) => ({
      id: r.id, status: r.status, reason: r.reason, referrer: { id: r.referrer.id, name: r.referrer.name }, referred: r.referred && { id: r.referred.id, name: r.referred.name },
      createdAt: r.created_at.toISOString(), associatedAt: iso(r.associated_at), pendingUntil: iso(r.pending_until), qualifiedAt: iso(r.qualified_at), qualifyingType: r.qualifying_type,
      rewards: r.rewards.map((w) => ({ beneficiary: w.beneficiary as ReferralRewardView['beneficiary'], label: w.label, status: w.status, reason: w.reason })),
    }));
  }

  private async locked(tx: Tx, id: string) {
    const referral = await lockWholeReferral(tx, id);
    if (!referral) throw notFound('Indicação');
    return referral;
  }

  @Staff('loyalty.adjust') @Doc('Rejeitar indicação ainda não qualificada', { body: referralReason })
  @Post(':id/reject') @HttpCode(200)
  async reject(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(referralReason)) { reason }: z.output<typeof referralReason>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const referral = await this.locked(tx, id);
      if (!['captured', 'associated', 'pending'].includes(referral.status)) throw conflict('REFERRAL_CLOSED', 'Só uma indicação em andamento pode ser rejeitada.');
      await rejectReferral(tx, referral, reason, ctx.actor);
      return { ok: true };
    });
  }

  @Staff('loyalty.adjust') @Doc('Corrigir quem indicou, antes de qualificar', { body: referralRelink })
  @Post(':id/referrer') @HttpCode(200)
  async relink(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(referralRelink)) body: z.output<typeof referralRelink>) {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const referral = await this.locked(tx, id);
      if (referral.status !== 'associated' && referral.status !== 'pending') throw conflict('REFERRAL_CLOSED', 'Depois de qualificada, a indicação não muda. Reverta e registre o ajuste.');
      const referrer = await tx.tenant_customers.findUnique({ where: { id: body.referrerId } });
      if (referrer?.status !== 'active') throw invalid('referrerId', 'Escolha um cliente ativo');
      const referred = await tx.tenant_customers.findUniqueOrThrow({ where: { id: referral.referred_id! } });
      if (referrer.joined_at >= referred.joined_at) throw invalid('referrerId', 'Quem indica precisa ter entrado antes de quem foi indicado');
      await tx.referrals.update({ where: { id }, data: { referrer_id: referrer.id } });
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'referral.relinked', resource: 'referrals', resourceId: id, data: { before: referral.referrer_id, after: referrer.id, reason: body.reason } });
      return { ok: true };
    });
  }

  @Staff('loyalty.adjust') @Doc('Reverter indicação qualificada e desfazer o benefício não usado', { body: referralReason, idempotent: true })
  @Post(':id/reverse') @HttpCode(200)
  async reverse(@Ctx() ctx: TenantCtx, @IdempotencyKey() key: string, @Param('id', Id) id: string, @Body(new Zod(referralReason)) { reason }: z.output<typeof referralReason>) {
    return this.db.tenant(ctx.tenantId, (tx) => idempotent(tx, ctx.tenantId, ctx.actor, 'referral-reverse', key, { id, reason }, async () => {
      const referral = await this.locked(tx, id);
      if (referral.status !== 'qualified' && referral.status !== 'rewarded') throw conflict('REFERRAL_CLOSED', 'Só uma indicação qualificada pode ser revertida.');
      await reverseReferral(tx, referral, reason, ctx.actor);
      return { ok: true };
    }));
  }

  @Staff('loyalty.adjust') @Doc('Tentar conceder de novo os benefícios que falharam', { idempotent: true })
  @Post(':id/retry') @HttpCode(200)
  async retry(@Ctx() ctx: TenantCtx, @IdempotencyKey() key: string, @Param('id', Id) id: string) {
    return this.db.tenant(ctx.tenantId, (tx) => idempotent(tx, ctx.tenantId, ctx.actor, 'referral-retry', key, { id }, async () => {
      const referral = await this.locked(tx, id);
      if (referral.status !== 'qualified' && referral.status !== 'rewarded') throw conflict('REFERRAL_CLOSED', 'Só uma indicação qualificada tem benefícios a conceder.');
      await retryReferral(tx, referral, ctx.actor, ctx.timezone);
      const left = await tx.referral_rewards.count({ where: { referral_id: id, status: 'skipped' } });
      return { skipped: left };
    }));
  }
}
