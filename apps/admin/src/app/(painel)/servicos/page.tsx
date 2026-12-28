'use client';
import { type CatalogItem, formatCents } from '@club/contracts';
import { Badge, Button, Checkbox, Dialog, Failure, Loading, PageHeader, SelectField, TextField } from '@club/ui';
import { api, useAction, useApi } from '@club/ui/client';
import { HundredthsField } from '@club/ui/money';
import { useState } from 'react';
import { Denied, useSession } from '@/lib/session';

const KIND: Record<CatalogItem['kind'], string> = { service: 'Serviço', product: 'Produto' };

function ItemForm({ item, onSaved }: { item: CatalogItem | null; onSaved: () => void }) {
  const [price, setPrice] = useState<number | null>(item?.priceCents ?? null);
  const action = useAction();
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const body = { kind: f.get('kind'), name: f.get('name'), priceCents: price, eligible: f.get('eligible') === 'on' };
      void action.run(async () => { await (item ? api('PATCH', `/tenant/catalog-items/${item.id}`, body) : api('POST', '/tenant/catalog-items', body)); onSaved(); });
    }}>
      <SelectField label="Tipo" name="kind" defaultValue={item?.kind ?? 'service'}>{Object.entries(KIND).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</SelectField>
      <TextField label="Nome" name="name" defaultValue={item?.name} placeholder="Corte" required error={action.field('name')} />
      <HundredthsField label="Preço em reais" value={price} onChange={setPrice} error={action.field('priceCents')} hint="A equipe pode mudar o preço na hora do atendimento." />
      <Checkbox label="Gera e aceita pontos, cashback e cupom" name="eligible" defaultChecked={item?.eligible ?? true} />
      {item && <p className="text-muted">Compras já registradas mantêm o preço da época.</p>}
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy} disabled={price === null || Number.isNaN(price)}>Salvar item</Button>
    </form>
  );
}

export default function CatalogItemsPage() {
  const { can } = useSession();
  const { data, error, reload } = useApi<CatalogItem[]>('/tenant/catalog-items');
  const [editing, setEditing] = useState<CatalogItem | 'new' | null>(null);
  const action = useAction();
  if (!can('campaign.manage')) return <Denied />;
  return (
    <>
      <PageHeader title="Serviços e produtos" action={<Button onClick={() => setEditing('new')}>Cadastrar item</Button>}>O que a equipe escolhe no atendimento e o que aparece no relatório de vendas.</PageHeader>
      <div className="grid gap-4">
        <Failure error={error ?? action.error} />
        {!data && !error && <Loading />}
        {data?.length === 0 && <p className="rounded-xl border-2 border-dashed border-line p-8 text-center text-muted">Nenhum item ainda. Cadastre o que você mais vende, como corte e barba.</p>}
        {data && data.length > 0 && (
          <ul className="divide-y divide-line rounded-xl bg-paper px-5 ring-1 ring-line">
            {data.map((i) => (
              <li key={i.id} className="flex flex-wrap items-center justify-between gap-4 py-4">
                <div>
                  <h2>{i.name} {i.status === 'inactive' && <Badge>Fora da lista</Badge>}</h2>
                  <p className="text-muted">{KIND[i.kind]}, {formatCents(i.priceCents)}{!i.eligible && ', sem pontos, cashback ou cupom'}</p>
                </div>
                <div className="flex flex-wrap gap-3">
                  <Button tone="secondary" aria-label={`Editar ${i.name}`} onClick={() => setEditing(i)}>Editar</Button>
                  <Button tone="secondary" aria-label={`${i.status === 'active' ? 'Tirar da lista' : 'Voltar à lista'}: ${i.name}`} busy={action.busy} onClick={() => void action.run(async () => {
                    await api('PATCH', `/tenant/catalog-items/${i.id}/status`, { status: i.status === 'active' ? 'inactive' : 'active' });
                    reload();
                  })}>{i.status === 'active' ? 'Tirar da lista' : 'Voltar à lista'}</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Dialog title={editing === 'new' ? 'Cadastrar item' : 'Editar item'} open={editing !== null} onClose={() => setEditing(null)}>
        <ItemForm item={editing === 'new' ? null : editing} onSaved={() => { setEditing(null); reload(); }} />
      </Dialog>
    </>
  );
}
