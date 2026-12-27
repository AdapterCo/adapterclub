'use client';
import type { CommunicationItem } from '@club/contracts';
import { Failure, Loading, Panel } from '@club/ui';
import { formatDateTime, useApi } from '@club/ui/client';
import { MessageBadge } from '@/lib/messaging';
import { useSession } from '@/lib/session';

export function Messages({ id }: { id: string }) {
  const { active } = useSession();
  const { data, error, reload } = useApi<{ marketing: boolean; operational: boolean; items: CommunicationItem[] }>(`/tenant/customers/${id}/messages`);
  if (error) return <Failure error={error} retry={reload} />;
  if (!data) return <Loading />;
  return (
    <Panel title="Mensagens por WhatsApp">
      <p>{data.marketing ? 'Aceita promoções' : 'Não aceita promoções'} e {data.operational ? 'recebe avisos sobre benefícios' : 'desligou os avisos sobre benefícios'}. Só o cliente muda isso, no cartão ou respondendo SAIR.</p>
      {!data.items.length && <p className="mt-3 text-muted">Nenhuma mensagem para este cliente.</p>}
      <ul className="mt-3">
        {data.items.map((m) => (
          <li key={m.id} className="grid gap-1 border-t border-line py-3">
            <span className="flex flex-wrap items-center justify-between gap-2"><strong>{m.source}</strong><MessageBadge status={m.status} reason={m.reason} /></span>
            <span className="whitespace-pre-line break-words">{m.text}</span>
            <span className="text-sm text-muted">{m.sentAt ? `Enviada em ${formatDateTime(m.sentAt, active.timezone)}` : `Criada em ${formatDateTime(m.createdAt, active.timezone)}`}{m.readAt && `, lida em ${formatDateTime(m.readAt, active.timezone)}`}</span>
          </li>
        ))}
      </ul>
      {data.items.length === 100 && <p className="mt-2 text-sm text-muted">Mostrando as 100 mais recentes.</p>}
    </Panel>
  );
}
