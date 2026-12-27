'use client';
import { type Feature, FEATURE_LABEL, FEATURES, LIMIT_LABEL, LIMITS, type Plan, type PlanLimits } from '@club/contracts';
import { Badge, Button, Checkbox, Dialog, Failure, Loading, PageHeader, Panel, TextArea, TextField } from '@club/ui';
import { api, useAction, useApi } from '@club/ui/client';
import { useState } from 'react';
import { Features, Limits, planPrice } from '@/lib/plans';

/** "99,90" em centavos, sem ponto flutuante. Vazio: preço a combinar. */
const toCents = (v: string) => {
  const [, whole, part = ''] = /^(\d+)(?:,(\d{1,2}))?$/.exec(v.trim().replace(/\./g, '')) ?? [];
  return whole === undefined ? NaN : Number(whole) * 100 + Number(part.padEnd(2, '0'));
};
const fromCents = (v: number | null | undefined) => (v === null || v === undefined ? '' : `${Math.floor(v / 100)},${String(v % 100).padStart(2, '0')}`);

function PlanForm({ plan, onSaved }: { plan: Plan | null; onSaved: () => void }) {
  const [features, setFeatures] = useState<Feature[]>(plan?.features ?? []);
  const [priceError, setPriceError] = useState<string | undefined>();
  const action = useAction();
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const text = (k: string) => (f.get(k) as string).trim();
      const priceCents = text('price') ? toCents(text('price')) : null;
      if (Number.isNaN(priceCents)) { setPriceError('Use o formato 99,90'); return; }
      setPriceError(undefined);
      const limits: PlanLimits = {};
      for (const l of LIMITS) if (text(l)) limits[l] = Number(text(l));
      void action.run(async () => {
        await api(plan ? 'PATCH' : 'POST', plan ? `/platform/plans/${plan.id}` : '/platform/plans', { name: text('name'), description: text('description'), priceCents, features, limits, trialDays: Number(text('trialDays') || 0), graceDays: Number(text('graceDays') || 0) });
        onSaved();
      });
    }}>
      <TextField label="Nome do plano" name="name" defaultValue={plan?.name} error={action.field('name')} />
      <TextArea label="Descrição" name="description" rows={2} defaultValue={plan?.description} error={action.field('description')} />
      <TextField label="Preço por mês, em reais" name="price" inputMode="decimal" defaultValue={fromCents(plan?.priceCents)} hint="Vazio mostra “Preço a combinar”." error={priceError ?? action.field('priceCents')} />
      <fieldset><legend className="font-medium">Recursos</legend><p className="text-sm text-muted">Carimbos, clientes, atendimento e relatórios fazem parte de todos.</p>{FEATURES.map((k) => <Checkbox key={k} label={FEATURE_LABEL[k]} checked={features.includes(k)} onChange={(e) => setFeatures(e.target.checked ? [...features, k] : features.filter((v) => v !== k))} />)}</fieldset>
      <fieldset className="grid gap-3 sm:grid-cols-2"><legend className="mb-2 font-medium">Limites (vazio: sem limite)</legend>{LIMITS.map((l) => <TextField key={l} label={LIMIT_LABEL[l]} name={l} type="number" min={0} defaultValue={plan?.limits[l] ?? ''} error={action.field(`limits.${l}`)} />)}</fieldset>
      <div className="grid gap-3 sm:grid-cols-2"><TextField label="Dias de avaliação" name="trialDays" type="number" min={0} defaultValue={plan?.trialDays ?? 0} error={action.field('trialDays')} /><TextField label="Dias de tolerância" name="graceDays" type="number" min={0} defaultValue={plan?.graceDays ?? 0} hint="Depois do vencimento." error={action.field('graceDays')} /></div>
      {plan && Boolean(plan.tenants) && <p className="text-muted">A mudança vale na hora para {plan.tenants} {plan.tenants === 1 ? 'empresa' : 'empresas'}. Nada é apagado.</p>}
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy}>Salvar plano</Button>
    </form>
  );
}

export default function PlansPage() {
  const { data, error, reload } = useApi<Plan[]>('/platform/plans');
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  const action = useAction();
  const patch = (p: Plan, body: object) => void action.run(async () => { await api('PATCH', `/platform/plans/${p.id}`, body); reload(); });
  return (
    <>
      <PageHeader title="Planos" action={<Button onClick={() => setEditing('new')}>Novo plano</Button>}>Preço, recursos e limites são decididos aqui. Nada disso está fixo no sistema.</PageHeader>
      <div className="grid gap-6">
        <Failure error={error ?? action.error} retry={reload} />
        {!data && !error && <Loading />}
        {data?.map((p) => (
          <Panel key={p.id} title={p.name} action={<span className="flex gap-2">{p.isDefault && <Badge tone="ok">Padrão para novas empresas</Badge>}{p.status === 'archived' && <Badge>Arquivado</Badge>}</span>}>
            <div className="grid gap-3">
              {p.description && <p className="text-muted">{p.description}</p>}
              <p>{planPrice(p.priceCents)}. {p.trialDays ? `${p.trialDays} dias de avaliação.` : 'Sem avaliação.'} {p.graceDays} dias de tolerância. Em uso por {p.tenants} {p.tenants === 1 ? 'empresa' : 'empresas'}.</p>
              <Features features={p.features} />
              <Limits limits={p.limits} />
              <div className="flex flex-wrap gap-3">
                <Button tone="secondary" onClick={() => setEditing(p)}>Editar</Button>
                {!p.isDefault && p.status === 'active' && <Button tone="secondary" busy={action.busy} onClick={() => patch(p, { isDefault: true })}>Tornar padrão</Button>}
                {!p.isDefault && <Button tone="secondary" busy={action.busy} onClick={() => patch(p, { status: p.status === 'active' ? 'archived' : 'active' })}>{p.status === 'active' ? 'Arquivar' : 'Reativar'}</Button>}
              </div>
            </div>
          </Panel>
        ))}
      </div>
      <Dialog title={editing === 'new' ? 'Novo plano' : 'Editar plano'} open={editing !== null} onClose={() => setEditing(null)}>{editing && <PlanForm plan={editing === 'new' ? null : editing} onSaved={() => { setEditing(null); reload(); }} />}</Dialog>
    </>
  );
}
