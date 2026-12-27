'use client';
import type { Coupon, Program, ReferralBenefit, Reward } from '@club/contracts';
import { SelectField, TextField } from '@club/ui';
import { HundredthsField } from '@club/ui/money';

const KIND: Record<ReferralBenefit['kind'], string> = { none: 'Nenhum', stamps: 'Carimbos', points: 'Pontos', cashback: 'Cashback', coupon: 'Cupom individual', reward: 'Recompensa' };
export type BenefitOptions = { programs: Program[]; coupons: Coupon[]; rewards: Reward[] };
const programsOf = (o: BenefitOptions, kind: ReferralBenefit['kind']) => o.programs.filter((p) => p.status === 'published' && p.type === (kind === 'stamps' ? 'stamp' : kind));
const couponsOf = (o: BenefitOptions) => o.coupons.filter((c) => c.mode === 'individual' && c.status === 'active');
const rewardsOf = (o: BenefitOptions) => o.rewards.filter((r) => r.status === 'active');

function initial(kind: ReferralBenefit['kind'], o: BenefitOptions): ReferralBenefit | null {
  switch (kind) {
    case 'none': return { kind };
    case 'stamps': case 'points': case 'cashback': { const [p] = programsOf(o, kind); return p ? { kind, programId: p.id, amount: kind === 'stamps' ? 1 : kind === 'points' ? 50 : 1000 } : null; }
    case 'coupon': { const [c] = couponsOf(o); return c ? { kind, campaignId: c.id } : null; }
    case 'reward': { const [r] = rewardsOf(o); return r ? { kind, rewardId: r.id, validityDays: 90 } : null; }
  }
}
export const toNumber = (v: string) => (v === '' ? Number.NaN : Number(v));
export const shown = (n: number) => (Number.isNaN(n) ? '' : n);

export function Benefit({ title, value: b, onChange, options, exclude = [], error }: { title: string; value: ReferralBenefit; onChange: (b: ReferralBenefit) => void; options: BenefitOptions; exclude?: ReferralBenefit['kind'][]; error: (name: string) => string | undefined }) {
  return (
    <fieldset className="min-w-0 rounded-xl p-4 ring-1 ring-line">
      <legend className="px-1 font-display font-semibold">{title}</legend>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="Benefício" value={b.kind} onChange={(e) => onChange(initial(e.target.value as ReferralBenefit['kind'], options)!)}>
          {(Object.keys(KIND) as ReferralBenefit['kind'][]).filter((k) => k === b.kind || (!exclude.includes(k) && initial(k, options))).map((k) => <option key={k} value={k}>{KIND[k]}</option>)}
        </SelectField>
        {(b.kind === 'stamps' || b.kind === 'points' || b.kind === 'cashback') && (
          <>
            <SelectField label="Programa" value={b.programId} onChange={(e) => onChange({ ...b, programId: e.target.value })} error={error('programId')}>{programsOf(options, b.kind).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</SelectField>
            {b.kind === 'cashback' ? <HundredthsField label="Valor, em reais" value={b.amount} onChange={(v) => onChange({ ...b, amount: v ?? Number.NaN })} error={error('amount')} />
              : <TextField label="Quantidade" type="number" min={1} value={shown(b.amount)} onChange={(e) => onChange({ ...b, amount: toNumber(e.target.value) })} error={error('amount')} />}
          </>
        )}
        {b.kind === 'coupon' && <SelectField label="Campanha" value={b.campaignId} onChange={(e) => onChange({ ...b, campaignId: e.target.value })} error={error('campaignId')} hint="Cada pessoa recebe um código próprio no cartão.">{couponsOf(options).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</SelectField>}
        {b.kind === 'reward' && (
          <>
            <SelectField label="Recompensa" value={b.rewardId} onChange={(e) => onChange({ ...b, rewardId: e.target.value })} error={error('rewardId')}>{rewardsOf(options).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</SelectField>
            <TextField label="Validade em dias" type="number" min={1} placeholder="Sem vencimento" value={b.validityDays ?? ''} onChange={(e) => onChange({ ...b, validityDays: e.target.value ? Number(e.target.value) : null })} error={error('validityDays')} />
          </>
        )}
      </div>
    </fieldset>
  );
}
