'use client';
import { type Billing, type Plan, SUBSCRIPTION_LABEL } from '@club/contracts';
import { Badge, Button, Dialog, Failure, Loading, Notice, PageHeader, Panel } from '@club/ui';
import { api, formatDate, useAction, useApi } from '@club/ui/client';
import { useEffect, useState } from 'react';
import { Features, Limits, planPrice, SUBSCRIPTION_TONE, UsageList } from '@/lib/plans';
import { Denied, useSession } from '@/lib/session';

export default function BillingPage() {
  const { active, can, reload: reloadSession } = useSession();
  const allowed = can('billing.manage');
  const { data, error, reload } = useApi<Billing>(allowed ? '/tenant/billing' : null);
  const [choosing, setChoosing] = useState<Plan | null>(null);
  const [asked, setAsked] = useState(false);
  const action = useAction();
  const waiting = Boolean(data?.pendingPlan);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(reload, 2_000);
    return () => clearInterval(timer);
  }, [waiting, reload]);
  // A sessão guarda os recursos e a situação: atualiza quando a confirmação chega.
  useEffect(() => { if (asked && !waiting) reloadSession(); }, [asked, waiting, reloadSession]);
  if (!allowed) return <Denied />;
  if (error) return <Failure error={error} retry={reload} />;
  if (!data) return <Loading />;
  const day = (v: string) => formatDate(v, active.timezone);
  return (
    <>
      <PageHeader title="Assinatura">Plano da empresa no Adapter Club. Não tem relação com os benefícios dos seus clientes.</PageHeader>
      <div className="grid gap-6 *:min-w-0">
        {data.provider === 'sandbox' && <Notice tone="warn">Cobrança em simulação: nada é cobrado. Nenhum provedor de pagamento foi homologado.</Notice>}
        {data.status === 'overdue' && <Notice tone="warn">O período venceu. {data.graceUntil && `O painel continua completo até ${day(data.graceUntil)} e depois fica só para consulta.`}</Notice>}
        {data.pendingPlan && <Notice>Aguardando a confirmação do plano {data.pendingPlan.name}. Até lá, vale o plano atual.</Notice>}
        <div className="grid items-start gap-x-12 gap-y-8 lg:grid-cols-2">
          <Panel title="Plano atual">
            <div className="grid gap-3">
              <p className="flex flex-wrap items-center gap-3 text-xl font-bold">{data.plan.name} <Badge tone={SUBSCRIPTION_TONE[data.status]}>{SUBSCRIPTION_LABEL[data.status]}</Badge></p>
              {data.plan.description && <p className="text-muted">{data.plan.description}</p>}
              <p>{planPrice(data.plan.priceCents)}. {data.periodEnd ? `Período de ${day(data.periodStart)} a ${day(data.periodEnd)}.` : `Desde ${day(data.periodStart)}, sem vencimento.`}</p>
              <h3 className="font-semibold">Recursos liberados</h3>
              <Features features={data.features} />
            </div>
          </Panel>
          <Panel title="Uso"><UsageList usage={data.usage} /></Panel>
        </div>
        <Panel title="Trocar de plano">
          {data.provider === 'off' && <p>A troca é combinada com a administração do Adapter Club. Nada é cobrado por aqui.</p>}
          {data.provider !== 'off' && (
            <ul className="divide-y divide-line">
              {data.plans.map((p) => (
                <li key={p.id} className="flex flex-wrap items-start justify-between gap-4 py-4">
                  <div className="grid max-w-prose gap-2"><h3 className="font-semibold">{p.name}, {planPrice(p.priceCents)}</h3>{p.description && <p className="text-muted">{p.description}</p>}<Features features={p.features} /><Limits limits={p.limits} /></div>
                  <Button tone="secondary" onClick={() => { action.clear(); setChoosing(p); }}>{p.id === data.plan.id ? 'Renovar' : `Escolher ${p.name}`}</Button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      <Dialog title={choosing?.id === data.plan.id ? 'Renovar plano' : 'Trocar de plano'} open={choosing !== null} onClose={() => setChoosing(null)}>
        {choosing && (
          <div className="grid gap-4">
            <p>{choosing.name}, {planPrice(choosing.priceCents)}.</p>
            <p>Nenhum dado é apagado e o que seus clientes já ganharam continua valendo. O que passar do novo limite fica como está, sem poder aumentar.</p>
            <Notice tone="warn">Simulação: a confirmação chega sozinha em instantes e nada é cobrado.</Notice>
            <Failure error={action.error} />
            <Button busy={action.busy} onClick={() => void action.run(async () => { await api('POST', '/tenant/billing/checkout', { planId: choosing.id }); setAsked(true); setChoosing(null); reload(); })}>Simular contratação</Button>
          </div>
        )}
      </Dialog>
    </>
  );
}
