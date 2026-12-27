'use client';
import { formatCents, type PerformanceNumbers, type PerformanceReport, type ReferralReport, type RetentionReport } from '@club/contracts';
import { Failure, Loading, Notice, Panel, ScrollArea } from '@club/ui';
import { useApi } from '@club/ui/client';
import { formatPoints } from '@club/ui/money';
import Link from 'next/link';
import { useSession } from '@/lib/session';
import { Rows } from './benefits';

export type Filter = { query: string; unitId: string };
const whole = (n: number) => n.toLocaleString('pt-BR');
const percent = (part: number, total: number) => (total ? `${Math.round((part / total) * 100)}%` : 'Sem base');
const ratio = (a: number, b: number) => (b ? (a / b).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) : 'Sem base');

const LINES: { label: string; value: (n: PerformanceNumbers) => string; raw?: (n: PerformanceNumbers) => number }[] = [
  { label: 'Clientes ativos', value: (n) => whole(n.activeCustomers), raw: (n) => n.activeCustomers },
  { label: 'Clientes que vieram 2 vezes ou mais', value: (n) => whole(n.recurringCustomers) + (n.activeCustomers ? ` (${percent(n.recurringCustomers, n.activeCustomers)})` : ''), raw: (n) => n.recurringCustomers },
  { label: 'Visitas e compras', value: (n) => whole(n.activities), raw: (n) => n.activities },
  { label: 'Frequência por cliente ativo', value: (n) => ratio(n.activities, n.activeCustomers) },
  { label: 'Recência (mediana de dias)', value: (n) => (n.medianRecencyDays === null ? 'Sem base' : ratio(n.medianRecencyDays, 1)) },
  { label: 'Faturamento registrado', value: (n) => formatCents(n.salesCents), raw: (n) => n.salesCents },
  { label: 'Devolvido no período', value: (n) => formatCents(n.refundsCents), raw: (n) => n.refundsCents },
  { label: 'Ticket médio', value: (n) => (n.purchases ? formatCents(Math.round(n.salesCents / n.purchases)) : 'Sem base') },
  { label: 'Recompensas conquistadas', value: (n) => (n.grants === null ? 'Só na empresa toda' : whole(n.grants)) },
  { label: 'Dessas, já resgatadas', value: (n) => (n.grants === null ? 'Só na empresa toda' : percent(n.grantsRedeemed!, n.grants)) },
];
const change = (now: number, before: number) => (before ? `${now >= before ? '+' : ''}${Math.round(((now - before) / before) * 100)}%` : '');

export function Performance({ filter }: { filter: Filter }) {
  const { data, error, reload } = useApi<PerformanceReport>(`/tenant/reports/performance?${filter.query}`);
  if (error) return <Failure error={error} retry={reload} />;
  if (!data) return <Loading />;
  return (
    <>
      <Panel title="Comparação com o período anterior">
        <p className="mb-3 text-muted">O período anterior tem a mesma duração e termina na véspera.</p>
        <ScrollArea label="Tabela de comparação">
          <table className="w-full min-w-lg text-left">
            <thead><tr className="border-b-2 border-line"><th scope="col" className="py-2">Medida</th><th scope="col" className="text-right">No período</th><th scope="col" className="text-right">Anterior</th><th scope="col" className="text-right">Variação</th></tr></thead>
            <tbody>{LINES.map((l) => (
              <tr key={l.label} className="border-b border-line tabular-nums"><th scope="row" className="py-2 pr-3 font-normal">{l.label}</th><td className="text-right font-semibold">{l.value(data.current)}</td><td className="text-right">{l.value(data.previous)}</td><td className="text-right text-muted">{l.raw && change(l.raw(data.current), l.raw(data.previous))}</td></tr>
            ))}</tbody>
          </table>
        </ScrollArea>
      </Panel>
      <Panel title="Unidades">
        <ScrollArea label="Tabela de unidades">
          <table className="w-full min-w-xl text-left">
            <thead><tr className="border-b-2 border-line"><th scope="col" className="py-2">Unidade</th>{['Clientes ativos', 'Visitas', 'Compras', 'Faturamento', 'Devolvido', 'Resgates'].map((h) => <th key={h} scope="col" className="pl-3 text-right">{h}</th>)}</tr></thead>
            <tbody>{data.units.map((u) => (
              <tr key={u.id} className="border-b border-line tabular-nums"><th scope="row" className="py-2 font-normal">{u.name}</th>{[whole(u.activeCustomers), whole(u.visits), whole(u.purchases), formatCents(u.salesCents), formatCents(u.refundsCents), whole(u.redemptions)].map((v, i) => <td key={i} className="pl-3 text-right">{v}</td>)}</tr>
            ))}</tbody>
          </table>
        </ScrollArea>
        <p className="mt-3 text-sm text-muted">Quem foi a mais de uma unidade conta em cada uma. Visitas incluem as registradas junto com compras.</p>
      </Panel>
      <Panel title="Origem das vendas">
        {!data.origins.length && <p>Nenhuma venda no período.</p>}
        {data.origins.length > 0 && <ScrollArea label="Tabela de origem das vendas">
          <table className="w-full min-w-md text-left">
            <thead><tr className="border-b-2 border-line"><th scope="col" className="py-2">Origem</th>{['Compras', 'Faturamento', 'Devolvido'].map((h) => <th key={h} scope="col" className="pl-3 text-right">{h}</th>)}</tr></thead>
            <tbody>{data.origins.map((o) => (
              <tr key={o.name ?? ''} className="border-b border-line tabular-nums"><th scope="row" className="py-2 font-normal">{o.name ?? 'Equipe, no atendimento'}</th>{[whole(o.purchases), formatCents(o.salesCents), formatCents(o.refundsCents)].map((v, i) => <td key={i} className="pl-3 text-right">{v}</td>)}</tr>
            ))}</tbody>
          </table>
        </ScrollArea>}
      </Panel>
    </>
  );
}

const MONTH = new Intl.DateTimeFormat('pt-BR', { month: 'short', year: '2-digit', timeZone: 'UTC' });
export function Retention({ unitId }: { unitId: string }) {
  const { data, error, reload } = useApi<RetentionReport>(`/tenant/reports/retention?months=6${unitId && `&unitId=${unitId}`}`);
  if (error) return <Failure error={error} retry={reload} />;
  if (!data) return <Loading />;
  const [first] = data.cohorts;
  return (
    <Panel title="Retenção">
      <p className="mb-3 text-muted">Clientes agrupados pelo mês da primeira visita ou compra{unitId && ' nesta unidade'}, e quantos voltaram nos meses seguintes. O mês atual ainda não terminou.</p>
      <ScrollArea label="Tabela de retenção">
        <table className="w-full min-w-xl text-left tabular-nums">
          <thead><tr className="border-b-2 border-line"><th scope="col" className="py-2">Começaram em</th><th scope="col" className="text-right">Clientes</th>{first?.active.map((_, i) => <th key={i} scope="col" className="pl-3 text-right">{i + 1}º mês</th>)}</tr></thead>
          <tbody>{data.cohorts.map((c) => (
            <tr key={c.month} className="border-b border-line">
              <th scope="row" className="py-2 font-normal">{MONTH.format(new Date(`${c.month}-01T00:00:00Z`))}{c.month === data.currentMonth && ' (atual)'}</th><td className="text-right font-semibold">{c.size}</td>
              {c.active.map((n, i) => <td key={i} className="pl-3 text-right">{n === null || !c.size ? <span className="text-muted">sem dado</span> : `${percent(n, c.size)} (${n})`}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </ScrollArea>
    </Panel>
  );
}

export function Referrals({ filter }: { filter: Filter }) {
  const { active } = useSession();
  const { data: d, error, reload } = useApi<ReferralReport>(`/tenant/reports/referrals?${filter.query}`);
  if (error) return <Failure error={error} retry={reload} />;
  if (!d) return <Loading />;
  return (
    <>
      {(filter.unitId || !active.allUnits) && <Notice>Indicações são da empresa toda: o filtro de unidade não se aplica.</Notice>}
      <Panel title="Links abertos no período">
        <Rows caption="O que aconteceu com eles até agora" format={(n) => `${whole(n)} (${percent(n, d.opened)})`} rows={[['Abertos', d.opened], ['Viraram cadastro', d.associated], ['Vieram ou compraram', d.qualified], ['Geraram benefício', d.rewarded], ['Rejeitados', d.rejected], ['Revertidos', d.reversed]]} />
      </Panel>
      <Panel title="Custo dos benefícios concedidos no período">
        <p className="mb-3 text-muted">Já sem os revertidos. Cada medida é separada: carimbos, pontos e dinheiro não se somam.</p>
        <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-2">
          {([['Carimbos', whole(d.cost.stamps)], ['Pontos', formatPoints(d.cost.points)], ['Cashback', formatCents(d.cost.cashbackCents)], ['Cupons gerados', whole(d.cost.coupons)], ['Descontos já usados desses cupons', formatCents(d.cost.couponDiscountCents)], ['Recompensas', whole(d.cost.rewards)]] as const).map(([k, v]) => (
            <div key={k} className="contents"><dt>{k}</dt><dd className="text-right font-semibold tabular-nums">{v}</dd></div>
          ))}
        </dl>
      </Panel>
      {d.top.length > 0 && <Panel title="Quem mais indicou"><ol className="list-decimal pl-5">{d.top.map((c) => <li key={c.id} className="py-1"><Link href={`/clientes/${c.id}`}>{c.name}</Link>, {c.rewarded} {c.rewarded === 1 ? 'indicação' : 'indicações'} com benefício</li>)}</ol></Panel>}
    </>
  );
}
