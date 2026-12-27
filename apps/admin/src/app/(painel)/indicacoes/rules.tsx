'use client';
import { type Coupon, DEFAULT_REFERRAL_RULES, type Program, type ReferralProgram, type ReferralRules, referralRules, type Reward, type Unit } from '@club/contracts';
import { Button, Failure, Loading, Panel, SelectField, TextArea, TextField } from '@club/ui';
import { api, useAction, useApi } from '@club/ui/client';
import { HundredthsField } from '@club/ui/money';
import { useState } from 'react';
import { Benefit, shown, toNumber } from '@/lib/benefit-editor';
import { UnitPicker } from '@/lib/fields';

export function RulesEditor({ program, onClose }: { program: ReferralProgram | null; onClose: (changed: boolean) => void }) {
  const programs = useApi<Program[]>('/tenant/programs');
  const coupons = useApi<Coupon[]>('/tenant/coupons');
  const rewards = useApi<Reward[]>('/tenant/rewards');
  const units = useApi<Unit[]>('/tenant/units');
  const [r, setR] = useState<ReferralRules>(program?.rules ?? DEFAULT_REFERRAL_RULES);
  const action = useAction();
  const set = (patch: Partial<ReferralRules>) => setR((old) => ({ ...old, ...patch }));
  const error = programs.error ?? coupons.error ?? rewards.error ?? units.error;
  if (error) return <Failure error={error} />;
  if (!programs.data || !coupons.data || !rewards.data || !units.data) return <Loading />;
  const options = { programs: programs.data, coupons: coupons.data, rewards: rewards.data };
  const parsed = referralRules.safeParse(r);
  return (
    <Panel title={program ? 'Editar programa de indicações' : 'Criar programa de indicações'}>
      <form className="grid max-w-3xl gap-5" noValidate onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => { await api('POST', '/tenant/referrals/program', r); onClose(true); });
      }}>
        <Benefit title="Quem indica ganha" value={r.referrer} onChange={(referrer) => set({ referrer })} options={options} error={(n) => action.field(`referrer.${n}`)} />
        <Benefit title="Quem é indicado ganha" value={r.referred} onChange={(referred) => set({ referred })} options={options} error={(n) => action.field(`referred.${n}`)} />
        <div className="grid gap-5 sm:grid-cols-2">
          <SelectField label="O que confirma a indicação" value={r.event} onChange={(e) => { const event = e.target.value as ReferralRules['event']; set({ event, ...(event !== 'purchase' && { minPurchaseCents: 0 }) }); }} hint="Abrir o link ou se cadastrar nunca basta.">
            <option value="any">Primeira visita ou compra</option><option value="purchase">Primeira compra</option><option value="visit">Primeira visita</option>
          </SelectField>
          {r.event === 'purchase' && <HundredthsField label="Compra mínima, em reais" value={r.minPurchaseCents} onChange={(v) => set({ minPurchaseCents: v ?? 0 })} error={action.field('minPurchaseCents')} />}
          <TextField label="Dias para se cadastrar" type="number" min={1} max={365} value={shown(r.windowDays)} onChange={(e) => set({ windowDays: toNumber(e.target.value) })} hint="Contados de quando o link foi aberto." error={action.field('windowDays')} />
          <TextField label="Dias para a primeira visita ou compra" type="number" min={1} max={365} placeholder="Sem prazo" value={r.qualifyDays ?? ''} onChange={(e) => set({ qualifyDays: e.target.value ? Number(e.target.value) : null })} hint="Contados do cadastro." error={action.field('qualifyDays')} />
          <TextField label="Dias de espera para liberar" type="number" min={0} max={90} value={shown(r.holdDays)} onChange={(e) => set({ holdDays: toNumber(e.target.value) })} hint="Use para cobrir o prazo de devolução. Zero libera na hora." error={action.field('holdDays')} />
          <TextField label="Limite mensal por quem indica" type="number" min={1} placeholder="Sem limite" value={r.maxPerMonth ?? ''} onChange={(e) => set({ maxPerMonth: e.target.value ? Number(e.target.value) : null })} error={action.field('maxPerMonth')} />
        </div>
        <UnitPicker label="Onde vale" value={r.units} units={units.data.filter((u) => u.status === 'active')} onChange={(v) => set({ units: v })} error={action.field('units')} />
        <TextArea label="Condições (opcional)" rows={3} value={r.terms} onChange={(e) => set({ terms: e.target.value })} error={action.field('terms')} />
        {program && <p className="text-muted">Indicações em andamento seguem com as regras de quando começaram.</p>}
        {!parsed.success && <p className="font-medium text-warn">{parsed.error.issues[0]?.message}.</p>}
        <Failure error={action.error} />
        <div className="flex flex-wrap gap-3">
          <Button type="submit" busy={action.busy} disabled={!parsed.success}>Publicar regras</Button>
          <Button tone="secondary" disabled={action.busy} onClick={() => onClose(false)}>Voltar</Button>
        </div>
      </form>
    </Panel>
  );
}
