'use client';
import type { CustomerListItem, Page, Program, Segment, Tag } from '@club/contracts';
import { Badge, Button, Failure, Loading, PageHeader, Panel, ScrollArea, SelectField, TextField } from '@club/ui';
import { api, formatDate, useAction, useApi } from '@club/ui/client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Denied, useSession } from '@/lib/session';

function Results({ filter }: { filter: string }) {
  const { active } = useSession();
  const first = useApi<Page<CustomerListItem>>(`/tenant/customers?${filter}`);
  const [more, setMore] = useState<CustomerListItem[]>([]);
  const [next, setNext] = useState<string | null | undefined>(undefined);
  const action = useAction();
  const cursor = next === undefined ? first.data?.nextCursor : next;
  if (first.error) return <Failure error={first.error} retry={first.reload} />;
  if (!first.data) return <Loading />;
  const items = [...first.data.items, ...more];
  if (!items.length) return <p className="py-6 text-muted">{filter ? 'Nenhum cliente com estes filtros.' : <>Ninguém entrou no clube ainda. <Link href="/captacao">Divulgue o QR Code</Link> para receber os primeiros clientes.</>}</p>;
  return (
    <>
      <ScrollArea label="Lista de clientes">
        <table className="w-full min-w-xl text-left">
          <thead><tr className="border-b-2 border-line"><th scope="col" className="py-2">Nome</th><th scope="col">Telefone</th><th scope="col">Entrou em</th><th scope="col">Última atividade</th></tr></thead>
          <tbody>
            {items.map((c) => (
              <tr key={c.id} className="border-b border-line">
                <td className="py-3"><Link href={`/clientes/${c.id}`}>{c.name}</Link> {c.status !== 'active' && <Badge>Inativo</Badge>} {c.tags.map((t) => <Badge key={t.id}>{t.name}</Badge>)}</td>
                <td>{c.phone}{!c.confirmed && <span className="block text-sm text-muted">Não confirmado</span>}</td><td>{formatDate(c.joinedAt, active.timezone)}</td>
                <td>{c.lastActivityAt ? formatDate(c.lastActivityAt, active.timezone) : 'Nenhuma'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollArea>
      <div className="mt-4 grid justify-items-start gap-3">
        <Failure error={action.error} />
        {cursor && <Button tone="secondary" busy={action.busy} onClick={() => void action.run(async () => {
          const page = await api<Page<CustomerListItem>>('GET', `/tenant/customers?${filter}&cursor=${cursor}`);
          setMore([...more, ...page.items]);
          setNext(page.nextCursor);
        })}>Mostrar mais</Button>}
      </div>
    </>
  );
}

/** "active:30" e "inactive:60" viram os filtros da API. */
function toQuery(form: FormData) {
  const q = new URLSearchParams([...form].filter(([, v]) => v) as [string, string][]);
  const [kind, days] = (q.get('activity') ?? '').split(':');
  q.delete('activity');
  if (days) q.set(kind === 'active' ? 'activeWithin' : 'inactiveFor', days);
  return q.toString();
}

function Customers() {
  const { active, can } = useSession();
  const segmentId = useSearchParams().get('segmentId') ?? '';
  const [filter, setFilter] = useState(segmentId && `segmentId=${encodeURIComponent(segmentId)}`);
  const read = can('customer.read');
  const tags = useApi<Tag[]>(read ? '/tenant/tags' : null);
  const segments = useApi<Segment[]>(read ? '/tenant/segments' : null);
  const programs = useApi<Program[]>(read ? '/tenant/programs' : null);
  if (!can('customer.read')) return <Denied />;
  return (
    <>
      <PageHeader title="Clientes" />
      <Panel>
        <form className="mb-5 grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(e) => { e.preventDefault(); setFilter(toQuery(new FormData(e.currentTarget))); }}>
          <TextField label={can('customer.manage') ? 'Nome ou telefone' : 'Nome ou final do telefone'} name="q" type="search" />
          <SelectField label="Situação" name="status"><option value="">Todas</option><option value="active">Ativos</option><option value="inactive">Inativos</option></SelectField>
          <SelectField label="Atividade" name="activity"><option value="">Qualquer</option><option value="active:30">Vieram nos últimos 30 dias</option><option value="active:90">Vieram nos últimos 90 dias</option><option value="inactive:30">Sem vir há 30 dias ou mais</option><option value="inactive:60">Sem vir há 60 dias ou mais</option><option value="inactive:90">Sem vir há 90 dias ou mais</option></SelectField>
          <SelectField label="Promoções" name="marketing"><option value="">Qualquer</option><option value="yes">Aceita receber</option><option value="no">Não aceita</option></SelectField>
          {active.units.length > 1 && <SelectField label="Unidade frequentada" name="unitId"><option value="">Todas</option>{active.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</SelectField>}
          {tags.data && tags.data.length > 0 && <SelectField label="Etiqueta" name="tagId"><option value="">Qualquer</option>{tags.data.filter((t) => t.status === 'active').map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</SelectField>}
          {segments.data && segments.data.length > 0 && <SelectField label="Segmento" name="segmentId" defaultValue={segmentId}><option value="">Qualquer</option>{segments.data.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</SelectField>}
          {programs.data?.some((p) => p.type !== 'stamp') && <SelectField label="Com saldo em" name="balanceProgramId"><option value="">Qualquer</option>{programs.data.filter((p) => p.type !== 'stamp').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</SelectField>}
          <Button type="submit" tone="secondary">Filtrar</Button>
        </form>
        <Results key={filter} filter={filter} />
      </Panel>
    </>
  );
}

export default function CustomersPage() {
  return <Suspense><Customers /></Suspense>;
}
