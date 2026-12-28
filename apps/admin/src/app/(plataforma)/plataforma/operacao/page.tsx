'use client';
import type { PlatformOperations, QueueName, SimulatedMessage } from '@club/contracts';
import { Badge, Button, Failure, Loading, Notice, PageHeader, Panel, TextField } from '@club/ui';
import { api, formatDateTime, useAction, useApi } from '@club/ui/client';
import { useState } from 'react';

const QUEUE: Record<QueueName, [string, string]> = {
  outbox: ['Eventos internos', 'Publicação para as rotinas.'], webhooks: ['Webhooks', 'Avisos aos sistemas das empresas.'], messages: ['Mensagens', 'Falhas dos últimos 7 dias. Não se repetem daqui, para não enviar em dobro.'],
  integrationEvents: ['Eventos de integrações', 'Aguardam a equipe de cada empresa.'], wallets: ['Cartões das carteiras', 'O sistema tenta de novo sozinho.'], exports: ['Exportações', 'Relatórios em CSV.'],
};
const MODE: Record<string, string> = { smtp: 'Ligado (SMTP)', dev: 'Simulador', sandbox: 'Simulador', off: 'Desligado' };

const JOB: Record<string, string> = { relay: 'Publicação de eventos', expire: 'Vencimentos', referrals: 'Indicações', exports: 'Exportações', cleanup: 'Limpeza', automations: 'Automações', notifications: 'Avisos', campaigns: 'Campanhas', wallets: 'Carteiras', webhooks: 'Webhooks', subscriptions: 'Assinaturas', dispatch: 'Envio de mensagens', templates: 'Modelos de mensagem' };

/** Em staging não há provedor de código nem de e-mail: a administração lê aqui o que teria sido enviado. */
function Simulator() {
  const [found, setFound] = useState<SimulatedMessage | null>(null);
  const action = useAction();
  return (
    <Panel title="Mensagens do simulador">
      <form noValidate className="grid gap-4" onSubmit={(e) => {
        e.preventDefault();
        const to = new FormData(e.currentTarget).get('to') as string;
        setFound(null);
        void action.run(async () => setFound(await api<SimulatedMessage>('GET', `/platform/simulated-messages?to=${encodeURIComponent(to)}`)));
      }}>
        <TextField label="Celular ou e-mail fictício" name="to" required hint="Mostra o último código ou link que um provedor real enviaria." error={action.field('to')} />
        <Failure error={action.error} />
        {found && (found.message ? <Notice tone="ok"><span className="break-all">{found.message.code ?? found.message.link}</span></Notice> : <Notice>Nada enviado a este contato desde que a API iniciou.</Notice>)}
        <Button type="submit" tone="secondary" busy={action.busy} className="justify-self-start">Ver mensagem</Button>
      </form>
    </Panel>
  );
}

export default function OperationsPage() {
  const { data, error, reload } = useApi<PlatformOperations>('/platform/operations');
  const [done, setDone] = useState<number | null>(null);
  const action = useAction();
  if (error) return <Failure error={error} retry={reload} />;
  if (!data) return <Loading />;
  return (
    <>
      <PageHeader title="Operação" action={<Button tone="secondary" onClick={reload}>Atualizar</Button>}>Filas de todas as empresas, sem o conteúdo dos itens.</PageHeader>
      <div className="grid gap-6 *:min-w-0">
        <Failure error={action.error} />
        {done !== null && <Notice tone="ok">{done} {done === 1 ? 'item voltou' : 'itens voltaram'} para a fila.</Notice>}
        <Panel title="Filas">
          <ul className="divide-y divide-line">{data.queues.map((q) => (
            <li key={q.name} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <span><strong>{QUEUE[q.name][0]}</strong><span className="block text-sm text-muted">{QUEUE[q.name][1]} {q.oldestPending && `Mais antigo na fila: ${formatDateTime(q.oldestPending)}.`}</span></span>
              <span className="flex flex-wrap items-center gap-3"><Badge>{q.pending} na fila</Badge><Badge tone={q.failed ? 'danger' : 'ok'}>{q.failed} com falha</Badge>
                {q.retryable && q.failed > 0 && <Button tone="secondary" busy={action.busy} aria-label={`Repetir falhas de ${QUEUE[q.name][0]}`} onClick={() => void action.run(async () => { setDone((await api<{ count: number }>('POST', '/platform/operations/retry', { queue: q.name })).count); reload(); })}>Repetir falhas</Button>}</span>
            </li>
          ))}</ul>
        </Panel>
        <Panel title="Rotinas">
          {data.jobs.length ? <ul className="divide-y divide-line">{data.jobs.map((j) => {
            const failing = j.lastFailureAt && (!j.lastSuccessAt || j.lastFailureAt > j.lastSuccessAt);
            return <li key={j.name} className="flex flex-wrap items-center justify-between gap-3 py-2"><span>{JOB[j.name] ?? j.name}<span className="block text-sm text-muted">{j.lastSuccessAt ? `Última conclusão: ${formatDateTime(j.lastSuccessAt)}.` : 'Ainda não concluiu.'}</span></span><Badge tone={failing ? 'danger' : 'ok'}>{failing ? `Falhando: ${j.error}` : 'Em dia'}</Badge></li>;
          })}</ul> : <p>Nenhuma rotina registrada. Confira se o worker está no ar.</p>}
        </Panel>
        {data.simulatedMessages && <Simulator />}
        <Panel title="Provedores externos">
          <p className="mb-2 text-muted">Definidos na configuração do servidor. Simuladores são recusados em produção.</p>
          <ul className="divide-y divide-line">{data.providers.map((p) => <li key={p.name} className="flex flex-wrap items-center justify-between gap-3 py-2"><span>{p.name}{!p.homologated && <span className="block text-sm text-muted">Não homologado</span>}</span><Badge tone={p.mode in MODE ? 'neutral' : 'ok'}>{MODE[p.mode] ?? 'Ligado'}</Badge></li>)}</ul>
        </Panel>
      </div>
    </>
  );
}
