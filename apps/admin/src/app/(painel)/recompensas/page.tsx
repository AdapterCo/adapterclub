'use client';
import { formatCents, formatPercent, type Program, type Reward, type Unit, type UnitScope } from '@club/contracts';
import { Badge, Button, Dialog, Failure, Loading, PageHeader, SelectField, TextArea, TextField } from '@club/ui';
import { api, useAction, useApi } from '@club/ui/client';
import { formatPoints, HundredthsField } from '@club/ui/money';
import { useState } from 'react';
import { UnitPicker } from '@/lib/fields';
import { REWARD_KIND } from '@/lib/options';
import { Denied, useSession } from '@/lib/session';

function RewardForm({ reward, programs, units, onSaved }: { reward: Reward | null; programs: Program[]; units: Unit[]; onSaved: () => void }) {
  const [value, setValue] = useState(reward?.value ?? null);
  const [program, setProgram] = useState(reward?.pointsProgramId ?? '');
  const [scope, setScope] = useState<UnitScope>(reward?.units ?? 'all');
  // Depois do primeiro envio com sucesso, tentar de novo só reenvia a imagem.
  const [created, setCreated] = useState<string | null>(reward?.id ?? null);
  const [kind, setKind] = useState<string>(reward?.kind ?? 'service');
  const action = useAction();
  const discount = kind.startsWith('discount');
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const integer = (name: string) => (f.get(name) ? Number(f.get(name)) : null);
      const stock = integer('stock');
      const body = {
        kind, name: f.get('name'), description: f.get('description'), terms: f.get('terms'), value: discount ? value : null,
        pointsProgramId: program || null, pointsCost: program ? integer('pointsCost') : null, perCustomerLimit: program ? integer('perCustomerLimit') : null,
        availableUntil: (program && f.get('availableUntil')) || null, units: program ? scope : 'all',
        // Só envia o estoque se foi alterado, para não desfazer trocas feitas enquanto o formulário estava aberto.
        ...(program && stock !== (reward?.stock ?? null) && { stock }),
      };
      const image = f.get('image') as File;
      void action.run(async () => {
        const saved = await (created ? api<Reward>('PATCH', `/tenant/rewards/${created}`, body) : api<Reward>('POST', '/tenant/rewards', body));
        setCreated(saved.id);
        if (image.size) {
          const upload = new FormData();
          upload.set('image', image);
          await api('POST', `/tenant/rewards/${saved.id}/image`, upload);
        }
        onSaved();
      });
    }}>
      <SelectField label="Tipo" value={kind} onChange={(e) => setKind(e.target.value)}>
        {Object.entries(REWARD_KIND).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </SelectField>
      <TextField label="Nome" name="name" defaultValue={reward?.name} placeholder="Corte grátis" required error={action.field('name')} />
      {discount && <HundredthsField label={kind === 'discount_fixed' ? 'Valor em reais' : 'Percentual'} value={value} onChange={setValue} placeholder="10,00" error={action.field('value')} />}
      <TextArea label="Descrição (opcional)" name="description" rows={2} defaultValue={reward?.description} error={action.field('description')} />
      <TextArea label="Condições de uso (opcional)" name="terms" rows={3} defaultValue={reward?.terms} hint="Aparecem para o cliente e para a equipe no resgate." error={action.field('terms')} />
      <TextField label="Imagem (opcional)" name="image" type="file" accept="image/png,image/jpeg,image/webp" hint="PNG, JPEG ou WebP de até 2 MB." error={action.field('image')} />
      {programs.length > 0 && (
        <SelectField label="Troca por pontos" value={program} onChange={(e) => setProgram(e.target.value)} error={action.field('pointsProgramId')}>
          <option value="">Não oferecer</option>
          {programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </SelectField>
      )}
      {program && (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label="Custo em pontos" name="pointsCost" type="number" min={1} defaultValue={reward?.pointsCost ?? ''} error={action.field('pointsCost')} />
            <TextField label="Estoque para troca" name="stock" type="number" min={0} placeholder="Sem limite" defaultValue={reward?.stock ?? ''} error={action.field('stock')} />
            <TextField label="Limite por cliente" name="perCustomerLimit" type="number" min={1} placeholder="Sem limite" defaultValue={reward?.perCustomerLimit ?? ''} error={action.field('perCustomerLimit')} />
            <TextField label="Disponível até" name="availableUntil" type="date" defaultValue={reward?.availableUntil ?? ''} error={action.field('availableUntil')} />
          </div>
          <UnitPicker label="Onde pode trocar" value={scope} units={units} onChange={setScope} error={action.field('units')} />
        </>
      )}
      {reward && <p className="text-muted">Recompensas já conquistadas e programas publicados mantêm o texto atual. Para usar o novo, publique o programa de novo.</p>}
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy}>Salvar recompensa</Button>
    </form>
  );
}

export default function RewardsPage() {
  const { can } = useSession();
  const { data, error, reload } = useApi<Reward[]>('/tenant/rewards');
  const programs = useApi<Program[]>('/tenant/programs');
  const units = useApi<Unit[]>('/tenant/units');
  const [editing, setEditing] = useState<Reward | 'new' | null>(null);
  const action = useAction();
  if (!can('campaign.manage')) return <Denied />;
  return (
    <>
      <PageHeader title="Recompensas" action={<Button disabled={!programs.data || !units.data} onClick={() => setEditing('new')}>Cadastrar recompensa</Button>}>O que o cliente ganha ao completar um cartão ou trocar pontos.</PageHeader>
      <div className="grid gap-4">
        <Failure error={error ?? programs.error ?? units.error ?? action.error} />
        {!data && !error && <Loading />}
        {data?.length === 0 && <p className="rounded-xl border-2 border-dashed border-line p-8 text-center text-muted">Nenhuma recompensa ainda. Comece com algo simples, como um serviço grátis.</p>}
        {data && data.length > 0 && (
          <ul className="divide-y divide-line rounded-xl bg-paper px-5 ring-1 ring-line">
            {data.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-4 py-4">
                {r.imageUrl && <img src={r.imageUrl} alt="" width={64} height={64} className="size-16 rounded-lg object-cover" />}
                <div className="max-w-prose flex-1">
                  <h2>{r.name} {r.status === 'inactive' && <Badge>Inativa</Badge>}</h2>
                  <p className="text-muted">{REWARD_KIND[r.kind]}{r.value ? `: ${r.kind === 'discount_fixed' ? formatCents(r.value) : formatPercent(r.value)}` : ''}</p>
                  {r.description && <p>{r.description}</p>}
                  {r.pointsCost !== null && <p className="font-medium">Troca por {formatPoints(r.pointsCost)}{r.stock !== null && `, ${r.stock} em estoque`}</p>}
                </div>
                <div className="flex flex-wrap gap-3">
                  <Button tone="secondary" onClick={() => setEditing(r)}>Editar</Button>
                  <Button tone="secondary" busy={action.busy} onClick={() => void action.run(async () => {
                    await api('PATCH', `/tenant/rewards/${r.id}/status`, { status: r.status === 'active' ? 'inactive' : 'active' });
                    reload();
                  })}>{r.status === 'active' ? 'Inativar' : 'Ativar'}</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Dialog title={editing === 'new' ? 'Cadastrar recompensa' : 'Editar recompensa'} open={editing !== null} onClose={() => { setEditing(null); reload(); }}>
        <RewardForm reward={editing === 'new' ? null : editing} programs={programs.data?.filter((p) => p.type === 'points') ?? []} units={units.data?.filter((u) => u.status === 'active') ?? []} onSaved={() => { setEditing(null); reload(); }} />
      </Dialog>
    </>
  );
}
