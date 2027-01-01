'use client';
import type { AlertKind, PrivacyRequestItem, ReviewAlert } from '@club/contracts';
import { Button, Dialog, Failure, Loading, PageHeader, Panel, SelectField, TextArea, TextField } from '@club/ui';
import { api, formatDateTime, useAction, useApi } from '@club/ui/client';
import Link from 'next/link';
import { useState } from 'react';
import { PRIVACY_TYPE } from '@/lib/options';
import { Denied, useSession } from '@/lib/session';

const count = (a: ReviewAlert) => (typeof a.data.count === 'number' ? a.data.count : 0);
const ALERT: Record<AlertKind, (a: ReviewAlert) => string> = {
  frequent_visits: (a) => `${count(a)} visitas em 24 horas para o mesmo cliente`, manual_accrual: (a) => `${count(a)} créditos manuais em 24 horas para o mesmo cliente`,
  bulk_adjustments: (a) => `${count(a)} ajustes em 24 horas pela mesma pessoa da equipe`, repeated_redemptions: (a) => `${count(a)} resgates em 24 horas pelo mesmo cliente`,
  self_referral: (a) => (a.data.reason === 'repeated_account' ? 'Indicou alguém que já tinha participado do clube' : 'Indicou uma conta com os mesmos dados'), referral_burst: (a) => `${count(a)} cadastros em 24 horas pelo mesmo link de indicação`,
  device_change: () => 'Cartão passou para outro celular. Confirme com o cliente se foi ele que pediu',
};

function Alerts() {
  const { active } = useSession();
  const [status, setStatus] = useState('open');
  const { data, error, reload } = useApi<ReviewAlert[]>(`/tenant/alerts?status=${status}`);
  const [closing, setClosing] = useState<{ alert: ReviewAlert; status: 'confirmed' | 'dismissed' } | null>(null);
  const [note, setNote] = useState('');
  const action = useAction();
  const start = (alert: ReviewAlert, to: 'confirmed' | 'dismissed') => { setNote(''); action.clear(); setClosing({ alert, status: to }); };
  return (
    <Panel title="Atividades para revisar">
      <p className="text-muted">Sinais fora do comum. Nada é bloqueado e nenhum saldo muda sozinho.</p>
      <div className="my-4 max-w-xs"><SelectField label="Situação dos alertas" value={status} onChange={(e) => setStatus(e.target.value)}><option value="open">Abertos</option><option value="confirmed">Irregularidade confirmada</option><option value="dismissed">Sem irregularidade</option></SelectField></div>
      <Failure error={error} retry={reload} />
      {!data && !error && <Loading />}
      {data && !data.length && <p>{status === 'open' ? 'Nada para revisar agora.' : 'Nenhum alerta nesta situação.'}</p>}
      <ul>
        {data?.map((a) => (
          <li key={a.id} className="grid gap-2 border-t border-line py-3">
            <span><strong>{ALERT[a.kind](a)}</strong><span className="block text-sm text-muted">{a.customer && <Link href={`/clientes/${a.customer.id}`}>{a.customer.name}</Link>}{a.customer && a.staff && ', por '}{a.staff}, {formatDateTime(a.createdAt, active.timezone)}{a.note && `. ${a.note}`}</span></span>
            {a.status === 'open' && <span className="flex flex-wrap gap-3"><Button tone="secondary" onClick={() => start(a, 'dismissed')}>Está tudo certo</Button><Button tone="danger" onClick={() => start(a, 'confirmed')}>Confirmar irregularidade</Button></span>}
          </li>
        ))}
      </ul>
      <Dialog title={closing?.status === 'confirmed' ? 'Confirmar irregularidade' : 'Encerrar revisão'} open={closing !== null} onClose={() => setClosing(null)}>
        <form className="grid gap-4" noValidate onSubmit={(e) => { e.preventDefault(); void action.run(async () => { await api('PATCH', `/tenant/alerts/${closing!.alert.id}`, { status: closing!.status, note }); setClosing(null); reload(); }); }}>
          {closing?.status === 'confirmed' && <p>Isto registra a conclusão. Para corrigir saldos, use o ajuste ou o estorno no perfil do cliente.</p>}
          <TextField label="O que você verificou" value={note} onChange={(e) => setNote(e.target.value)} error={action.field('note')} />
          <Failure error={action.error} />
          <Button type="submit" busy={action.busy} disabled={note.trim().length < 3}>Registrar conclusão</Button>
        </form>
      </Dialog>
    </Panel>
  );
}

function Requests() {
  const { active } = useSession();
  const [status, setStatus] = useState('open');
  const { data, error, reload } = useApi<PrivacyRequestItem[]>(`/tenant/privacy-requests?status=${status}`);
  const [answering, setAnswering] = useState<PrivacyRequestItem | null>(null);
  const action = useAction();
  return (
    <Panel title="Pedidos sobre dados pessoais">
      <div className="mb-4 max-w-xs"><SelectField label="Situação dos pedidos" value={status} onChange={(e) => setStatus(e.target.value)}><option value="open">Abertos</option><option value="done">Atendidos</option><option value="rejected">Recusados</option></SelectField></div>
      <Failure error={error} retry={reload} />
      {!data && !error && <Loading />}
      {data && !data.length && <p>{status === 'open' ? 'Nenhum pedido aberto.' : 'Nenhum pedido nesta situação.'}</p>}
      <ul>
        {data?.map((r) => (
          <li key={r.id} className="grid gap-2 border-t border-line py-3">
            <span><strong>{PRIVACY_TYPE[r.type]}</strong><span className="block text-sm text-muted"><Link href={`/clientes/${r.customer.id}`}>{r.customer.name}</Link>, {formatDateTime(r.createdAt, active.timezone)}</span></span>
            {r.details && <p>{r.details}</p>}
            {r.response && <p className="text-muted">Resposta: {r.response}</p>}
            {r.status === 'open' && <Button tone="secondary" className="justify-self-start" onClick={() => { action.clear(); setAnswering(r); }}>Responder</Button>}
          </li>
        ))}
      </ul>
      <Dialog title="Responder pedido" open={answering !== null} onClose={() => setAnswering(null)}>
        {answering && (
          <form className="grid gap-4" noValidate onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void action.run(async () => { await api('PATCH', `/tenant/privacy-requests/${answering.id}`, { status: f.get('status'), response: f.get('response') }); setAnswering(null); reload(); });
          }}>
            <p>{answering.type === 'deletion' ? 'Para atender, abra o perfil do cliente e use Excluir dados pessoais. O pedido é encerrado junto.' : 'Baixe a cópia ou corrija os dados no perfil do cliente antes de responder.'} <Link href={`/clientes/${answering.customer.id}`}>Abrir perfil</Link></p>
            <SelectField label="Resultado" name="status">{answering.type !== 'deletion' && <option value="done">Atendido</option>}<option value="rejected">Recusado, com justificativa</option></SelectField>
            <TextArea label="Resposta ao cliente" name="response" rows={3} error={action.field('response')} />
            <p className="text-sm text-muted">O cliente vê esta resposta no cartão.</p>
            <Failure error={action.error} />
            <Button type="submit" busy={action.busy}>Enviar resposta</Button>
          </form>
        )}
      </Dialog>
    </Panel>
  );
}

export default function PendingPage() {
  const { can } = useSession();
  if (!can('customer.manage')) return <Denied />;
  return (
    <>
      <PageHeader title="Pendências">Pedidos de clientes e atividades que precisam de uma decisão da equipe.</PageHeader>
      <div className="grid gap-6"><Requests />{can('audit.read') && <Alerts />}</div>
    </>
  );
}
