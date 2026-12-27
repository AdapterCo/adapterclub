'use client';
import { type CustomerListItem, EVENT_LABEL, type EventStatus, formatCents, type IntegrationEventView, type Page } from '@club/contracts';
import { Badge, Button, Dialog, Failure, Loading, Panel, SelectField, TextField } from '@club/ui';
import { api, formatDateTime, useAction, useApi } from '@club/ui/client';
import Link from 'next/link';
import { useState } from 'react';
import { usePages } from '@/lib/pages';
import { useSession } from '@/lib/session';

const STATUS: Record<EventStatus, [string, 'ok' | 'warn' | 'danger' | 'neutral']> = { processed: ['Aceito', 'ok'], pending: ['Pendente', 'warn'], rejected: ['Recusado', 'danger'], dismissed: ['Descartado', 'neutral'] };

function LinkCustomer({ event, onDone }: { event: IntegrationEventView; onDone: () => void }) {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const { data, error } = useApi<Page<CustomerListItem>>(search ? `/tenant/customers?limit=10&q=${encodeURIComponent(search)}` : null);
  const action = useAction();
  return (
    <div className="grid gap-4">
      <p>{EVENT_LABEL[event.type]}{event.amountCents !== null && ` de ${formatCents(event.amountCents)}`}. {event.customerHint ? `A origem informou: ${event.customerHint}.` : 'A origem não informou o cliente.'}</p>
      <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); setSearch(q.trim()); }}>
        <TextField label="Nome ou telefone do cliente" value={q} onChange={(e) => setQ(e.target.value)} />
        <Button type="submit" tone="secondary" disabled={q.trim().length < 2}>Buscar cliente</Button>
      </form>
      <Failure error={error ?? action.error} />
      {data && !data.items.length && <p>Nenhum cliente encontrado. Se ele ainda não entrou no clube, faça o cadastro pelo link e volte aqui.</p>}
      <ul className="divide-y divide-line">{data?.items.map((c) => (
        <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-2"><span>{c.name}<span className="block text-sm text-muted">{c.phone}</span></span>
          <Button busy={action.busy} aria-label={`Aplicar a ${c.name}`} onClick={() => void action.run(async () => { await api('POST', `/tenant/integrations/events/${event.id}/reprocess`, { customerId: c.id }); onDone(); })}>Aplicar</Button></li>
      ))}</ul>
    </div>
  );
}

export function Events() {
  const { active, can } = useSession();
  const [status, setStatus] = useState('');
  const [test, setTest] = useState('false');
  const { items, error, more, next, reload } = usePages<IntegrationEventView>(`/tenant/integrations/events?test=${test}${status && `&status=${status}`}`);
  const [linking, setLinking] = useState<IntegrationEventView | null>(null);
  const [dismissing, setDismissing] = useState<IntegrationEventView | null>(null);
  const action = useAction();
  return (
    <Panel>
      <div className="mb-4 grid gap-4 sm:grid-cols-2">
        <SelectField label="Situação" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Todas</option><option value="pending">Pendentes</option><option value="rejected">Recusados</option><option value="processed">Aceitos</option><option value="dismissed">Descartados</option></SelectField>
        <SelectField label="Ambiente" value={test} onChange={(e) => setTest(e.target.value)}><option value="false">Eventos reais</option><option value="true">Testes, sem efeito</option></SelectField>
      </div>
      <Failure error={error ?? action.error} retry={reload} />
      {!items && !error && <Loading />}
      {items && !items.length && <p>Nenhum evento aqui.</p>}
      <ul className="divide-y divide-line">
        {items?.map((e) => (
          <li key={e.id} className="grid gap-2 py-4">
            <p className="flex flex-wrap items-center gap-2"><strong>{EVENT_LABEL[e.type]}{e.amountCents !== null && `, ${formatCents(e.amountCents)}`}</strong><Badge tone={STATUS[e.status][1]}>{STATUS[e.status][0]}</Badge></p>
            {e.reason && <p>{e.reason}</p>}
            <p className="text-sm break-words text-muted">{e.integration.name}, {formatDateTime(e.occurredAt, active.timezone)}. Referência {e.reference}. {e.customer ? <Link href={`/clientes/${e.customer.id}`}>{e.customer.name}</Link> : e.customerHint && `Cliente: ${e.customerHint}.`}</p>
            {e.actions.length > 0 && (
              <div className="flex flex-wrap gap-3">
                {can('loyalty.issue') && e.actions.includes('link') && <Button onClick={() => setLinking(e)}>Escolher cliente</Button>}
                {can('loyalty.issue') && e.actions.includes('reprocess') && <Button tone="secondary" busy={action.busy} onClick={() => void action.run(async () => { await api('POST', `/tenant/integrations/events/${e.id}/reprocess`, {}); reload(); })}>Tentar de novo</Button>}
                <Button tone="secondary" onClick={() => { action.clear(); setDismissing(e); }}>Descartar</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {next && <Button tone="secondary" className="mt-4" onClick={more}>Mostrar mais</Button>}
      <Dialog title="Escolher cliente" open={linking !== null} onClose={() => setLinking(null)}>{linking && <LinkCustomer event={linking} onDone={() => { setLinking(null); reload(); }} />}</Dialog>
      <Dialog title="Descartar evento" open={dismissing !== null} onClose={() => setDismissing(null)}>
        <form className="grid gap-4" noValidate onSubmit={(e) => { e.preventDefault(); const reason = new FormData(e.currentTarget).get('reason'); void action.run(async () => { await api('POST', `/tenant/integrations/events/${dismissing!.id}/dismiss`, { reason }); setDismissing(null); reload(); }); }}>
          <p>O evento fica no histórico, sem gerar benefício.</p>
          <TextField label="Motivo" name="reason" error={action.field('reason')} />
          <Failure error={action.error} />
          <Button type="submit" busy={action.busy}>Descartar evento</Button>
        </form>
      </Dialog>
    </Panel>
  );
}
