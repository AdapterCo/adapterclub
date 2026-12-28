'use client';
import { type Program, SEGMENT_TEMPLATES, type Segment, type SegmentFilter, segmentInput, type SegmentPreview, type Tag, tagInput, type Unit } from '@club/contracts';
import { Badge, Button, buttonClass, Checkbox, Failure, Loading, Notice, PageHeader, Panel, TextField } from '@club/ui';
import { api, formatDate, useAction, useApi } from '@club/ui/client';
import Link from 'next/link';
import { useState } from 'react';
import { describeFilter, FilterEditor, type FilterOptions } from '@/lib/filter-editor';
import { Denied, useSession } from '@/lib/session';

const people = (n: number) => `${n.toLocaleString('pt-BR')} ${n === 1 ? 'cliente' : 'clientes'}`;
const BLANK = SEGMENT_TEMPLATES[0]!.filter;

function Preview({ data }: { data: SegmentPreview }) {
  const { active } = useSession();
  return (
    <div role="status">
      <p><strong className="font-display text-2xl">{people(data.count)}</strong> de {data.total.toLocaleString('pt-BR')}, agora.</p>
      {data.sample.length > 0 && <ul className="mt-3">{data.sample.map((c) => (
        <li key={c.id} className="flex flex-wrap justify-between gap-2 border-t border-line py-2"><Link href={`/clientes/${c.id}`}>{c.name}</Link><span className="text-sm text-muted">{c.lastActivityAt ? `Última atividade em ${formatDate(c.lastActivityAt, active.timezone)}` : 'Sem atividade'}</span></li>
      ))}</ul>}
      {data.count > data.sample.length && <p className="mt-2 text-sm text-muted">Mostrando os {data.sample.length} mais recentes.</p>}
    </div>
  );
}

function SegmentEditor({ segment, options, onClose }: { segment: Pick<Segment, 'name' | 'description' | 'filter'> & { id?: string }; options: FilterOptions; onClose: (changed: boolean) => void }) {
  const [f, setF] = useState({ name: segment.name, description: segment.description });
  const [filter, setFilter] = useState<SegmentFilter>(segment.filter);
  const [preview, setPreview] = useState<{ filter: SegmentFilter; data: SegmentPreview } | null>(null);
  const action = useAction();
  const test = useAction();
  const body = { ...f, filter };
  const valid = segmentInput.shape.filter.safeParse(filter).success;
  return (
    <div className="grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <Panel title={segment.id ? `Editar ${segment.name}` : 'Novo segmento'}>
        <form className="grid gap-5" noValidate onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => { await (segment.id ? api('PATCH', `/tenant/segments/${segment.id}`, body) : api('POST', '/tenant/segments', body)); onClose(true); });
        }}>
          <TextField label="Nome" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={action.field('name')} />
          <TextField label="Descrição (opcional)" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} error={action.field('description')} />
          <FilterEditor value={filter} onChange={setFilter} options={options} error={(n) => action.field(n) ?? test.field(n)} />
          <Failure error={action.error} />
          <div className="flex flex-wrap gap-3">
            <Button type="submit" busy={action.busy} disabled={!valid || f.name.trim().length < 2}>Salvar segmento</Button>
            <Button tone="secondary" disabled={action.busy} onClick={() => onClose(false)}>Voltar</Button>
          </div>
        </form>
      </Panel>
      <div className="grid gap-4 lg:sticky lg:top-8">
        <h2>Quem entra</h2>
        {valid ? <p className="first-letter:uppercase">{describeFilter(filter, options)}.</p> : <Notice tone="warn">Revise as condições para ver quem entra.</Notice>}
        <Button tone="secondary" busy={test.busy} disabled={!valid} onClick={() => void test.run(async () => setPreview({ filter, data: await api('POST', '/tenant/segments/preview', { filter }) }))}>Ver quem entra</Button>
        <Failure error={test.error} />
        {preview && preview.filter === filter && <Preview data={preview.data} />}
      </div>
    </div>
  );
}

function TagEditor({ tag, options, onClose }: { tag: Tag | null; options: FilterOptions; onClose: (changed: boolean) => void }) {
  const [name, setName] = useState(tag?.name ?? '');
  const [rule, setRule] = useState<SegmentFilter | null>(tag?.rule ?? null);
  const action = useAction();
  const body = { name, rule };
  return (
    <Panel title={tag ? `Editar ${tag.name}` : 'Nova etiqueta'}>
      <form className="grid max-w-2xl gap-5" noValidate onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => { await (tag ? api('PATCH', `/tenant/tags/${tag.id}`, body) : api('POST', '/tenant/tags', body)); onClose(true); });
      }}>
        <TextField label="Nome da etiqueta" value={name} onChange={(e) => setName(e.target.value)} error={action.field('name')} />
        {!tag && <Checkbox label="Etiqueta automática" checked={rule !== null} onChange={(e) => setRule(e.target.checked ? BLANK : null)} hint="Entra e sai sozinha conforme a regra. Sem marcar, a equipe coloca pelo perfil do cliente." />}
        {rule && <FilterEditor value={rule} onChange={setRule} options={options} withTags={false} error={(n) => action.field(n) ?? action.field(n.replace('filter', 'rule'))} />}
        <Failure error={action.error} />
        <div className="flex flex-wrap gap-3">
          <Button type="submit" busy={action.busy} disabled={!tagInput.safeParse(body).success}>Salvar etiqueta</Button>
          <Button tone="secondary" disabled={action.busy} onClick={() => onClose(false)}>Voltar</Button>
        </div>
      </form>
    </Panel>
  );
}

function SegmentRow({ s, options, onEdit, onChange }: { s: Segment; options: FilterOptions; onEdit: () => void; onChange: () => void }) {
  const { can } = useSession();
  const [preview, setPreview] = useState<SegmentPreview | null>(null);
  const action = useAction();
  const on = s.status === 'active';
  return (
    <Panel title={s.name} action={on ? undefined : <Badge>Arquivado</Badge>}>
      {s.description && <p>{s.description}</p>}
      <p className="text-muted first-letter:uppercase">{describeFilter(s.filter, options)}.</p>
      {preview && <div className="mt-4"><Preview data={preview} /></div>}
      <div className="mt-4 grid gap-3">
        <Failure error={action.error} />
        <div className="flex flex-wrap gap-3">
          <Button tone="secondary" busy={action.busy} onClick={() => void action.run(async () => setPreview(await api('POST', `/tenant/segments/${s.id}/preview`)))}>Contar agora</Button>
          <Link href={`/clientes?segmentId=${s.id}`} className={buttonClass('secondary')}>Ver clientes</Link>
          {can('campaign.manage') && on && <Button tone="secondary" onClick={onEdit}>Editar</Button>}
          {can('campaign.manage') && <Button tone="secondary" busy={action.busy} onClick={() => void action.run(async () => { await api('PATCH', `/tenant/segments/${s.id}/status`, { status: on ? 'inactive' : 'active' }); onChange(); })}>{on ? 'Arquivar' : 'Reativar'}</Button>}
        </div>
      </div>
    </Panel>
  );
}

type Editing = { segment: Pick<Segment, 'name' | 'description' | 'filter'> & { id?: string } } | { tag: Tag | null } | null;
export default function SegmentsPage() {
  const { can } = useSession();
  const read = can('customer.read');
  const segments = useApi<Segment[]>(read ? '/tenant/segments' : null);
  const tags = useApi<Tag[]>(read ? '/tenant/tags' : null);
  const units = useApi<Unit[]>('/tenant/units');
  const programs = useApi<Program[]>('/tenant/programs');
  const [editing, setEditing] = useState<Editing>(null);
  const action = useAction();
  if (!read) return <Denied />;
  const error = segments.error ?? tags.error ?? units.error ?? programs.error;
  if (error) return <Failure error={error} />;
  if (!segments.data || !tags.data || !units.data || !programs.data) return <Loading />;
  const all = { units: units.data, tags: tags.data, programs: programs.data };
  const options = { units: units.data, tags: tags.data.filter((t) => t.status === 'active'), programs: programs.data };
  const close = (changed: boolean) => { setEditing(null); if (changed) { segments.reload(); tags.reload(); } };
  if (editing && 'segment' in editing) return <SegmentEditor segment={editing.segment} options={options} onClose={close} />;
  if (editing) return <TagEditor tag={editing.tag} options={options} onClose={close} />;
  const manage = can('campaign.manage');
  return (
    <>
      <PageHeader title="Segmentos" action={manage && <Button onClick={() => setEditing({ segment: { name: '', description: '', filter: BLANK } })}>Criar segmento</Button>}>
        Grupos de clientes que se atualizam sozinhos. Use em cupons exclusivos, na lista de clientes e em exportações.
      </PageHeader>
      <div className="grid gap-4">
        {segments.data.map((s) => <SegmentRow key={s.id} s={s} options={all} onEdit={() => setEditing({ segment: s })} onChange={segments.reload} />)}
        {manage && (
          <Panel title="Comece por um modelo">
            <p className="text-muted">Os números são um ponto de partida. Ajuste ao ritmo do seu negócio antes de salvar.</p>
            <ul className="mt-3">
              {SEGMENT_TEMPLATES.map((t) => (
                <li key={t.name} className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-3">
                  <span className="min-w-0 flex-1 basis-60"><strong>{t.name}</strong><span className="block text-sm text-muted first-letter:uppercase">{describeFilter(t.filter, all)}</span></span>
                  <Button tone="secondary" aria-label={`Usar modelo ${t.name}`} onClick={() => setEditing({ segment: t })}>Usar modelo</Button>
                </li>
              ))}
            </ul>
          </Panel>
        )}
        <Panel title="Etiquetas" action={manage && <Button tone="secondary" onClick={() => setEditing({ tag: null })}>Criar etiqueta</Button>}>
          <Failure error={action.error} />
          {!tags.data.length && <p className="text-muted">Nenhuma etiqueta ainda. Crie uma manual, como "Prefere sábado", ou uma automática.</p>}
          <ul>
            {tags.data.map((t) => {
              const on = t.status === 'active';
              return (
                <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-3">
                  <span className="min-w-0 flex-1 basis-60"><strong>{t.name}</strong> {!on && <Badge>Arquivada</Badge>}<span className="block text-sm text-muted">{people(t.customers)}. {t.rule ? `Automática: ${describeFilter(t.rule, all)}` : 'Manual'}</span></span>
                  {manage && (
                    <span className="flex flex-wrap gap-3">
                      {on && <Button tone="secondary" aria-label={`Editar etiqueta ${t.name}`} onClick={() => setEditing({ tag: t })}>Editar</Button>}
                      <Button tone="secondary" busy={action.busy} aria-label={`${on ? 'Arquivar' : 'Reativar'} etiqueta ${t.name}`} onClick={() => void action.run(async () => { await api('PATCH', `/tenant/tags/${t.id}/status`, { status: on ? 'inactive' : 'active' }); tags.reload(); })}>{on ? 'Arquivar' : 'Reativar'}</Button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </Panel>
      </div>
    </>
  );
}
