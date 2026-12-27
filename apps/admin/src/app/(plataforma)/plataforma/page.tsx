'use client';
import { type PlatformSummary, type PlatformTenant, SUBSCRIPTION_LABEL, SUBSCRIPTION_STATUS } from '@club/contracts';
import { Badge, Button, Failure, Loading, PageHeader, Panel, SelectField, TextField } from '@club/ui';
import { formatDate, useApi } from '@club/ui/client';
import Link from 'next/link';
import { useState } from 'react';
import { usePages } from '@/lib/pages';
import { SUBSCRIPTION_TONE } from '@/lib/plans';
import { plural, TENANT_STATUS } from '@/lib/tenants';

export default function TenantsPage() {
  const summary = useApi<PlatformSummary>('/platform/summary');
  const [filter, setFilter] = useState({ q: '', status: '', subscription: '' });
  const [name, setName] = useState('');
  const query = new URLSearchParams(Object.entries(filter).filter(([, v]) => v)).toString();
  const { items, error, next, more, reload } = usePages<PlatformTenant>(`/platform/tenants?${query}`);
  const s = summary.data;
  return (
    <>
      <PageHeader title="Empresas">Situação, plano e volume. Dados de clientes não aparecem aqui.</PageHeader>
      <div className="grid gap-6 *:min-w-0">
        <Failure error={summary.error} retry={summary.reload} />
        {s && <Panel title="Toda a plataforma"><p>{plural((s.tenants.active ?? 0) + (s.tenants.trial ?? 0), 'empresa', 'empresas')} em operação, {plural(s.tenants.suspended ?? 0, 'suspensa', 'suspensas')}. {plural(s.customers, 'cliente', 'clientes')}. Nos últimos 30 dias, {plural(s.visits30, 'visita', 'visitas')} e {plural(s.purchases30, 'compra', 'compras')}.</p></Panel>}
        <Panel>
          <form className="mb-4 grid items-end gap-4 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(e) => { e.preventDefault(); setFilter({ ...filter, q: name.trim() }); }}>
            <TextField label="Nome da empresa" value={name} onChange={(e) => setName(e.target.value)} />
            <SelectField label="Situação" value={filter.status} onChange={(e) => setFilter({ ...filter, status: e.target.value })}><option value="">Todas</option>{Object.entries(TENANT_STATUS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</SelectField>
            <SelectField label="Assinatura" value={filter.subscription} onChange={(e) => setFilter({ ...filter, subscription: e.target.value })}><option value="">Todas</option>{SUBSCRIPTION_STATUS.map((v) => <option key={v} value={v}>{SUBSCRIPTION_LABEL[v]}</option>)}</SelectField>
            <Button type="submit" tone="secondary">Buscar empresa</Button>
          </form>
          <Failure error={error} retry={reload} />
          {!items && !error && <Loading />}
          {items && !items.length && <p>Nenhuma empresa com estes filtros.</p>}
          <ul className="divide-y divide-line">
            {items?.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <span><Link href={`/plataforma/empresas/${t.id}`} className="font-semibold">{t.name}</Link><span className="block text-sm text-muted">{t.plan.name}. {plural(t.counts.customers, 'cliente', 'clientes')}, {plural(t.counts.units, 'unidade', 'unidades')}, {plural(t.counts.memberships, 'pessoa', 'pessoas')} na equipe. Desde {formatDate(t.createdAt)}.</span></span>
                <span className="flex flex-wrap gap-2"><Badge tone={TENANT_STATUS[t.status]?.[1]}>{TENANT_STATUS[t.status]?.[0] ?? t.status}</Badge><Badge tone={SUBSCRIPTION_TONE[t.subscription]}>Assinatura {SUBSCRIPTION_LABEL[t.subscription].toLowerCase()}</Badge></span>
              </li>
            ))}
          </ul>
          {next && <Button tone="secondary" className="mt-4" onClick={more}>Mostrar mais</Button>}
        </Panel>
      </div>
    </>
  );
}
