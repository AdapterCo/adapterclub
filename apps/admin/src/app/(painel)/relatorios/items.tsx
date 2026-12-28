'use client';
import { formatCents, type ItemsReport } from '@club/contracts';
import { Failure, Loading, Panel, ScrollArea } from '@club/ui';
import { useApi } from '@club/ui/client';
import type { Filter } from './performance';

const KIND = { service: 'Serviço', product: 'Produto' };
const whole = (n: number) => n.toLocaleString('pt-BR');

export function Items({ filter }: { filter: Filter }) {
  const { data, error, reload } = useApi<ItemsReport>(`/tenant/reports/items?${filter.query}`);
  if (error) return <Failure error={error} retry={reload} />;
  if (!data) return <Loading />;
  const { unitemized: rest, partialRefunds: partial } = data;
  return (
    <Panel title="Mais vendidos">
      <p className="mb-3 text-muted">Valor dos itens antes de cupom e cashback. Compras estornadas por inteiro não entram.</p>
      {!data.items.length && <p>Nenhum item registrado no período. Eles aparecem quando a equipe escolhe os serviços e produtos no atendimento.</p>}
      {data.items.length > 0 && <ScrollArea label="Tabela de itens vendidos">
        <table className="w-full min-w-xl text-left">
          <thead><tr className="border-b-2 border-line"><th scope="col" className="py-2">Item</th><th scope="col" className="pl-3">Tipo</th>{['Quantidade', 'Compras', 'Clientes', 'Valor'].map((h) => <th key={h} scope="col" className="pl-3 text-right">{h}</th>)}</tr></thead>
          <tbody>{data.items.map((i) => (
            <tr key={i.name} className="border-b border-line tabular-nums"><th scope="row" className="py-2 font-normal">{i.name}</th><td className="pl-3 text-muted">{i.kind ? KIND[i.kind] : 'Fora da lista'}</td>{[whole(i.quantity), whole(i.purchases), whole(i.customers), formatCents(i.grossCents)].map((v, n) => <td key={n} className="pl-3 text-right">{v}</td>)}</tr>
          ))}</tbody>
        </table>
      </ScrollArea>}
      {rest.purchases > 0 && <p className="mt-3 text-muted">{rest.purchases === 1 ? '1 compra só com o valor' : `${whole(rest.purchases)} compras só com o valor`}, sem itens: {formatCents(rest.grossCents)}.</p>}
      {partial > 0 && <p className="mt-2 text-sm text-muted">{partial === 1 ? '1 compra teve' : `${whole(partial)} compras tiveram`} estorno parcial. Os itens dela{partial > 1 && 's'} aparecem por inteiro, porque o estorno não diz qual item voltou.</p>}
    </Panel>
  );
}
