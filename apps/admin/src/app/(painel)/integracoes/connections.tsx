'use client';
import { type Credential, type EventReceipt, formatCents, type Integration, INTEGRATION_LABEL, INTEGRATION_SCOPES, INTEGRATION_TYPES, type NewCredential, SCOPE_LABEL, type Unit, type UnitScope } from '@club/contracts';
import { Badge, Button, Checkbox, Dialog, Failure, Loading, Notice, Panel, SelectField, TextArea, TextField } from '@club/ui';
import { api, API_URL, formatDate, formatDateTime, useAction, useApi } from '@club/ui/client';
import { useState } from 'react';
import { UnitPicker } from '@/lib/fields';
import { useSession } from '@/lib/session';
import { Secret } from './secret';

const HEALTH: Record<Integration['health'], [string, 'neutral' | 'ok' | 'warn' | 'danger']> = { disconnected: ['Sem chave', 'neutral'], test: ['Em teste', 'warn'], live: ['Recebendo', 'ok'], error: ['Último evento recusado', 'danger'] };
const KEY: Record<Credential['status'], [string, 'neutral' | 'ok']> = { active: ['Ativa', 'ok'], expired: ['Vencida', 'neutral'], revoked: ['Revogada', 'neutral'] };

function Editor({ integration, units, onSaved }: { integration: Integration | null; units: Unit[]; onSaved: () => void }) {
  const [scope, setScope] = useState<UnitScope>(integration && !integration.allUnits ? integration.unitIds : 'all');
  const action = useAction();
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const chosen = { allUnits: scope === 'all', unitIds: scope === 'all' ? [] : scope };
      void action.run(async () => {
        await (integration ? api('PATCH', `/tenant/integrations/${integration.id}`, { name: f.get('name'), units: chosen }) : api('POST', '/tenant/integrations', { type: f.get('type'), name: f.get('name'), ...chosen }));
        onSaved();
      });
    }}>
      {!integration && <SelectField label="Tipo" name="type" hint="Todos usam o mesmo contrato. O tipo só organiza a lista.">{INTEGRATION_TYPES.map((t) => <option key={t} value={t}>{INTEGRATION_LABEL[t]}</option>)}</SelectField>}
      <TextField label="Nome" name="name" defaultValue={integration?.name} hint="Aparece na origem das vendas, nos relatórios." error={action.field('name')} />
      <UnitPicker label="Unidades atendidas" units={units} value={scope} onChange={setScope} error={action.field('unitIds')} />
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy}>Salvar integração</Button>
    </form>
  );
}

function KeyForm({ integration, replaces, onCreated }: { integration: Integration; replaces: Credential | null; onCreated: (c: NewCredential) => void }) {
  const [test, setTest] = useState(replaces?.test ?? true);
  const [scopes, setScopes] = useState(replaces?.scopes ?? [...INTEGRATION_SCOPES]);
  const action = useAction();
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const days = Number(new FormData(e.currentTarget).get('days'));
      void action.run(async () => onCreated(await api('POST', `/tenant/integrations/${integration.id}/credentials`, { test, scopes, expiresInDays: days || null, ...(replaces && { replaces: replaces.id, overlapHours: 24 }) })));
    }}>
      {replaces ? <p>A chave {replaces.prefix}… continua valendo por 24 horas, para você atualizar o sistema de origem sem parar.</p>
        : <SelectField label="Uso" value={test ? 'test' : 'live'} onChange={(e) => setTest(e.target.value === 'test')}><option value="test">Teste: calcula e responde, sem efeito</option><option value="live">Real: credita e estorna de verdade</option></SelectField>}
      <fieldset><legend className="font-medium">O que a chave pode fazer</legend>{INTEGRATION_SCOPES.map((s) => <Checkbox key={s} label={SCOPE_LABEL[s]} checked={scopes.includes(s)} onChange={(e) => setScopes(e.target.checked ? [...scopes, s] : scopes.filter((v) => v !== s))} />)}</fieldset>
      <SelectField label="Validade" name="days" defaultValue="365"><option value="90">90 dias</option><option value="365">1 ano</option><option value="0">Sem vencimento</option></SelectField>
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy} disabled={!scopes.length}>{replaces ? 'Trocar chave' : 'Gerar chave'}</Button>
    </form>
  );
}

const example = () => JSON.stringify({ version: '1', id: `teste-${Date.now()}`, type: 'purchase.confirmed', occurredAt: new Date().toISOString(), customer: { phone: '11999990001' }, data: { externalId: `venda-${Date.now()}`, currency: 'BRL', amountCents: 10_000 } }, null, 2);
function Playground({ integration }: { integration: Integration }) {
  const [body, setBody] = useState(example);
  const [invalid, setInvalid] = useState<string | undefined>();
  const [receipt, setReceipt] = useState<EventReceipt | null>(null);
  const action = useAction();
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      let event: unknown;
      setReceipt(null);
      try { event = JSON.parse(body); setInvalid(undefined); } catch { setInvalid('O texto não é um JSON válido'); return; }
      void action.run(async () => setReceipt(await api('POST', `/tenant/integrations/${integration.id}/test`, event)));
    }}>
      <p>Calcula o resultado com as suas regras e desfaz tudo. Troque o telefone pelo de um cliente do clube.</p>
      <TextArea label="Evento" rows={13} spellCheck={false} value={body} onChange={(e) => setBody(e.target.value)} error={invalid} className="font-mono text-sm" />
      <Failure error={action.error} />
      {action.error && Object.keys(action.error.fieldErrors).length > 0 && <ul className="list-disc pl-5 text-danger">{Object.entries(action.error.fieldErrors).map(([k, v]) => <li key={k}>{k}: {v}</li>)}</ul>}
      <Button type="submit" busy={action.busy}>Testar evento</Button>
      {receipt && (
        <div className="grid gap-2">
          <Notice tone={receipt.status === 'processed' ? 'ok' : 'warn'}>{receipt.status === 'processed' ? 'Seria aceito.' : `${receipt.status === 'pending' ? 'Ficaria pendente' : 'Seria recusado'}: ${receipt.reason}`} Nada foi gravado para o cliente.</Notice>
          {receipt.result?.earned?.map((x) => <p key={x.program}>{x.program}: {x.type === 'cashback' ? formatCents(x.amount) : `${x.amount} ${x.type === 'points' ? 'pontos' : 'carimbos'}`}</p>)}
        </div>
      )}
      <Button tone="secondary" onClick={() => { setBody(example()); setReceipt(null); }}>Novo exemplo</Button>
    </form>
  );
}

type Open = { kind: 'edit' | 'key' | 'test'; integration: Integration; replaces?: Credential } | { kind: 'new' } | { kind: 'secret'; key: string; test: boolean } | null;
export function Connections() {
  const { active } = useSession();
  const { data, error, reload } = useApi<Integration[]>('/tenant/integrations');
  const units = useApi<Unit[]>('/tenant/units');
  const [open, setOpen] = useState<Open>(null);
  const [confirming, setConfirming] = useState<{ text: string; label: string; run: () => Promise<unknown> } | null>(null);
  const action = useAction();
  const locked = !active.features.includes('integrations');
  const close = () => { setOpen(null); reload(); };
  const title = open?.kind === 'new' ? 'Nova integração' : open?.kind === 'edit' ? 'Editar integração' : open?.kind === 'key' ? (open.replaces ? 'Trocar chave' : 'Gerar chave') : open?.kind === 'test' ? 'Testar evento' : 'Guarde esta chave agora';
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3"><p className="max-w-prose text-muted">Cada sistema tem a própria chave. A venda só dá benefício a quem já é cliente do clube.</p><Button disabled={locked} onClick={() => setOpen({ kind: 'new' })}>Nova integração</Button></div>
      <Failure error={error ?? action.error} retry={reload} />
      {!data && !error && <Loading />}
      {data && !data.length && <Panel><p>Nenhum sistema ligado. Crie uma integração e gere uma chave de teste para começar.</p></Panel>}
      {data?.map((i) => (
        <Panel key={i.id} title={i.name} action={<span className="flex gap-2">{i.status === 'paused' && <Badge tone="warn">Pausada</Badge>}<Badge tone={HEALTH[i.health][1]}>{HEALTH[i.health][0]}</Badge></span>}>
          <div className="grid gap-4">
            <p>{INTEGRATION_LABEL[i.type]}. Eventos: {i.counts.processed} aceitos, {i.counts.pending} pendentes, {i.counts.rejected} recusados. {i.lastEventAt ? `Último em ${formatDateTime(i.lastEventAt, active.timezone)}.` : 'Nenhum evento ainda.'}</p>
            {i.contractNote && <p className="text-muted">Não homologada. {i.contractNote}</p>}
            {i.credentials.length > 0 && (
              <ul className="divide-y divide-line border-y border-line">
                {i.credentials.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <span><strong>{c.prefix}…</strong> <Badge tone={KEY[c.status][1]}>{KEY[c.status][0]}</Badge> {c.test && <Badge tone="warn">Teste</Badge>}<span className="block text-sm text-muted">{c.scopes.map((s) => SCOPE_LABEL[s]).join(', ')}. {c.lastUsedAt ? `Usada em ${formatDateTime(c.lastUsedAt, active.timezone)}.` : 'Nunca usada.'} {c.status === 'active' && c.expiresAt && `Vale até ${formatDate(c.expiresAt, active.timezone)}.`}</span></span>
                    {c.status === 'active' && <span className="flex flex-wrap gap-2"><Button tone="secondary" disabled={locked} onClick={() => setOpen({ kind: 'key', integration: i, replaces: c })}>Trocar</Button><Button tone="danger" onClick={() => setConfirming({ text: `A chave ${c.prefix}… para de funcionar agora. O sistema que a usa deixa de enviar eventos.`, label: 'Revogar chave', run: () => api('POST', `/tenant/integrations/credentials/${c.id}/revoke`) })}>Revogar</Button></span>}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex flex-wrap gap-3">
              <Button disabled={locked} onClick={() => setOpen({ kind: 'key', integration: i })}>Gerar chave</Button>
              <Button tone="secondary" disabled={locked} onClick={() => setOpen({ kind: 'test', integration: i })}>Testar evento</Button>
              <Button tone="secondary" onClick={() => setOpen({ kind: 'edit', integration: i })}>Editar</Button>
              <Button tone="secondary" busy={action.busy} onClick={() => void action.run(async () => { await api('PATCH', `/tenant/integrations/${i.id}`, { status: i.status === 'active' ? 'paused' : 'active' }); reload(); })}>{i.status === 'active' ? 'Pausar' : 'Retomar'}</Button>
              <Button tone="danger" onClick={() => setConfirming({ text: 'As chaves são revogadas. Os eventos e as vendas já registrados continuam no histórico.', label: 'Arquivar integração', run: () => api('PATCH', `/tenant/integrations/${i.id}`, { status: 'archived' }) })}>Arquivar</Button>
            </div>
          </div>
        </Panel>
      ))}
      <Panel title="Para quem desenvolve">
        <p className="max-w-prose">Envie os eventos por POST para <code className="break-all">{API_URL}/v1/integrations/events</code> com o cabeçalho <code>Authorization: Bearer</code> e a chave. Repita o mesmo <code>id</code> se não tiver resposta: o resultado é o mesmo e nada duplica. O contrato completo está em <code>docs/integrations/README.md</code>.</p>
      </Panel>
      <Dialog title={title} open={open !== null} onClose={close}>
        {(open?.kind === 'new' || open?.kind === 'edit') && <Editor integration={open.kind === 'edit' ? open.integration : null} units={units.data ?? []} onSaved={close} />}
        {open?.kind === 'key' && <KeyForm integration={open.integration} replaces={open.replaces ?? null} onCreated={({ key, test }) => setOpen({ kind: 'secret', key, test })} />}
        {open?.kind === 'test' && <Playground integration={open.integration} />}
        {open?.kind === 'secret' && <Secret label="Chave" value={open.key} onDone={close}>{open.test ? 'Chave de teste: nada que ela enviar tem efeito.' : 'Chave real: guarde como uma senha.'}</Secret>}
      </Dialog>
      <Dialog title={confirming?.label ?? ''} open={confirming !== null} onClose={() => setConfirming(null)}>
        {confirming && <div className="grid gap-4"><p>{confirming.text}</p><Failure error={action.error} /><Button tone="danger" busy={action.busy} onClick={() => void action.run(async () => { await confirming.run(); setConfirming(null); reload(); })}>{confirming.label}</Button></div>}
      </Dialog>
    </>
  );
}
