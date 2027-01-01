'use client';
import { type CustomerDetail, type HistoryItem, type Page, type VisitCancelResult } from '@club/contracts';
import { Badge, Button, Dialog, Failure, Loading, Notice, PageHeader, Panel, SelectField, TextField } from '@club/ui';
import { api, formatDate, formatDateTime, useAction, useApi, useIdempotencyKey } from '@club/ui/client';
import { BalanceCard, formatMovement, HundredthsField } from '@club/ui/money';
import { use, useState } from 'react';
import { Views } from '@/lib/fields';
import { GRANT_STATUS } from '@/lib/options';
import { Denied, useSession } from '@/lib/session';
import { Metrics, Notes, PersonalData, Preferences, Tags } from './crm';
import { Messages } from './messages';
import { Purchases } from './purchases';

function CancelVisit({ visit, onDone }: { visit: HistoryItem; onDone: () => void }) {
  const { active } = useSession();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<VisitCancelResult | null>(null);
  const action = useAction();
  const keys = useIdempotencyKey();
  const close = () => { setOpen(false); if (result) onDone(); };
  return (
    <>
      <button type="button" className="min-h-11 font-semibold underline underline-offset-4" aria-label={`Cancelar a visita de ${formatDateTime(visit.at, active.timezone)}`} onClick={() => setOpen(true)}>Cancelar</button>
      <Dialog title={result ? 'Visita cancelada' : 'Cancelar visita'} open={open} onClose={close}>
        {result ? (
          <div className="grid gap-4">
            <p>{result.stampsReversed === 0 ? 'Nenhum carimbo foi retirado.' : result.stampsReversed === 1 ? '1 carimbo foi retirado.' : `${result.stampsReversed} carimbos foram retirados.`}{result.stampsKept > 0 && ' A visita completou um cartão: o carimbo e a recompensa foram mantidos.'}</p>
            <Button className="justify-self-start" onClick={close}>Fechar</Button>
          </div>
        ) : (
          <form className="grid gap-4" noValidate onSubmit={(e) => {
            e.preventDefault();
            const body = Object.fromEntries(new FormData(e.currentTarget));
            void action.run(async () => {
              setResult(await api<VisitCancelResult>('POST', `/tenant/visits/${visit.id}/cancel`, body, keys.keyFor(JSON.stringify(body))));
              keys.done();
            });
          }}>
            <p>A visita de {formatDateTime(visit.at, active.timezone)} deixa de contar nos relatórios, e os carimbos dela são retirados. Não dá para desfazer.</p>
            <TextField label="Motivo" name="reason" required error={action.field('reason')} />
            <Failure error={action.error} />
            <div className="flex flex-wrap justify-end gap-3">
              <Button tone="secondary" disabled={action.busy} onClick={close}>Voltar</Button>
              <Button type="submit" tone="danger" busy={action.busy}>Cancelar visita</Button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
}

function History({ id, version, onChange }: { id: string; version: number; onChange: () => void }) {
  const { active, can } = useSession();
  const { data, error, reload } = useApi<Page<HistoryItem>>(`/tenant/customers/${id}/history?limit=50&_=${version}`);
  const [more, setMore] = useState<{ items: HistoryItem[]; next: string | null } | null>(null);
  const action = useAction();
  if (error) return <Failure error={error} retry={reload} />;
  if (!data) return <Loading />;
  const items = [...data.items, ...(more?.items ?? [])];
  const cursor = more ? more.next : data.nextCursor;
  if (!items.length) return <p className="text-muted">Nenhuma atividade ainda.</p>;
  return (
    <>
      <ul>
        {items.map((h) => (
          <li key={h.id} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line py-2">
            <span>{h.label}<span className="block text-sm text-muted">{h.unit && `${h.unit}, `}{formatDateTime(h.at, active.timezone)}</span></span>
            {h.quantity !== null && <strong className="tabular-nums">{formatMovement(h)}</strong>}
            {h.cancellable && can('loyalty.adjust') && <CancelVisit visit={h} onDone={onChange} />}
          </li>
        ))}
      </ul>
      <Failure error={action.error} />
      {cursor && <Button tone="secondary" className="mt-3" busy={action.busy} onClick={() => void action.run(async () => {
        const page = await api<Page<HistoryItem>>('GET', `/tenant/customers/${id}/history?limit=50&cursor=${cursor}`);
        setMore({ items: [...(more?.items ?? []), ...page.items], next: page.nextCursor });
      })}>Mostrar mais</Button>}
    </>
  );
}

function Adjustment({ customer, onDone }: { customer: CustomerDetail; onDone: () => void }) {
  const { active } = useSession();
  const action = useAction();
  const keys = useIdempotencyKey();
  const [saved, setSaved] = useState(false);
  const options = [...customer.programs.map((p) => ({ id: p.id, name: p.name, type: 'stamp' })), ...customer.balances.filter((b) => b.live)];
  const [programId, setProgramId] = useState(options[0]!.id);
  const [amount, setAmount] = useState<number | null>(null);
  const type = options.find((o) => o.id === programId)?.type;
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const form = e.currentTarget;
      const f = new FormData(form);
      const quantity = Math.abs(type === 'cashback' ? (amount ?? 0) : Number(f.get('quantity'))) * (f.get('direction') === 'remove' ? -1 : 1);
      const body = { customerId: customer.id, programId, unitId: f.get('unitId'), reason: f.get('reason'), quantity };
      setSaved(false);
      void action.run(async () => {
        await api('POST', '/tenant/loyalty/adjustments', body, keys.keyFor(JSON.stringify(body)));
        keys.done();
        form.reset();
        setAmount(null);
        setSaved(true);
        onDone();
      });
    }}>
      <p className="text-muted">Use para corrigir um lançamento. O ajuste fica no extrato do cliente e na auditoria.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField label="Programa" value={programId} onChange={(e) => setProgramId(e.target.value)}>{options.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</SelectField>
        <SelectField label="Unidade" name="unitId">{active.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</SelectField>
        <SelectField label="Ação" name="direction"><option value="add">Acrescentar</option><option value="remove">Retirar</option></SelectField>
        {type === 'cashback'
          ? <HundredthsField label="Valor, em reais" value={amount} onChange={setAmount} error={action.field('quantity')} />
          : <TextField label={type === 'points' ? 'Pontos' : 'Carimbos'} name="quantity" type="number" min={1} max={type === 'stamp' ? 50 : undefined} defaultValue={1} required error={action.field('quantity')} />}
      </div>
      <TextField label="Justificativa" name="reason" required error={action.field('reason')} />
      <Failure error={action.error} />
      {saved && <Notice tone="ok">Ajuste registrado.</Notice>}
      <Button type="submit" tone="secondary" busy={action.busy} disabled={type === 'cashback' && !amount} className="justify-self-start">Registrar ajuste</Button>
    </form>
  );
}

const VIEWS = { data: 'Dados', benefits: 'Benefícios', activity: 'Atividades', messages: 'Mensagens', preferences: 'Preferências' };

export default function CustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { active, can } = useSession();
  const { data: c, error, reload } = useApi<CustomerDetail>(`/tenant/customers/${id}`);
  const [view, setView] = useState<keyof typeof VIEWS>('data');
  const [version, setVersion] = useState(0);
  const [saved, setSaved] = useState(false);
  const action = useAction();
  if (!can('customer.read')) return <Denied />;
  if (error && !c) return <Failure error={error} retry={reload} />;
  if (!c) return <Loading />;
  const manage = can('customer.manage') && !c.anonymized;
  const refresh = () => { reload(); setVersion((v) => v + 1); };
  return (
    <>
      <PageHeader title={c.name} action={<Badge tone={c.status === 'active' ? 'ok' : 'neutral'}>{c.status === 'active' ? 'Ativo' : 'Inativo'}</Badge>} />
      {c.anonymized && <div className="mb-6"><Notice>Os dados pessoais deste cadastro foram excluídos. Os lançamentos continuam para os relatórios.</Notice></div>}
      <div className="mb-6"><Views label="Partes do perfil" views={VIEWS} value={view} onChange={setView} /></div>
      {view === 'data' && (
        <div className="grid items-start gap-x-12 gap-y-8 *:min-w-0 lg:grid-cols-2">
          <div className="grid gap-6 *:min-w-0">
        <Panel title="Dados">
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
            <dt className="text-muted">Telefone</dt><dd>{c.phone}{!c.confirmed && !c.anonymized && ' (ainda não confirmado na loja)'}</dd>
            {manage && <><dt className="text-muted">E-mail</dt><dd>{c.email ?? 'Não informado'}</dd><dt className="text-muted">Nascimento</dt><dd>{c.birthDate ? c.birthDate.split('-').reverse().join('/') : 'Não informado'}</dd></>}
            <dt className="text-muted">Entrou em</dt><dd>{formatDate(c.joinedAt, active.timezone)}</dd>
            <dt className="text-muted">Última atividade</dt><dd>{c.lastActivityAt ? formatDateTime(c.lastActivityAt, active.timezone) : 'Nenhuma'}</dd>
            <dt className="text-muted">Visitas</dt><dd>{c.visits}</dd>
          </dl>
          {manage && (
            <form className="mt-5 grid gap-4 border-t border-line pt-5" noValidate onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              setSaved(false);
              void action.run(async () => {
                await api('PATCH', `/tenant/customers/${id}`, { name: f.get('name'), email: f.get('email') || null, status: f.get('status') });
                setSaved(true);
                refresh();
              });
            }}>
              <TextField label="Nome" name="name" defaultValue={c.name} error={action.field('name')} />
              <TextField label="E-mail" name="email" type="email" defaultValue={c.email ?? ''} error={action.field('email')} />
              <SelectField label="Situação" name="status" defaultValue={c.status}><option value="active">Ativo</option><option value="inactive">Inativo</option></SelectField>
              <Failure error={action.error} />
              {saved && <Notice tone="ok">Alterações salvas.</Notice>}
              <Button type="submit" tone="secondary" busy={action.busy} className="justify-self-start">Salvar alterações</Button>
            </form>
          )}
        </Panel>
        {manage && <Notes id={id} />}
          </div>
          <div className="grid gap-6 *:min-w-0">
        <Metrics customer={c} />
        {!c.anonymized && <Tags customer={c} onChange={refresh} />}
        {manage && <PersonalData customer={c} onChange={refresh} />}
          </div>
        </div>
      )}
      {view === 'benefits' && (
        <div className="grid items-start gap-x-12 gap-y-8 *:min-w-0 lg:grid-cols-2">
          <div className="grid gap-6 *:min-w-0">
        <Panel title="Benefícios">
          {c.balances.length > 0 && <div className="mb-4 grid gap-3">{c.balances.map((b) => <BalanceCard key={b.id} balance={b} timezone={active.timezone} />)}</div>}
          <ul className="grid gap-2">
            {c.programs.map((p) => <li key={p.id}><strong>{p.name}:</strong> {p.progress} de {p.target} carimbos</li>)}
            {c.grants.map((g) => (
              <li key={g.id} className="flex flex-wrap justify-between gap-2 border-t border-line pt-2">
                <span>{g.rewardName}</span>
                <span className="text-sm"><Badge tone={GRANT_STATUS[g.status].tone}>{GRANT_STATUS[g.status].label}</Badge> {g.expiresAt && g.status === 'available' && `até ${formatDate(g.expiresAt, active.timezone)}`}</span>
              </li>
            ))}
          </ul>
          {!c.programs.length && !c.grants.length && !c.balances.length && <p className="text-muted">Nenhum benefício ainda.</p>}
        </Panel>
        {can('loyalty.adjust') && !c.anonymized && c.programs.length + c.balances.filter((b) => b.live).length > 0 && <Panel title="Ajustar saldo"><Adjustment customer={c} onDone={refresh} /></Panel>}
          </div>
          <div className="grid gap-6 *:min-w-0">
        <Panel title="Compras"><Purchases customerId={id} onChange={refresh} /></Panel>
          </div>
        </div>
      )}
      {view === 'activity' && <Panel title="Atividades"><History key={version} id={id} version={version} onChange={refresh} /></Panel>}
      {view === 'messages' && <Messages id={c.id} />}
      {view === 'preferences' && <Preferences customer={c} editable={manage} onChange={refresh} />}
    </>
  );
}
