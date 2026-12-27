'use client';
import { type CustomerListItem, type Page, REFERRAL_REASON, type ReferralItem, type ReferralProgram, type ReferralStatus } from '@club/contracts';
import { Badge, Button, Dialog, Failure, Loading, PageHeader, Panel, SelectField, TextField } from '@club/ui';
import { api, formatDate, useAction, useApi, useIdempotencyKey } from '@club/ui/client';
import Link from 'next/link';
import { useState } from 'react';
import { REFERRAL_REWARD_STATUS, REFERRAL_STATUS } from '@/lib/options';
import { Denied, useSession } from '@/lib/session';
import { RulesEditor } from './rules';

const reasonText = (reason: string) => REFERRAL_REASON[reason] ?? reason;
type Operation = { referral: ReferralItem; kind: 'reject' | 'reverse' | 'referrer' };
const TITLE = { reject: 'Rejeitar indicação', reverse: 'Reverter indicação', referrer: 'Corrigir quem indicou' };
const NOTE = {
  reject: 'Ninguém recebe benefício por esta indicação.', reverse: 'O sistema desfaz o que ainda não foi usado. O que já foi usado em cupom ou recompensa fica registrado como mantido.',
  referrer: 'Só dá para corrigir antes da primeira visita ou compra. A mudança fica na auditoria.',
};

function OperationForm({ op, onDone }: { op: Operation; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [query, setQuery] = useState('');
  const [referrerId, setReferrer] = useState('');
  const found = useApi<Page<CustomerListItem>>(op.kind === 'referrer' && query.trim().length > 1 ? `/tenant/customers?limit=10&status=active&q=${encodeURIComponent(query.trim())}` : null);
  const action = useAction();
  const keys = useIdempotencyKey();
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const body = { reason, ...(op.kind === 'referrer' && { referrerId }) };
      void action.run(async () => { await api('POST', `/tenant/referrals/${op.referral.id}/${op.kind}`, body, keys.keyFor(JSON.stringify(body))); keys.done(); onDone(); });
    }}>
      <p>{NOTE[op.kind]}</p>
      {op.kind === 'referrer' && <TextField label="Buscar quem indicou" value={query} onChange={(e) => { setQuery(e.target.value); setReferrer(''); }} />}
      {found.data && (
        <SelectField label="Cliente" value={referrerId} onChange={(e) => setReferrer(e.target.value)} error={action.field('referrerId')}>
          <option value="">{found.data.items.length ? 'Escolha' : 'Nenhum cliente encontrado'}</option>
          {found.data.items.filter((c) => c.id !== op.referral.referred?.id).map((c) => <option key={c.id} value={c.id}>{c.name}, {c.phone}</option>)}
        </SelectField>
      )}
      <TextField label="Motivo" value={reason} onChange={(e) => setReason(e.target.value)} error={action.field('reason')} />
      <Failure error={action.error ?? found.error} />
      <Button type="submit" tone={op.kind === 'referrer' ? 'primary' : 'danger'} busy={action.busy} disabled={reason.trim().length < 3 || (op.kind === 'referrer' && !referrerId)}>{TITLE[op.kind]}</Button>
    </form>
  );
}

function Row({ r, onOperate, onChange }: { r: ReferralItem; onOperate: (kind: Operation['kind']) => void; onChange: () => void }) {
  const { active, can } = useSession();
  const action = useAction();
  const keys = useIdempotencyKey();
  const status = REFERRAL_STATUS[r.status];
  const paid = r.status === 'qualified' || r.status === 'rewarded';
  const day = (at: string) => formatDate(at, active.timezone);
  return (
    <li className="border-t border-line py-4">
      <div className="flex flex-wrap justify-between gap-2">
        <span><Link href={`/clientes/${r.referrer.id}`}>{r.referrer.name}</Link> indicou {r.referred ? <Link href={`/clientes/${r.referred.id}`}>{r.referred.name}</Link> : 'alguém que ainda não se cadastrou'}</span>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>
      <p className="text-sm text-muted">
        Link aberto em {day(r.createdAt)}.{r.associatedAt && ` Cadastro em ${day(r.associatedAt)}.`}{r.qualifiedAt && ` ${r.qualifyingType === 'purchase' ? 'Compra' : 'Visita'} confirmada, qualificada em ${day(r.qualifiedAt)}.`}
        {r.status === 'pending' && r.pendingUntil && ` Benefício liberado a partir de ${day(r.pendingUntil)}.`}{r.reason && ` Motivo: ${reasonText(r.reason)}.`}
      </p>
      {r.rewards.length > 0 && <ul className="mt-2 text-sm">{r.rewards.map((w) => (
        <li key={w.beneficiary}>{w.beneficiary === 'referrer' ? 'Quem indicou' : 'Quem foi indicado'}: {w.label} <Badge tone={REFERRAL_REWARD_STATUS[w.status].tone}>{REFERRAL_REWARD_STATUS[w.status].label}</Badge>{w.reason && ` ${reasonText(w.reason)}.`}</li>
      ))}</ul>}
      <Failure error={action.error} />
      {can('loyalty.adjust') && (
        <div className="mt-3 flex flex-wrap gap-3">
          {(r.status === 'associated' || r.status === 'pending') && <Button tone="secondary" onClick={() => onOperate('referrer')}>Corrigir quem indicou</Button>}
          {['captured', 'associated', 'pending'].includes(r.status) && <Button tone="secondary" onClick={() => onOperate('reject')}>Rejeitar</Button>}
          {paid && r.rewards.some((w) => w.status === 'skipped') && <Button tone="secondary" busy={action.busy} onClick={() => void action.run(async () => { await api('POST', `/tenant/referrals/${r.id}/retry`, {}, keys.keyFor(r.id)); keys.done(); onChange(); })}>Tentar conceder de novo</Button>}
          {paid && <Button tone="danger" onClick={() => onOperate('reverse')}>Reverter</Button>}
        </div>
      )}
    </li>
  );
}

function List() {
  const [status, setStatus] = useState<ReferralStatus | ''>('');
  const [version, setVersion] = useState(0);
  const [op, setOp] = useState<Operation | null>(null);
  const { data, error, reload } = useApi<Page<ReferralItem>>(`/tenant/referrals?_=${version}${status && `&status=${status}`}`);
  const [more, setMore] = useState<{ items: ReferralItem[]; next: string | null } | null>(null);
  const action = useAction();
  const refresh = () => { setOp(null); setMore(null); setVersion((v) => v + 1); };
  const cursor = more ? more.next : data?.nextCursor;
  const items = [...(data?.items ?? []), ...(more?.items ?? [])];
  return (
    <Panel title="Indicações">
      <div className="mb-4 max-w-xs">
        <SelectField label="Situação" value={status} onChange={(e) => { setStatus(e.target.value as ReferralStatus); setMore(null); }}>
          <option value="">Todas</option>{Object.entries(REFERRAL_STATUS).map(([v, s]) => <option key={v} value={v}>{s.label}</option>)}
        </SelectField>
      </div>
      <Failure error={error ?? action.error} retry={reload} />
      {!data && !error && <Loading />}
      {data && !items.length && <p className="text-muted">{status ? 'Nenhuma indicação nesta situação.' : 'Nenhuma indicação ainda. Com o programa ativo, cada cliente encontra o próprio link no cartão.'}</p>}
      <ul>{items.map((r) => <Row key={r.id} r={r} onOperate={(kind) => setOp({ referral: r, kind })} onChange={refresh} />)}</ul>
      {cursor && <Button tone="secondary" busy={action.busy} onClick={() => void action.run(async () => {
        const page = await api<Page<ReferralItem>>('GET', `/tenant/referrals?cursor=${cursor}${status && `&status=${status}`}`);
        setMore({ items: [...(more?.items ?? []), ...page.items], next: page.nextCursor });
      })}>Mostrar mais</Button>}
      <Dialog title={op ? TITLE[op.kind] : ''} open={op !== null} onClose={() => setOp(null)}>{op && <OperationForm op={op} onDone={refresh} />}</Dialog>
    </Panel>
  );
}

export default function ReferralsPage() {
  const { can } = useSession();
  const { data, error, reload } = useApi<{ program: ReferralProgram | null }>('/tenant/referrals/program');
  const [editing, setEditing] = useState(false);
  const action = useAction();
  if (!can('customer.read')) return <Denied />;
  if (error) return <Failure error={error} retry={reload} />;
  if (!data) return <Loading />;
  if (editing) return <RulesEditor program={data.program} onClose={(changed) => { setEditing(false); if (changed) reload(); }} />;
  const { program } = data;
  const manage = can('campaign.manage');
  return (
    <>
      <PageHeader title="Indicações">Clientes convidam pelo próprio link. O benefício só sai depois da primeira visita ou compra de quem foi indicado.</PageHeader>
      <div className="grid gap-6">
        {program ? (
          <Panel title="Programa" action={<Badge tone={program.active ? 'ok' : 'warn'}>{program.active ? 'Ativo' : 'Pausado'}</Badge>}>
            <ul className="grid list-disc gap-1 pl-5">{program.summary.map((l) => <li key={l}>{l}</li>)}</ul>
            {program.rules.terms && <p className="mt-3 whitespace-pre-line text-muted">{program.rules.terms}</p>}
            <Failure error={action.error} />
            {manage && (
              <div className="mt-4 flex flex-wrap gap-3">
                <Button tone="secondary" onClick={() => setEditing(true)}>Editar regras</Button>
                <Button tone="secondary" busy={action.busy} onClick={() => void action.run(async () => { await api('PATCH', '/tenant/referrals/program', { active: !program.active }); reload(); })}>{program.active ? 'Pausar' : 'Retomar'}</Button>
              </div>
            )}
          </Panel>
        ) : (
          <div className="grid justify-items-center gap-4 rounded-xl border-2 border-dashed border-line p-8 text-center">
            <p className="text-muted">O programa de indicações ainda não existe. Defina o que cada lado ganha e o que confirma a indicação.</p>
            {manage && <Button onClick={() => setEditing(true)}>Criar programa de indicações</Button>}
          </div>
        )}
        <List />
      </div>
    </>
  );
}
