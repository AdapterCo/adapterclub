'use client';
import { type BenefitsReport, formatCents } from '@club/contracts';
import { Failure, Loading, Notice, Panel } from '@club/ui';
import { useApi } from '@club/ui/client';
import { formatValue } from '@club/ui/money';
import { useSession } from '@/lib/session';
import type { Filter } from './performance';

type Row = BenefitsReport['programs'][number];

export function Rows({ caption, rows, format }: { caption: string; rows: [string, number][]; format: (n: number) => string }) {
  return (
    <table className="w-full text-left">
      <caption className="mb-1 text-left font-display font-semibold">{caption}</caption>
      <tbody>{rows.map(([label, n]) => <tr key={label} className="border-t border-line"><th scope="row" className="py-1.5 pr-4 font-normal">{label}</th><td className="py-1.5 text-right font-semibold tabular-nums">{format(n)}</td></tr>)}</tbody>
    </table>
  );
}

function Program({ p }: { p: Row }) {
  const stamp = p.type === 'stamp';
  const format = (n: number) => (p.type === 'stamp' ? n.toLocaleString('pt-BR') : formatValue(p.type, n));
  const movements: [string, number][] = [
    ['Emitido', p.issued], ['Bônus de indicações e automações', p.bonus], [stamp ? 'Usado em cartões completos' : p.type === 'points' ? 'Trocado por recompensas' : 'Usado em compras', p.redeemed],
    ['Vencido', p.expired], ['Revertido por estorno', p.reversed], ...(p.type === 'cashback' ? [['Devolvido por estorno', p.restored] as [string, number]] : []), ['Ajustes manuais', p.adjusted],
  ];
  const { available, pending, reserved, overdue, debt } = p.balance;
  const balance: [string, number][] = stamp ? [['Em cartões abertos', available]] : [
    ['Disponível', available], ['A liberar', pending], ['Reservado em atendimentos', reserved], ...(overdue ? [['Vencido, aguardando baixa', overdue] as [string, number]] : []), ['A compensar por estornos', debt],
  ];
  return (
    <Panel title={p.name}>
      <div className="grid gap-6 md:grid-cols-2">
        <Rows caption="No período" rows={movements} format={format} />
        <div>
          <Rows caption="Saldo dos clientes agora" rows={balance} format={format} />
          {p.type === 'cashback' && <p className="mt-2 text-sm text-muted">Exposição promocional: {formatCents(available + pending + reserved)} que os clientes ainda podem usar.</p>}
        </div>
      </div>
      <div className="mt-4">
        {p.divergent > 0
          ? <Notice tone="danger">{p.divergent} de {p.accounts} contas têm saldo diferente do extrato. Acione o suporte antes de ajustar.</Notice>
          : <p className="text-sm text-ok">Saldos conferidos com o extrato em {p.accounts} {p.accounts === 1 ? 'conta' : 'contas'}.</p>}
      </div>
    </Panel>
  );
}

export function Benefits({ filter }: { filter: Filter }) {
  const { active } = useSession();
  const { data, error, reload } = useApi<BenefitsReport>(`/tenant/reports/benefits?${filter.query}`);
  return (
    <>
      <Failure error={error} retry={reload} />
      {!data && !error && <Loading />}
      {data && (filter.unitId || !active.allUnits) && <Notice>O filtro de unidade vale para o movimento do período. Saldos são da empresa toda, e vencimentos automáticos não pertencem a uma unidade.</Notice>}
      {data?.programs.map((p) => <Program key={p.programId} p={p} />)}
      {data && !data.programs.length && <p className="rounded-xl border-2 border-dashed border-line p-8 text-center text-muted">Publique um programa para acompanhar os benefícios.</p>}
      {data && (
        <Panel title="Cupons">
          <Rows caption="No período" rows={[['Usos confirmados', data.coupons.confirmed], ['Reservados em atendimentos', data.coupons.reserved]]} format={String} />
          <p className="mt-3">Descontos concedidos: <strong>{formatCents(data.coupons.discountCents)}</strong></p>
        </Panel>
      )}
    </>
  );
}
