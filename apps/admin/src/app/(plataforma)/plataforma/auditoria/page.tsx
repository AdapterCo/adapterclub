'use client';
import type { AuditEntry } from '@club/contracts';
import { Button, Failure, Loading, PageHeader, Panel } from '@club/ui';
import { formatDateTime } from '@club/ui/client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { ACTOR, auditAction, auditDetail } from '@/lib/audit';
import { usePages } from '@/lib/pages';

function Log() {
  const tenantId = useSearchParams().get('empresa');
  const { items, error, next, more, reload } = usePages<AuditEntry>(`/platform/audit${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ''}`);
  return (
    <>
      <PageHeader title="Auditoria">{tenantId ? <>Registros de uma empresa. Detalhes que podem citar clientes não aparecem. <Link href="/plataforma/auditoria">Ver só a administração</Link></> : 'O que a administração fez. Os registros não podem ser alterados.'}</PageHeader>
      <Panel>
        <Failure error={error} retry={reload} />
        {!items && !error && <Loading />}
        {items && !items.length && <p>Nenhum registro.</p>}
        <ul className="divide-y divide-line">{items?.map((a) => {
          const detail = auditDetail(a.data);
          return <li key={a.id} className="py-3"><strong className="break-words">{auditAction(a.action)}</strong><span className="block text-sm break-words text-muted">{ACTOR[a.actorType] ?? a.actorType}, {formatDateTime(a.at)}. {a.tenant && <Link href={`/plataforma/empresas/${a.tenant.id}`}>{a.tenant.name}</Link>} {detail}</span></li>;
        })}</ul>
        {next && <Button tone="secondary" className="mt-4" onClick={more}>Mostrar mais</Button>}
      </Panel>
    </>
  );
}
export default function AuditPage() {
  return <Suspense fallback={<Loading />}><Log /></Suspense>;
}
