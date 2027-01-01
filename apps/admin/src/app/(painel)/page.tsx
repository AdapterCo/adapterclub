'use client';
import { type Branding, formatCents, type Overview, type OverviewNumbers, type Program } from '@club/contracts';
import { Button, buttonClass, Failure, Loading, Notice, PageHeader, Panel, SelectField, TextField } from '@club/ui';
import { api, useAction, useApi } from '@club/ui/client';
import Link from 'next/link';
import { useState } from 'react';
import { EmailActions } from '@/lib/email-step';
import { useSession } from '@/lib/session';

const localDay = (timeZone: string, daysAgo = 0) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(Date.now() - daysAgo * 86_400_000));

/** Passos reais, calculados a partir do que já foi salvo. Some quando a página está publicada. */
function Setup() {
  const { me, active, reload } = useSession();
  const branding = useApi<{ draft: Branding | null; published: Branding | null }>('/tenant/branding');
  const programs = useApi<Program[]>('/tenant/programs');
  const action = useAction();
  if (branding.error || programs.error) return <Failure error={branding.error ?? programs.error} />;
  if (!branding.data || !programs.data) return <Loading />;
  const branded = Boolean(branding.data.published);
  const program = programs.data.some((p) => p.status === 'published');
  const confirmEmail = active.role === 'owner' && !me.emailConfirmed;
  const steps = [
    { done: branded, title: 'Personalizar o cartão', text: 'Defina logo, cores, termos e aviso de privacidade.', href: '/personalizacao' },
    { done: program, title: 'Criar um programa de fidelidade', text: 'Escolha carimbos, pontos ou cashback e defina as regras.', href: '/programas' },
  ];
  return (
    <Panel title={active.publicationStatus === 'paused' ? 'Sua página está pausada' : 'Prepare seu clube'}>
      <ol className="grid gap-3">
        {steps.map((s, i) => (
          <li key={s.href} className="flex flex-wrap items-center gap-4 border-b border-line pb-3">
            <span aria-hidden className={`grid size-9 place-items-center rounded-full font-semibold ${s.done ? 'bg-ok text-white' : 'border-2 border-field'}`}>{s.done ? '✓' : i + 1}</span>
            <span className="min-w-48 flex-1"><strong className="block">{s.title}</strong><span className="text-muted">{s.text}</span></span>
            <Link href={s.href} className={buttonClass('secondary')}>{s.done ? 'Revisar' : 'Começar'}</Link>
          </li>
        ))}
        {confirmEmail && (
          <li className="flex flex-wrap items-center gap-4 border-b border-line pb-3">
            <span aria-hidden className="grid size-9 place-items-center rounded-full border-2 border-field font-semibold">3</span>
            <span className="min-w-48 flex-1"><strong className="block">Confirmar seu e-mail</strong><span className="text-muted">Enviamos um link para <span className="break-all">{me.email}</span>. Ele vale por 24 horas.</span></span>
            <EmailActions />
          </li>
        )}
        <li className="flex flex-wrap items-center gap-4">
          <span aria-hidden className="grid size-9 place-items-center rounded-full border-2 border-field font-semibold">{confirmEmail ? 4 : 3}</span>
          <span className="min-w-48 flex-1"><strong className="block">Publicar a página do cliente</strong><span className="text-muted">Libera o cadastro pelo QR Code, NFC ou link.</span></span>
          <Button disabled={!branded || !program || confirmEmail} busy={action.busy} onClick={() => void action.run(async () => { await api('POST', '/tenant/publication', { status: 'published' }); reload(); })}>Publicar página</Button>
        </li>
      </ol>
      <div className="mt-3"><Failure error={action.error} /></div>
    </Panel>
  );
}

const percent = (part: number, total: number) => (total ? `${Math.round((part / total) * 100)}%` : null);

type IndicatorProps = { label: string; value: string | null; previous?: number | string; note: string };
/** Os três números que abrem o relatório. */
function Headline({ label, value, previous, note }: IndicatorProps) {
  return (
    <div>
      <dt className="font-medium">{label}</dt>
      <dd>
        <span className="block font-display text-5xl tabular-nums xl:text-6xl">{value ?? 'Sem dados'}</span>
        {previous !== undefined && <span className="mt-1 block font-medium">Período anterior: {previous}</span>}
        <span className="block text-sm text-muted">{note}</span>
      </dd>
    </div>
  );
}
function Indicator({ label, value, previous, note }: IndicatorProps) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-t border-line py-3">
      <dt><span className="font-medium">{label}</span><span className="block text-sm text-muted">{note}</span></dt>
      <dd className="shrink-0 text-right">
        <span className={value === null ? 'text-muted' : 'font-display text-xl tabular-nums'}>{value ?? 'Sem dados'}</span>
        {previous !== undefined && <span className="block text-sm text-muted">antes: {previous}</span>}
      </dd>
    </div>
  );
}

function DailyChart({ daily }: { daily: Overview['daily'] }) {
  const max = Math.max(1, ...daily.map((d) => d.visits));
  const total = daily.reduce((n, d) => n + d.visits, 0);
  const short = (day: string) => day.slice(8) + '/' + day.slice(5, 7);
  if (!total) return <p className="text-muted">Nenhuma visita registrada neste período.</p>;
  return (
    <figure>
      <svg viewBox={`0 0 ${daily.length * 10} 100`} preserveAspectRatio="none" className="h-40 w-full" role="img" aria-label={`Visitas por dia, máximo de ${max}. Valores na tabela abaixo.`}>
        {daily.map((d, i) => (
          <rect key={d.day} x={i * 10 + 1} width="8" y={100 - (d.visits / max) * 100} height={(d.visits / max) * 100} fill="var(--color-pad)"><title>{`${short(d.day)}: ${d.visits}`}</title></rect>
        ))}
      </svg>
      <figcaption className="mt-1 flex justify-between border-t border-line pt-1 text-sm text-muted"><span>{short(daily[0]!.day)}</span><span>máximo: {max} por dia</span><span>{short(daily.at(-1)!.day)}</span></figcaption>
      <details className="mt-2">
        <summary className="min-h-11 py-2 font-medium">Ver em tabela</summary>
        <div className="max-h-64 overflow-y-auto">
          <table className="w-full max-w-sm text-left"><thead><tr><th scope="col">Dia</th><th scope="col">Visitas</th></tr></thead>
            <tbody>{daily.map((d) => <tr key={d.day} className="border-t border-line"><td className="py-1">{short(d.day)}</td><td>{d.visits}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

type NumbersProps = { n: OverviewNumbers; p: OverviewNumbers };
const Headlines = ({ n, p }: NumbersProps) => (
  <dl className="grid gap-x-8 gap-y-6 sm:grid-cols-3">
    <Headline label="Faturamento registrado" value={formatCents(n.salesCents - n.refundsCents)} previous={formatCents(p.salesCents - p.refundsCents)} note={n.refundsCents ? `Já sem ${formatCents(n.refundsCents)} em estornos` : 'Compras confirmadas, sem descontos nem cashback'} />
    <Headline label="Visitas" value={String(n.visits)} previous={p.visits} note="Confirmadas pela equipe" />
    <Headline label="Clientes ativos" value={String(n.activeCustomers)} previous={p.activeCustomers} note="Com ao menos 1 visita ou compra" />
  </dl>
);

function Numbers({ n, p, filtered }: NumbersProps & { filtered: boolean }) {
  return (
    <dl className="grid gap-x-10 border-b border-line md:grid-cols-2">
      <Indicator label="Compras" value={String(n.purchases)} previous={p.purchases} note="Registradas no atendimento" />
      <Indicator label="Ticket médio" value={n.purchases ? formatCents(Math.round(n.salesCents / n.purchases)) : null} note="Valor pago por compra, antes de estornos" />
      <Indicator label="Recorrência" value={percent(n.recurringCustomers, n.activeCustomers)} note={`${n.recurringCustomers} de ${n.activeCustomers} ativos voltaram no período`} />
      <Indicator label="Carimbos dados" value={String(n.stampsIssued)} previous={p.stampsIssued} note="Sem contar ajustes manuais" />
      <Indicator label="Recompensas conquistadas" value={String(n.rewardsEarned)} previous={p.rewardsEarned} note="Cartões completos" />
      <Indicator label="Recompensas resgatadas" value={String(n.rewardsRedeemed)} previous={p.rewardsRedeemed} note="Entregues no período" />
      <Indicator label="Novos clientes" value={String(n.newCustomers)} previous={p.newCustomers} note={filtered ? 'De toda a empresa' : 'Entraram no clube'} />
      <Indicator label="Conversão da página" value={percent(n.captureConversions, n.captureSessions)} note={`${n.captureConversions} de ${n.captureSessions} acessos viraram cadastro. Valor aproximado${filtered ? ', de toda a empresa' : ''}`} />
    </dl>
  );
}

function Report() {
  const { active } = useSession();
  const [range, setRange] = useState({ from: localDay(active.timezone, 29), to: localDay(active.timezone) });
  const [unitId, setUnitId] = useState('');
  const { data, error, reload } = useApi<Overview>(`/tenant/reports/overview?${new URLSearchParams({ ...range, ...(unitId && { unitId }) })}`);
  return (
    <Panel title="Desempenho">
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <TextField label="De" type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} />
        <TextField label="Até" type="date" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} />
        <SelectField label="Unidade" value={unitId} onChange={(e) => setUnitId(e.target.value)}>
          <option value="">{active.allUnits ? 'Todas' : 'Todas as minhas'}</option>
          {active.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
        </SelectField>
      </div>
      <Failure error={error} retry={reload} />
      {!data && !error && <Loading />}
      {data && (
        <div className="grid gap-8">
          <Headlines n={data.current} p={data.previous} />
          <div><h3 className="mb-3">Visitas por dia</h3><DailyChart daily={data.daily} /></div>
          <Numbers n={data.current} p={data.previous} filtered={Boolean(unitId) || !active.allUnits} />
          <p className="max-w-prose text-sm text-muted">O faturamento soma só as compras registradas no atendimento. Visitas sem compra não entram no valor.</p>
        </div>
      )}
    </Panel>
  );
}

export default function OverviewPage() {
  const { active, can } = useSession();
  const published = active.publicationStatus === 'published';
  return (
    <>
      <PageHeader title="Visão geral" action={<div className="flex flex-wrap gap-3">
        {can('loyalty.issue') && <Link href="/atendimento" className={buttonClass()}>Atender cliente</Link>}
        <Link href="/captacao" className={buttonClass('secondary')}>Ver QR Code</Link>
      </div>} />
      <div className="grid gap-6">
        {!published && (can('tenant.manage') ? <Setup /> : <Notice tone="warn">A página do cliente ainda não está publicada.</Notice>)}
        {active.publicationStatus !== 'draft' && can('report.read') && <Report />}
      </div>
    </>
  );
}
