/** Concessão de um benefício fora de visita e compra: indicação ou automação. O cliente já deve estar travado. */
import type { ReferralBenefit, UnitScope } from '@club/contracts';
import type { Tx } from '@club/db';
import { type Actor, shortCode } from './index.ts';
import { addStamps, liveVersions, lockAccount, snapshotReward } from './loyalty.ts';
import { credit, expireLots, valueRulesOf } from './value.ts';

export type BenefitSource = {
  tenantId: string; customerId: string; unitId: string | null; actor: Actor; reason: string; key: string; origin: { referralRewardId: string } | { automationRunId: string };
};

/** Devolve o motivo quando não é possível conceder. Nesse caso nada foi lançado. */
export async function grantBenefit(tx: Tx, benefit: ReferralBenefit, s: BenefitSource): Promise<string | null> {
  const customer = await tx.tenant_customers.findUniqueOrThrow({ where: { id: s.customerId } });
  if (customer.status !== 'active') return 'customer_inactive';
  const now = new Date();
  const link = 'referralRewardId' in s.origin ? { referral_reward_id: s.origin.referralRewardId } : { automation_run_id: s.origin.automationRunId };
  switch (benefit.kind) {
    case 'none': return null;
    case 'stamps': case 'points': case 'cashback': {
      const type = benefit.kind === 'stamps' ? 'stamp' : benefit.kind;
      const live = (await liveVersions(tx, [type])).find((v) => v.program_id === benefit.programId);
      if (!live) return 'program_unavailable';
      const account = await lockAccount(tx, s.tenantId, live.program_id, customer.id);
      if (type === 'stamp') {
        const { exhausted } = await addStamps(tx, account, live, benefit.amount, { type: 'bonus', unitId: s.unitId, reason: s.reason, keyPrefix: s.key, actor: s.actor, ...s.origin });
        return exhausted ? 'program_completed' : null;
      }
      await expireLots(tx, account, live.version);
      await credit(tx, account, 'bonus', benefit.amount, { unitId: s.unitId, actor: s.actor, ruleVersion: live.version, reason: s.reason, key: s.key, ...s.origin }, { validityDays: valueRulesOf(live).validityDays });
      return null;
    }
    case 'coupon': {
      const campaign = await tx.coupon_campaigns.findUniqueOrThrow({ where: { id: benefit.campaignId } });
      if (campaign.status !== 'active' || (campaign.ends_at && campaign.ends_at <= now)) return 'coupon_unavailable';
      await tx.coupons.create({ data: { tenant_id: s.tenantId, campaign_id: campaign.id, code: shortCode(10), max_uses: 1, tenant_customer_id: customer.id, ...link } });
      return null;
    }
    case 'reward': {
      await tx.$queryRaw`SELECT id FROM rewards WHERE id = ${benefit.rewardId}::uuid FOR UPDATE`;
      const item = await tx.rewards.findUniqueOrThrow({ where: { id: benefit.rewardId } });
      if (item.status !== 'active' || item.stock === 0) return 'reward_unavailable';
      if (item.stock !== null) await tx.rewards.update({ where: { id: item.id }, data: { stock: { decrement: 1 } } });
      await tx.reward_grants.create({
        data: {
          tenant_id: s.tenantId, tenant_customer_id: customer.id, reward_id: item.id, ...link,
          reward_snapshot: { ...snapshotReward(item), units: item.units as UnitScope }, expires_at: benefit.validityDays ? new Date(now.getTime() + benefit.validityDays * 86_400_000) : null,
        },
      });
      return null;
    }
  }
}
