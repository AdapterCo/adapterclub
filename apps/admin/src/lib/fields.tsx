'use client';
import type { Unit, UnitScope } from '@club/contracts';
import { Checkbox } from '@club/ui';

/** Todas as unidades ou uma lista. Com uma unidade só, não há escolha a fazer. */
export function UnitPicker({ label, value, units, onChange, error }: { label: string; value: UnitScope; units: Unit[]; onChange: (v: UnitScope) => void; error?: string | undefined }) {
  if (units.length < 2 && value === 'all') return null;
  return (
    <fieldset>
      <legend className="font-medium">{label}</legend>
      <Checkbox label="Todas, inclusive as que forem criadas depois" checked={value === 'all'} onChange={(e) => onChange(e.target.checked ? 'all' : units.map((u) => u.id))} />
      {value !== 'all' && units.map((u) => (
        <Checkbox key={u.id} label={u.name} checked={value.includes(u.id)} onChange={(e) => onChange(e.target.checked ? [...value, u.id] : value.filter((id) => id !== u.id))} />
      ))}
      {error && <p className="text-sm font-medium text-danger">{error}</p>}
    </fieldset>
  );
}

/** Alterna entre partes da mesma tela. */
export const Views = <K extends string>({ label, views, value, onChange }: { label: string; views: Record<K, string>; value: K; onChange: (v: K) => void }) => (
  <div className="flex flex-wrap gap-x-6 border-line sm:border-b" role="group" aria-label={label}>
    {(Object.keys(views) as K[]).map((v) => (
      <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)} className={`-mb-px min-h-11 border-b-3 font-semibold ${value === v ? 'border-pad text-pad' : 'border-transparent text-muted hover:text-ink'}`}>{views[v]}</button>
    ))}
  </div>
);
