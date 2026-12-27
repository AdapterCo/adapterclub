'use client';
import { formatCents, type SendReport, type SendStats } from '@club/contracts';
import { Failure, Loading, Panel, ScrollArea } from '@club/ui';
import { useApi } from '@club/ui/client';
import { Stats } from '@/lib/messaging';
import type { Filter } from './performance';

const COLUMNS: [string, (s: SendStats) => string][] = [
  ['Enviadas', (s) => s.sent.toLocaleString('pt-BR')], ['Entregues', (s) => s.delivered.toLocaleString('pt-BR')], ['Voltaram', (s) => s.returned.toLocaleString('pt-BR')],
  ['Compras', (s) => formatCents(s.salesCents)], ['Cupons', (s) => s.couponUses.toLocaleString('pt-BR')], ['Saídas', (s) => s.optOuts.toLocaleString('pt-BR')],
];
function Table({ title, rows }: { title: string; rows: { id: string; name: string; stats: SendStats }[] }) {
  return (
    <Panel title={title}>
      <ScrollArea label={`Tabela de ${title.toLowerCase()}`}>
        <table className="w-full min-w-xl text-left">
          <thead><tr className="border-b-2 border-line"><th scope="col" className="py-2">Nome</th>{COLUMNS.map(([label]) => <th key={label} scope="col" className="pl-4 text-right">{label}</th>)}</tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id} className="border-b border-line tabular-nums"><th scope="row" className="py-2 pr-3 font-normal">{r.name}</th>{COLUMNS.map(([label, value]) => <td key={label} className="pl-4 text-right">{value(r.stats)}</td>)}</tr>)}</tbody>
        </table>
      </ScrollArea>
    </Panel>
  );
}

export function Sends({ filter }: { filter: Filter }) {
  const { data, error, reload } = useApi<SendReport>(`/tenant/reports/campaigns?${filter.query}`);
  if (error) return <Failure error={error} retry={reload} />;
  if (!data) return <Loading />;
  if (!data.campaigns.length && !data.automations.length) return <p className="rounded-xl border-2 border-dashed border-line p-8 text-center text-muted">Nenhuma campanha ou automação no período.</p>;
  return (
    <>
      <Panel title="Resultado do período"><Stats stats={data.total} /></Panel>
      {data.campaigns.length > 0 && <Table title="Campanhas" rows={data.campaigns} />}
      {data.automations.length > 0 && <Table title="Automações" rows={data.automations.map((a) => ({ ...a, name: `${a.name} (${a.runs} ${a.runs === 1 ? 'vez' : 'vezes'}, ${a.benefits} com benefício)` }))} />}
      <p className="text-sm text-muted">{data.windowNote}</p>
    </>
  );
}
