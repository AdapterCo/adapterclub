'use client';
import type { TenantAuditEntry } from '@club/contracts';
import { Button, Failure, Loading, PageHeader, Panel } from '@club/ui';
import { formatDateTime } from '@club/ui/client';
import Link from 'next/link';
import { ACTOR, auditAction, auditDetail } from '@/lib/audit';
import { usePages } from '@/lib/pages';
import { Denied, useSession } from '@/lib/session';

export default function AuditPage() {
  const { can } = useSession();
  return can('audit.read') ? <Log /> : <Denied />;
}

function Log() {
  const { items, error, next, more, reload } = usePages<TenantAuditEntry>('/tenant/audit');
  return (
    <>
      <PageHeader title="Auditoria">Quem fez o quê na empresa. Os registros não podem ser alterados nem apagados.</PageHeader>
      <Panel>
        <Failure error={error} retry={reload} />
        {!items && !error && <Loading />}
        {items && !items.length && <p>Nenhum registro.</p>}
        <ul className="divide-y divide-line">{items?.map((a) => {
          const detail = auditDetail(a.data);
          return (
            <li key={a.id} className="py-3">
              <strong className="break-words">{auditAction(a.action)}</strong>
              <span className="block text-sm break-words text-muted">{a.actorName ?? ACTOR[a.actorType] ?? a.actorType}, {formatDateTime(a.at)}. {a.resource === 'tenant_customers' && a.resourceId && <Link href={`/clientes/${a.resourceId}`}>Ver cliente</Link>} {detail}</span>
            </li>
          );
        })}</ul>
        {next && <Button tone="secondary" className="mt-4" onClick={more}>Mostrar mais</Button>}
      </Panel>
    </>
  );
}
