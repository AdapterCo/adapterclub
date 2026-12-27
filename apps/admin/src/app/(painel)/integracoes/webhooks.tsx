'use client';
import { EVENT_LABEL, type IntegrationEventType, type NewWebhookSecret, WEBHOOK_EVENTS, type WebhookDelivery, type WebhookEndpoint } from '@club/contracts';
import { Badge, Button, Checkbox, Dialog, Failure, Loading, Notice, Panel, TextField } from '@club/ui';
import { api, formatDateTime, useAction, useApi } from '@club/ui/client';
import { useEffect, useState } from 'react';
import { usePages } from '@/lib/pages';
import { useSession } from '@/lib/session';
import { Secret } from './secret';

const STATUS: Record<WebhookDelivery['status'], [string, 'ok' | 'warn' | 'danger' | 'neutral']> = { pending: ['Na fila', 'warn'], delivered: ['Entregue', 'ok'], failed: ['Falhou', 'danger'], cancelled: ['Cancelada', 'neutral'] };
const PROBLEM: Record<string, string> = { blocked_address: 'O endereço aponta para uma rede interna.', timeout: 'O destino não respondeu em 10 segundos.', http_status: 'O destino recusou o aviso.', ECONNREFUSED: 'O destino recusou a conexão.', ENOTFOUND: 'O endereço não existe.' };
const problem = (code: string | null, status: number | null) => (code ? `${PROBLEM[code] ?? 'Não foi possível conectar ao destino.'}${status ? ` Resposta ${status}.` : ''}` : null);
const event = (type: string) => (type === 'webhook.ping' ? 'Teste' : EVENT_LABEL[type as IntegrationEventType]);

function Editor({ hook, onSaved }: { hook: WebhookEndpoint | null; onSaved: (s: NewWebhookSecret | null) => void }) {
  const [events, setEvents] = useState<IntegrationEventType[]>(hook?.events ?? ['purchase.confirmed']);
  const action = useAction();
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const body = { url: new FormData(e.currentTarget).get('url'), events };
      void action.run(async () => { if (hook) { await api('PATCH', `/tenant/webhooks/${hook.id}`, body); onSaved(null); } else onSaved(await api('POST', '/tenant/webhooks', body)); });
    }}>
      <TextField label="Endereço" name="url" type="url" placeholder="https://" defaultValue={hook?.url} hint="Precisa ser https e público." error={action.field('url')} />
      <fieldset><legend className="font-medium">Avisar quando houver</legend>{WEBHOOK_EVENTS.map((t) => <Checkbox key={t} label={EVENT_LABEL[t]} checked={events.includes(t)} onChange={(e) => setEvents(e.target.checked ? [...events, t] : events.filter((v) => v !== t))} />)}{action.field('events') && <p className="text-sm font-medium text-danger">{action.field('events')}</p>}</fieldset>
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy}>Salvar webhook</Button>
    </form>
  );
}

function Deliveries({ version }: { version: number }) {
  const { active } = useSession();
  const { items, error, next, more, reload } = usePages<WebhookDelivery>('/tenant/webhooks/deliveries');
  const action = useAction();
  const waiting = items?.some((d) => d.status === 'pending');
  useEffect(() => { if (version) reload(); }, [version, reload]);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(reload, 4_000);
    return () => clearInterval(timer);
  }, [waiting, reload]);
  return (
    <Panel title="Entregas">
      <Failure error={error ?? action.error} retry={reload} />
      {!items && !error && <Loading />}
      {items && !items.length && <p>Nenhuma entrega ainda.</p>}
      <ul className="divide-y divide-line">
        {items?.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <span><strong>{event(d.type)}</strong> <Badge tone={STATUS[d.status][1]}>{STATUS[d.status][0]}</Badge><span className="block text-sm text-muted">{formatDateTime(d.createdAt, active.timezone)}, {d.attempts} {d.attempts === 1 ? 'tentativa' : 'tentativas'}. {problem(d.error, d.responseStatus)} {d.nextAttemptAt && d.attempts > 0 && `Próxima em ${formatDateTime(d.nextAttemptAt, active.timezone)}.`}</span></span>
            {d.status === 'failed' && <Button tone="secondary" busy={action.busy} onClick={() => void action.run(async () => { await api('POST', `/tenant/webhooks/deliveries/${d.id}/retry`); reload(); })}>Enviar de novo</Button>}
          </li>
        ))}
      </ul>
      {next && <Button tone="secondary" className="mt-4" onClick={more}>Mostrar mais</Button>}
    </Panel>
  );
}

export function Webhooks() {
  const { active } = useSession();
  const { data, error, reload } = useApi<WebhookEndpoint[]>('/tenant/webhooks');
  const [open, setOpen] = useState<{ hook: WebhookEndpoint | null } | { secret: string } | null>(null);
  const [archiving, setArchiving] = useState<WebhookEndpoint | null>(null);
  const [version, setVersion] = useState(0);
  const action = useAction();
  const locked = !active.features.includes('webhooks');
  const act = (run: () => Promise<unknown>) => void action.run(async () => { await run(); reload(); setVersion((v) => v + 1); });
  return (
    <>
      {locked && <Notice tone="warn">O plano atual não inclui webhooks. Os endereços cadastrados continuam aqui, sem receber avisos.</Notice>}
      <div className="flex flex-wrap items-center justify-between gap-3"><p className="max-w-prose text-muted">O Adapter Club avisa o seu sistema quando algo acontece. Cada aviso é assinado e pode chegar mais de uma vez: use o id do evento para ignorar repetições.</p><Button disabled={locked} onClick={() => setOpen({ hook: null })}>Novo webhook</Button></div>
      <Failure error={error ?? action.error} retry={reload} />
      {!data && !error && <Loading />}
      {data && !data.length && <Panel><p>Nenhum endereço cadastrado.</p></Panel>}
      {data?.map((h) => (
        <Panel key={h.id}>
          <div className="grid gap-3">
            <h2 className="text-base break-all">{h.url}</h2>
            <p>{h.status === 'paused' ? <Badge tone="warn">Pausado</Badge> : h.lastError ? <Badge tone="danger">Com falha</Badge> : h.lastSuccessAt ? <Badge tone="ok">Funcionando</Badge> : <Badge>Ainda sem entregas</Badge>}</p>
            <p>{h.events.map((t) => EVENT_LABEL[t]).join(', ')}.</p>
            <p className="text-muted">{h.counts.pending} na fila, {h.counts.failed} com falha. {h.lastSuccessAt && `Última entrega em ${formatDateTime(h.lastSuccessAt, active.timezone)}.`} {h.previousSecretUntil && `O segredo anterior também assina até ${formatDateTime(h.previousSecretUntil, active.timezone)}.`}</p>
            <div className="flex flex-wrap gap-3">
              <Button tone="secondary" disabled={locked || h.status === 'paused'} busy={action.busy} onClick={() => act(() => api('POST', `/tenant/webhooks/${h.id}/ping`))}>Enviar teste</Button>
              <Button tone="secondary" onClick={() => setOpen({ hook: h })}>Editar</Button>
              <Button tone="secondary" busy={action.busy} onClick={() => void action.run(async () => { const { secret } = await api<NewWebhookSecret>('POST', `/tenant/webhooks/${h.id}/secret`); setOpen({ secret }); reload(); })}>Trocar segredo</Button>
              <Button tone="secondary" busy={action.busy} onClick={() => act(() => api('PATCH', `/tenant/webhooks/${h.id}`, { status: h.status === 'active' ? 'paused' : 'active' }))}>{h.status === 'active' ? 'Pausar' : 'Retomar'}</Button>
              <Button tone="danger" onClick={() => setArchiving(h)}>Arquivar</Button>
            </div>
          </div>
        </Panel>
      ))}
      <Deliveries version={version} />
      <Dialog title={open && 'secret' in open ? 'Guarde este segredo agora' : open?.hook ? 'Editar webhook' : 'Novo webhook'} open={open !== null} onClose={() => setOpen(null)}>
        {open && 'hook' in open && <Editor hook={open.hook} onSaved={(s) => { setOpen(s ? { secret: s.secret } : null); reload(); }} />}
        {open && 'secret' in open && <Secret label="Segredo de assinatura" value={open.secret} onDone={() => setOpen(null)}>Use para conferir a assinatura de cada aviso.</Secret>}
      </Dialog>
      <Dialog title="Arquivar webhook" open={archiving !== null} onClose={() => setArchiving(null)}>
        <div className="grid gap-4"><p>O endereço deixa de receber avisos e o que está na fila é cancelado.</p><Failure error={action.error} /><Button tone="danger" busy={action.busy} onClick={() => act(async () => { await api('PATCH', `/tenant/webhooks/${archiving!.id}`, { status: 'archived' }); setArchiving(null); })}>Arquivar webhook</Button></div>
      </Dialog>
    </>
  );
}
