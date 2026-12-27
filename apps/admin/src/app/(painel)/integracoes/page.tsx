'use client';
import { PageHeader } from '@club/ui';
import { useState } from 'react';
import { Views } from '@/lib/fields';
import { Denied, useSession } from '@/lib/session';
import { Connections } from './connections';
import { Events } from './events';
import { Webhooks } from './webhooks';

const VIEWS = { connections: 'Conexões e chaves', events: 'Eventos recebidos', webhooks: 'Webhooks' };

export default function IntegrationsPage() {
  const { can } = useSession();
  const [view, setView] = useState<keyof typeof VIEWS>('connections');
  if (!can('integration.manage')) return <Denied />;
  return (
    <>
      <PageHeader title="Integrações">Opcionais. O Adapter Club funciona inteiro pelo painel; aqui você liga o PDV, a loja virtual ou outro sistema.</PageHeader>
      <div className="grid gap-6 *:min-w-0">
        <Views label="Partes de integrações" views={VIEWS} value={view} onChange={setView} />
        {view === 'connections' && <Connections />}
        {view === 'events' && <Events />}
        {view === 'webhooks' && <Webhooks />}
      </div>
    </>
  );
}
