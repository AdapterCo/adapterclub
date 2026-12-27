'use client';
import type { Unit } from '@club/contracts';
import { Badge, Button, Dialog, Failure, Loading, PageHeader, TextField } from '@club/ui';
import { api, useAction, useApi } from '@club/ui/client';
import { useState } from 'react';
import { Denied, useSession } from '@/lib/session';

function UnitForm({ unit, onSaved }: { unit: Unit | null; onSaved: () => void }) {
  const action = useAction();
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const phone = (f.get('phone') as string).trim();
      const body = { name: f.get('name'), address: f.get('address'), ...(phone && { phone }) };
      void action.run(async () => {
        await (unit ? api('PATCH', `/tenant/units/${unit.id}`, body) : api('POST', '/tenant/units', body));
        onSaved();
      });
    }}>
      <TextField label="Nome" name="name" defaultValue={unit?.name} required error={action.field('name')} />
      <TextField label="Endereço (opcional)" name="address" defaultValue={unit?.address ?? ''} error={action.field('address')} />
      <TextField label="Telefone (opcional)" name="phone" type="tel" defaultValue={unit?.phone ?? ''} error={action.field('phone')} />
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy}>Salvar unidade</Button>
    </form>
  );
}

export default function UnitsPage() {
  const { can, reload: reloadSession } = useSession();
  const { data, error, reload } = useApi<Unit[]>('/tenant/units');
  const [editing, setEditing] = useState<Unit | 'new' | null>(null);
  const action = useAction();
  if (!can('unit.manage')) return <Denied />;
  const changed = () => { reload(); reloadSession(); };
  return (
    <>
      <PageHeader title="Unidades" action={<Button onClick={() => setEditing('new')}>Cadastrar unidade</Button>}>Todas usam o mesmo link e QR Code. Cada visita guarda a unidade em que aconteceu.</PageHeader>
      <div className="grid gap-4">
        <Failure error={error ?? action.error} />
        {!data && !error && <Loading />}
        {data && (
          <ul className="divide-y divide-line rounded-xl bg-paper px-5 ring-1 ring-line">
            {data.map((u) => (
              <li key={u.id} className="flex flex-wrap items-center justify-between gap-4 py-4">
                <div><h2>{u.name} {u.status === 'inactive' && <Badge>Inativa</Badge>}</h2><p className="text-muted">{u.address ?? 'Sem endereço'}</p></div>
                <div className="flex flex-wrap gap-3">
                  <Button tone="secondary" onClick={() => setEditing(u)}>Editar</Button>
                  <Button tone="secondary" busy={action.busy} onClick={() => void action.run(async () => {
                    await api('PATCH', `/tenant/units/${u.id}`, { status: u.status === 'active' ? 'inactive' : 'active' });
                    changed();
                  })}>{u.status === 'active' ? 'Inativar' : 'Ativar'}</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Dialog title={editing === 'new' ? 'Cadastrar unidade' : 'Editar unidade'} open={editing !== null} onClose={() => setEditing(null)}>
        <UnitForm unit={editing === 'new' ? null : editing} onSaved={() => { setEditing(null); changed(); }} />
      </Dialog>
    </>
  );
}
