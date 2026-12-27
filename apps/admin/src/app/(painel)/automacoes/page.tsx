'use client';
import { type Automation, type AutomationRun, describeTrigger, type DryRun, type MessagingChannel, type Page, reasonLabel } from '@club/contracts';
import { Badge, Button, Dialog, Failure, Loading, Notice, PageHeader, Panel } from '@club/ui';
import { api, formatDateTime, useAction, useApi } from '@club/ui/client';
import Link from 'next/link';
import { useState } from 'react';
import { Bubble, ChannelNotice, MessageBadge, people, Stats, useRefresh } from '@/lib/messaging';
import { AUTOMATION_STATUS } from '@/lib/options';
import { Denied, useSession } from '@/lib/session';
import { describeFilter } from '@/lib/filter-editor';
import { type Choices, Editor, STARTERS, type Starter, useChoices } from './editor';

function Simulation({ id }: { id: string }) {
  const action = useAction();
  const [data, setData] = useState<DryRun | null>(null);
  return (
    <div className="grid gap-4">
      <p>Mostra quem seria atingido e o texto que receberia. Nada é enviado, concedido nem gravado.</p>
      <Failure error={action.error} />
      <Button busy={action.busy} onClick={() => void action.run(async () => setData(await api('POST', `/tenant/automations/${id}/dry-run`)))}>Simular agora</Button>
      {data && (
        <div className="grid gap-4" role="status">
          <p>{data.basis === 'now' ? <><strong>{people(data.customers)}</strong> na condição agora.</> : <>Nos últimos 30 dias: <strong>{data.matches} {data.matches === 1 ? 'acontecimento' : 'acontecimentos'}</strong> de {people(data.customers)}.</>}{data.withoutConsent > 0 && ` ${people(data.withoutConsent)} não ${data.withoutConsent === 1 ? 'receberia' : 'receberiam'} a mensagem, por não aceitar promoções.`}</p>
          {data.warnings.map((w) => <Notice key={w} tone="warn">{w}</Notice>)}
          <ul className="grid gap-4">{data.sample.map((s, i) => <li key={s.id + i}><strong>{s.name}</strong>{s.blocked && <span className="text-sm text-muted">, mensagem não sairia: {reasonLabel(s.blocked)?.toLowerCase()}</span>}{s.text && <div className="mt-2"><Bubble text={s.text} /></div>}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

const RUN = { done: { label: 'Executada', tone: 'ok' }, skipped: { label: 'Não executada', tone: 'warn' }, failed: { label: 'Falhou', tone: 'danger' } } as const;
function Runs({ id }: { id: string }) {
  const { active } = useSession();
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const { data, error, reload } = useApi<Page<AutomationRun>>(`/tenant/automations/${id}/runs?limit=25${cursor ? `&cursor=${cursor}` : ''}`);
  useRefresh(Boolean(data?.items.some((r) => r.message === 'pending' || r.message === 'sending' || r.status === 'failed')), reload);
  if (error) return <Failure error={error} />;
  if (!data) return <Loading />;
  if (!data.items.length) return <p className="text-muted">Ainda não aconteceu para nenhum cliente.</p>;
  return (
    <>
      <ul>{data.items.map((r) => (
        <li key={r.id} className="grid gap-1 border-b border-line py-3">
          <span className="flex flex-wrap items-center justify-between gap-2"><Link href={`/clientes/${r.customer.id}`}>{r.customer.name}</Link><Badge tone={RUN[r.status].tone}>{RUN[r.status].label}</Badge></span>
          <span className="text-sm text-muted">{formatDateTime(r.at, active.timezone)}{r.reason && `. ${reasonLabel(r.reason)}`}{r.benefit && `. Ganhou ${r.benefit}`}{r.tag && '. Recebeu a etiqueta'}</span>
          {r.message && <MessageBadge status={r.message} reason={r.messageReason} />}
        </li>
      ))}</ul>
      <div className="mt-4 flex gap-3">
        {cursors.length > 0 && <Button tone="secondary" onClick={() => setCursors(cursors.slice(0, -1))}>Mais recentes</Button>}
        {data.nextCursor && <Button tone="secondary" onClick={() => setCursors([...cursors, data.nextCursor!])}>Mais antigas</Button>}
      </div>
    </>
  );
}

function Row({ a, choices, onEdit, onChange, open }: { a: Automation; choices: Choices; onEdit: () => void; onChange: () => void; open: (kind: 'simulate' | 'runs') => void }) {
  const { active, can } = useSession();
  const action = useAction();
  const { definition: d } = a;
  const status = AUTOMATION_STATUS[a.status];
  const set = (next: string) => void action.run(async () => { await api('PATCH', `/tenant/automations/${a.id}/status`, { status: next }); onChange(); });
  const program = d.trigger.type === 'near_reward' ? choices.programs.find((p) => p.id === (d.trigger as { programId: string }).programId)?.name : undefined;
  const actions = [a.templateName && `envia o modelo ${a.templateName}`, a.benefitLabel && `concede ${a.benefitLabel}`, a.tagName && `coloca a etiqueta ${a.tagName}`].filter(Boolean).join(', ');
  const limits = [d.cooldownDays > 0 && `intervalo de ${d.cooldownDays} dias por cliente`, d.maxPerCustomer && `até ${d.maxPerCustomer} por cliente`, d.maxPerMonth && `até ${d.maxPerMonth} por mês`, d.endsOn && `até ${d.endsOn.split('-').reverse().join('/')}`].filter(Boolean).join(', ');
  return (
    <Panel title={a.name} action={<Badge tone={status.tone}>{status.label}</Badge>}>
      <p><strong>{describeTrigger(d.trigger, program)}.</strong></p>
      <p className="first-letter:uppercase">{actions}.</p>
      {d.conditions && <p className="text-muted">Só para: {describeFilter(d.conditions, choices)}.</p>}
      {limits && <p className="text-muted first-letter:uppercase">{limits}.</p>}
      <p className="text-muted">{a.runs === 0 ? 'Ainda não executou.' : `Executou ${a.runs} ${a.runs === 1 ? 'vez' : 'vezes'}, a última em ${formatDateTime(a.lastRunAt!, active.timezone)}.`}</p>
      {a.stats.recipients > 0 && <div className="mt-4"><Stats stats={a.stats} /></div>}
      <div className="mt-4 grid gap-3">
        <Failure error={action.error} />
        <div className="flex flex-wrap gap-3">
          {(a.status === 'draft' || a.status === 'paused') && <Button busy={action.busy} onClick={() => set('active')}>Ativar</Button>}
          {a.status === 'active' && <Button tone="secondary" busy={action.busy} onClick={() => set('paused')}>Pausar</Button>}
          {can('customer.read') && a.status !== 'archived' && <Button tone="secondary" onClick={() => open('simulate')}>Simular</Button>}
          {can('customer.read') && <Button tone="secondary" onClick={() => open('runs')}>Histórico</Button>}
          {a.status !== 'archived' && <Button tone="secondary" onClick={onEdit}>Editar</Button>}
          {a.status !== 'archived' && a.status !== 'active' && <Button tone="danger" busy={action.busy} onClick={() => set('archived')}>Arquivar</Button>}
        </div>
      </div>
    </Panel>
  );
}

function Automations() {
  const automations = useApi<Automation[]>('/tenant/automations');
  const channel = useApi<MessagingChannel>('/tenant/messaging');
  const choices = useChoices();
  const [editing, setEditing] = useState<{ automation: Automation | null; starter?: Starter } | null>(null);
  const [dialog, setDialog] = useState<{ kind: 'simulate' | 'runs'; a: Automation } | null>(null);
  const error = automations.error ?? channel.error ?? choices.error;
  if (error) return <Failure error={error} />;
  if (!automations.data || !channel.data || !choices.data) return <Loading />;
  if (editing) return <Editor {...editing} choices={choices.data} onClose={(saved) => { setEditing(null); if (saved) automations.reload(); }} />;
  return (
    <>
      <PageHeader title="Automações" action={<Button onClick={() => setEditing({ automation: null })}>Criar automação</Button>}>Quando algo acontece com um cliente, o sistema envia uma mensagem, concede um benefício ou coloca uma etiqueta.</PageHeader>
      <div className="grid gap-4 *:min-w-0">
        <ChannelNotice channel={channel.data} />
        {automations.data.map((a) => <Row key={a.id} a={a} choices={choices.data!} onEdit={() => setEditing({ automation: a })} onChange={automations.reload} open={(kind) => setDialog({ kind, a })} />)}
        <Panel title="Comece por uma ideia">
          <ul>{STARTERS.map((s) => (
            <li key={s.name} className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-3">
              <span className="min-w-0 flex-1 basis-60"><strong>{s.name}</strong><span className="block text-sm text-muted">{describeTrigger(s.trigger)}</span></span>
              <Button tone="secondary" aria-label={`Usar ideia ${s.name}`} onClick={() => setEditing({ automation: null, starter: s })}>Usar ideia</Button>
            </li>
          ))}</ul>
        </Panel>
      </div>
      <Dialog title={dialog?.kind === 'runs' ? `Histórico de ${dialog.a.name}` : `Simular ${dialog?.a.name ?? ''}`} open={dialog !== null} onClose={() => setDialog(null)}>
        {dialog?.kind === 'runs' ? <Runs id={dialog.a.id} /> : dialog && <Simulation id={dialog.a.id} />}
      </Dialog>
    </>
  );
}

export default function AutomationsPage() {
  const { active, can } = useSession();
  if (!can('campaign.manage')) return <Denied />;
  if (!active.allUnits) return <><PageHeader title="Automações" /><Notice>Automações valem para a empresa toda. Peça a quem atua em todas as unidades.</Notice></>;
  return <Automations />;
}
