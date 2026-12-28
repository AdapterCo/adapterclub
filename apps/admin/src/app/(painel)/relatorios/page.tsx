'use client';
import { PageHeader, SelectField, TextField } from '@club/ui';
import { useState } from 'react';
import { Views } from '@/lib/fields';
import { Denied, useSession } from '@/lib/session';
import { Benefits } from './benefits';
import { Sends } from './sends';
import { Exports } from './exports';
import { Items } from './items';
import { Performance, Referrals, Retention } from './performance';

const localDay = (timeZone: string, daysAgo = 0) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(Date.now() - daysAgo * 86_400_000));
const VIEWS = { performance: 'Desempenho', items: 'Itens vendidos', retention: 'Retenção', benefits: 'Benefícios', referrals: 'Indicações', sends: 'Campanhas', exports: 'Exportar' };

export default function ReportsPage() {
  const { active, can } = useSession();
  const [view, setView] = useState<keyof typeof VIEWS>('performance');
  const [range, setRange] = useState({ from: localDay(active.timezone, 29), to: localDay(active.timezone) });
  const [unitId, setUnitId] = useState('');
  if (!can('report.read')) return <Denied />;
  const filter = { unitId, query: new URLSearchParams({ ...range, ...(unitId && { unitId }) }).toString() };
  return (
    <>
      <PageHeader title="Relatórios">Quem volta, quanto compra e quanto os benefícios custam.</PageHeader>
      <div className="grid gap-6 *:min-w-0">
        <Views label="Escolher relatório" views={VIEWS} value={view} onChange={setView} />
        <div className="grid gap-4 sm:grid-cols-3">
          {view !== 'retention' && <><TextField label="De" type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} />
          <TextField label="Até" type="date" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} /></>}
          <SelectField label="Unidade" value={unitId} onChange={(e) => setUnitId(e.target.value)}>
            <option value="">{active.allUnits ? 'Todas' : 'Todas as minhas'}</option>
            {active.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </SelectField>
        </div>
        {view === 'performance' && <Performance filter={filter} />}
        {view === 'items' && <Items filter={filter} />}
        {view === 'retention' && <Retention unitId={unitId} />}
        {view === 'benefits' && <Benefits filter={filter} />}
        {view === 'referrals' && <Referrals filter={filter} />}
        {view === 'sends' && <Sends filter={filter} />}
        {view === 'exports' && <Exports range={range} />}
      </div>
    </>
  );
}
