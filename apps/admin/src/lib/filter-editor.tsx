'use client';
import { formatCents, type Program, type SegmentCondition, type SegmentFilter, type Tag, type Unit } from '@club/contracts';
import { Button, Checkbox, SelectField, TextField } from '@club/ui';
import { formatPoints, HundredthsField } from '@club/ui/money';

export type FilterOptions = { units: Unit[]; tags: Tag[]; programs: Program[] };
type Field = SegmentCondition['field'];
type Of<F extends Field> = Extract<SegmentCondition, { field: F }>;

const FIELD: Record<Field, string> = {
  daysSinceActivity: 'Dias sem visita ou compra', frequency: 'Quantidade de visitas e compras', spentCents: 'Total gasto', averageTicketCents: 'Ticket médio', membershipDays: 'Dias desde o cadastro',
  birthdayInDays: 'Aniversário próximo', stampsToReward: 'Carimbos que faltam', balance: 'Saldo de pontos ou cashback', unit: 'Unidade frequentada', tag: 'Etiqueta', status: 'Situação', marketing: 'Aceita promoções',
};
const valuePrograms = (o: FilterOptions) => o.programs.filter((p) => p.type !== 'stamp');
const stampPrograms = (o: FilterOptions) => o.programs.filter((p) => p.type === 'stamp');

/** Condição inicial de cada campo. Nulo quando falta cadastro para usá-lo. */
function initial(field: Field, o: FilterOptions): SegmentCondition | null {
  switch (field) {
    case 'daysSinceActivity': return { field, op: 'gte', value: 60 };
    case 'membershipDays': return { field, op: 'lte', value: 30 };
    case 'frequency': return { field, op: 'gte', value: 2, withinDays: 90 };
    case 'spentCents': return { field, op: 'gte', value: 10_000, withinDays: 365 };
    case 'averageTicketCents': return { field, op: 'gte', value: 5_000, withinDays: null };
    case 'birthdayInDays': return { field, op: 'lte', value: 30 };
    case 'stampsToReward': { const [p] = stampPrograms(o); return p ? { field, op: 'lte', value: 2, programId: p.id } : null; }
    case 'balance': { const [p] = valuePrograms(o); return p ? { field, op: 'gte', value: 100, programId: p.id } : null; }
    case 'unit': { const [u] = o.units; return u ? { field, op: 'in', value: [u.id] } : null; }
    case 'tag': { const [t] = o.tags; return t ? { field, op: 'in', value: [t.id] } : null; }
    case 'status': return { field, op: 'is', value: 'active' };
    case 'marketing': return { field, op: 'is', value: true };
  }
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;
/** Condição em português, para listas e revisão. */
export function describeCondition(c: SegmentCondition, o: FilterOptions): string {
  const least = 'op' in c && c.op === 'gte' ? 'pelo menos' : 'até';
  const within = 'withinDays' in c ? (c.withinDays ? ` nos últimos ${c.withinDays} dias` : ' desde o início') : '';
  const names = (ids: string[], list: { id: string; name: string }[]) => ids.map((id) => list.find((x) => x.id === id)?.name ?? 'removida').join(' ou ');
  const program = 'programId' in c ? o.programs.find((p) => p.id === c.programId) : undefined;
  switch (c.field) {
    case 'daysSinceActivity': return `${least} ${plural(c.value, 'dia', 'dias')} sem visita ou compra`;
    case 'membershipDays': return `cadastro há ${least} ${plural(c.value, 'dia', 'dias')}`;
    case 'frequency': return `${least} ${plural(c.value, 'visita ou compra', 'visitas ou compras')}${within}`;
    case 'spentCents': return `gastou ${least} ${formatCents(c.value)}${within}`;
    case 'averageTicketCents': return `ticket médio de ${least} ${formatCents(c.value)}${within}`;
    case 'birthdayInDays': return c.value ? `faz aniversário em até ${plural(c.value, 'dia', 'dias')}` : 'faz aniversário hoje';
    case 'stampsToReward': return `falta no máximo ${plural(c.value, 'carimbo', 'carimbos')} em ${program?.name ?? 'programa removido'}`;
    case 'balance': return `saldo de ${least} ${program?.type === 'cashback' ? formatCents(c.value) : formatPoints(c.value)} em ${program?.name ?? 'programa removido'}`;
    case 'unit': return `${c.op === 'in' ? 'frequentou' : 'nunca frequentou'} ${names(c.value, o.units)}`;
    case 'tag': return `${c.op === 'in' ? 'tem' : 'não tem'} a etiqueta ${names(c.value, o.tags)}`;
    case 'status': return c.value === 'active' ? 'cadastro ativo' : 'cadastro inativo';
    case 'marketing': return c.value ? 'aceita promoções' : 'não aceita promoções';
  }
}
export const describeFilter = (f: SegmentFilter, o: FilterOptions) =>
  f.groups.map((g) => {
    const text = g.conditions.map((c) => describeCondition(c, o)).join(g.match === 'all' ? ' e ' : ' ou ');
    return f.groups.length > 1 && g.conditions.length > 1 ? `(${text})` : text;
  }).join(f.match === 'all' ? ' e ' : ' ou ');

const NumberField = ({ label, value, onChange, error }: { label: string; value: number; onChange: (n: number) => void; error: string | undefined }) => (
  <TextField label={label} type="number" min={0} value={Number.isNaN(value) ? '' : value} onChange={(e) => onChange(e.target.value === '' ? Number.NaN : Number(e.target.value))} error={error} />
);
const Compare = ({ c, onChange }: { c: { op: 'gte' | 'lte' }; onChange: (op: 'gte' | 'lte') => void }) => (
  <SelectField label="Comparação" value={c.op} onChange={(e) => onChange(e.target.value as 'gte' | 'lte')}><option value="gte">Pelo menos</option><option value="lte">No máximo</option></SelectField>
);
const Period = ({ value, onChange }: { value: number | null; onChange: (n: number | null) => void }) => (
  <SelectField label="Período" value={value ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
    {[30, 60, 90, 180, 365].concat(value && ![30, 60, 90, 180, 365].includes(value) ? [value] : []).map((d) => <option key={d} value={d}>Últimos {d} dias</option>)}<option value="">Desde o início</option>
  </SelectField>
);
function Many({ c, items, onChange, yes, no, error }: { c: Of<'unit'> | Of<'tag'>; items: { id: string; name: string }[]; onChange: (c: SegmentCondition) => void; yes: string; no: string; error: string | undefined }) {
  return (
    <>
      <SelectField label="Comparação" value={c.op} onChange={(e) => onChange({ ...c, op: e.target.value as 'in' | 'notIn' })}><option value="in">{yes}</option><option value="notIn">{no}</option></SelectField>
      <fieldset className="sm:col-span-2">
        <legend className="font-medium">Quais</legend>
        <div className="flex flex-wrap gap-x-6">
          {items.map((i) => <Checkbox key={i.id} label={i.name} checked={c.value.includes(i.id)} onChange={(e) => onChange({ ...c, value: e.target.checked ? [...c.value, i.id] : c.value.filter((id) => id !== i.id) })} />)}
        </div>
        {(error || !c.value.length) && <p className="text-sm font-medium text-danger">{error ?? 'Escolha ao menos uma opção'}</p>}
      </fieldset>
    </>
  );
}

function ConditionFields({ c, options, onChange, error }: { c: SegmentCondition; options: FilterOptions; onChange: (c: SegmentCondition) => void; error: string | undefined }) {
  switch (c.field) {
    case 'daysSinceActivity': case 'membershipDays':
      return <><Compare c={c} onChange={(op) => onChange({ ...c, op })} /><NumberField label="Dias" value={c.value} onChange={(value) => onChange({ ...c, value })} error={error} /></>;
    case 'birthdayInDays': return <NumberField label="Nos próximos dias" value={c.value} onChange={(value) => onChange({ ...c, value })} error={error} />;
    case 'frequency':
      return <><Compare c={c} onChange={(op) => onChange({ ...c, op })} /><NumberField label="Quantidade" value={c.value} onChange={(value) => onChange({ ...c, value })} error={error} /><Period value={c.withinDays} onChange={(withinDays) => onChange({ ...c, withinDays })} /></>;
    case 'spentCents': case 'averageTicketCents':
      return <><Compare c={c} onChange={(op) => onChange({ ...c, op })} /><HundredthsField label="Valor, em reais" value={c.value} onChange={(v) => onChange({ ...c, value: v ?? Number.NaN })} error={error} /><Period value={c.withinDays} onChange={(withinDays) => onChange({ ...c, withinDays })} /></>;
    case 'stampsToReward': case 'balance': {
      const programs = c.field === 'balance' ? valuePrograms(options) : stampPrograms(options);
      const cashback = programs.find((p) => p.id === c.programId)?.type === 'cashback';
      return (
        <>
          <SelectField label="Programa" value={c.programId} onChange={(e) => onChange({ ...c, programId: e.target.value })}>{programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</SelectField>
          {c.field === 'balance' && <Compare c={c} onChange={(op) => onChange({ ...c, op })} />}
          {cashback ? <HundredthsField label="Valor, em reais" value={c.value} onChange={(v) => onChange({ ...c, value: v ?? Number.NaN })} error={error} />
            : <NumberField label={c.field === 'balance' ? 'Pontos' : 'No máximo'} value={c.value} onChange={(value) => onChange({ ...c, value })} error={error} />}
        </>
      );
    }
    case 'unit': return <Many c={c} items={options.units} onChange={onChange} yes="Frequentou" no="Nunca frequentou" error={error} />;
    case 'tag': return <Many c={c} items={options.tags} onChange={onChange} yes="Tem" no="Não tem" error={error} />;
    case 'status': return <SelectField label="Situação" value={c.value} onChange={(e) => onChange({ ...c, value: e.target.value as 'active' })}><option value="active">Ativo</option><option value="inactive">Inativo</option></SelectField>;
    case 'marketing': return <SelectField label="Resposta" value={String(c.value)} onChange={(e) => onChange({ ...c, value: e.target.value === 'true' })}><option value="true">Sim</option><option value="false">Não</option></SelectField>;
  }
}

/** Grupos de condições com "todas" ou "qualquer uma". O servidor valida e compila; aqui só se monta o filtro. */
export function FilterEditor({ value, onChange, options, error, withTags = true }: {
  value: SegmentFilter; onChange: (f: SegmentFilter) => void; options: FilterOptions; error: (name: string) => string | undefined; withTags?: boolean;
}) {
  const fields = (Object.keys(FIELD) as Field[]).filter((f) => initial(f, options) && (withTags || f !== 'tag'));
  const setGroup = (g: number, patch: Partial<SegmentFilter['groups'][number]>) => onChange({ ...value, groups: value.groups.map((x, i) => (i === g ? { ...x, ...patch } : x)) });
  const fresh = (): SegmentCondition => ({ field: 'daysSinceActivity', op: 'gte', value: 60 });
  return (
    <div className="grid gap-4">
      {value.groups.length > 1 && (
        <SelectField label="Entre os grupos" value={value.match} onChange={(e) => onChange({ ...value, match: e.target.value as 'all' })}>
          <option value="all">O cliente atende a todos os grupos</option><option value="any">O cliente atende a qualquer grupo</option>
        </SelectField>
      )}
      {value.groups.map((group, g) => (
        <fieldset key={g} className="min-w-0 rounded-xl p-4 ring-1 ring-line">
          <legend className="px-1 font-display font-semibold">{value.groups.length > 1 ? `Grupo ${g + 1}` : 'Condições'}</legend>
          <div className="grid gap-4">
            {group.conditions.length > 1 && (
              <SelectField label="Entre as condições" value={group.match} onChange={(e) => setGroup(g, { match: e.target.value as 'all' })}>
                <option value="all">Todas precisam valer</option><option value="any">Basta uma valer</option>
              </SelectField>
            )}
            {group.conditions.map((c, i) => {
              const set = (next: SegmentCondition) => setGroup(g, { conditions: group.conditions.map((x, n) => (n === i ? next : x)) });
              const prefix = `filter.groups.${g}.conditions.${i}`;
              return (
                <div key={i} className="grid gap-4 border-t border-line pt-4 first:border-0 first:pt-0 sm:grid-cols-2">
                  <SelectField label="Condição" value={c.field} onChange={(e) => set(initial(e.target.value as Field, options)!)}>{fields.map((f) => <option key={f} value={f}>{FIELD[f]}</option>)}</SelectField>
                  <ConditionFields c={c} options={options} onChange={set} error={error(`${prefix}.value`) ?? error(`${prefix}.programId`)} />
                  {(group.conditions.length > 1 || value.groups.length > 1) && (
                    <Button tone="secondary" className="self-end justify-self-start" aria-label={`Remover condição ${FIELD[c.field]}`}
                      onClick={() => (group.conditions.length > 1 ? setGroup(g, { conditions: group.conditions.filter((_, n) => n !== i) }) : onChange({ ...value, groups: value.groups.filter((_, n) => n !== g) }))}>Remover</Button>
                  )}
                </div>
              );
            })}
            {group.conditions.length < 10 && <Button tone="secondary" className="justify-self-start" onClick={() => setGroup(g, { conditions: [...group.conditions, fresh()] })}>Adicionar condição</Button>}
          </div>
        </fieldset>
      ))}
      {value.groups.length < 5 && <Button tone="secondary" className="justify-self-start" onClick={() => onChange({ ...value, groups: [...value.groups, { match: 'all', conditions: [fresh()] }] })}>Adicionar grupo</Button>}
    </div>
  );
}
