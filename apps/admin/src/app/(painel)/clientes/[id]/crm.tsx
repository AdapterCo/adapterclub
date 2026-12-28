'use client';
import { type CustomerDetail, type CustomerNote, formatCents, type Tag } from '@club/contracts';
import { Button, Dialog, Failure, Loading, Notice, Panel, SelectField, TextArea, TextField } from '@club/ui';
import { api, formatDate, formatDateTime, useAction, useApi } from '@club/ui/client';
import Link from 'next/link';
import { useState } from 'react';
import { useSession } from '@/lib/session';

type Props = { customer: CustomerDetail; onChange: () => void };

export function Tags({ customer: c, onChange }: Props) {
  const { can } = useSession();
  const manage = can('customer.manage');
  const all = useApi<Tag[]>(manage ? '/tenant/tags' : null);
  const action = useAction();
  const assign = (tagId: string, assigned: boolean) => action.run(async () => { await api('POST', `/tenant/customers/${c.id}/tags`, { tagId, assigned }); onChange(); });
  const free = all.data?.filter((t) => t.status === 'active' && !t.rule && !c.tags.some((x) => x.id === t.id)) ?? [];
  return (
    <Panel title="Etiquetas">
      {!c.tags.length && <p className="text-muted">Nenhuma etiqueta.</p>}
      <ul className="flex flex-wrap gap-2">
        {c.tags.map((t) => (
          <li key={t.id} className="flex min-h-11 items-center gap-1 rounded-lg bg-pad-soft px-3 font-medium">{t.name}{t.automatic && <span className="text-sm font-normal"> (automática)</span>}
            {manage && !t.automatic && <button type="button" aria-label={`Retirar etiqueta ${t.name}`} disabled={action.busy} onClick={() => void assign(t.id, false)} className="-mr-3 grid size-11 place-items-center text-xl">×</button>}
          </li>
        ))}
      </ul>
      {free.length > 0 && <div className="mt-4 max-w-xs"><SelectField label="Colocar etiqueta" value="" disabled={action.busy} onChange={(e) => e.target.value && void assign(e.target.value, true)}><option value="">Escolha</option>{free.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</SelectField></div>}
      <Failure error={action.error ?? all.error} />
    </Panel>
  );
}

export function Metrics({ customer: { metrics: m, referral } }: { customer: CustomerDetail }) {
  const rows: [string, string][] = [
    ['Recência', m.daysSinceActivity === null ? 'Ainda não veio' : m.daysSinceActivity === 0 ? 'Hoje' : `${m.daysSinceActivity} ${m.daysSinceActivity === 1 ? 'dia' : 'dias'} sem vir`],
    ['Frequência', `${m.activitiesLastYear} em 12 meses, ${m.activities} no total`], ['Compras', String(m.purchases)],
    ['Total gasto', `${formatCents(m.spentLastYearCents)} em 12 meses, ${formatCents(m.spentCents)} no total`], ['Ticket médio', m.averageTicketCents === null ? 'Sem compras' : formatCents(m.averageTicketCents)],
  ];
  return (
    <Panel title="Relacionamento">
      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
        {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted">{k}</dt><dd>{v}</dd></div>)}
        <dt className="text-muted">Origem</dt><dd>{referral.referredBy ? <>Indicação de <Link href={`/clientes/${referral.referredBy.id}`}>{referral.referredBy.name}</Link></> : 'Entrou direto'}</dd>
        <dt className="text-muted">Indicações feitas</dt><dd>{referral.made}, {referral.rewarded} com benefício</dd>
      </dl>
      <p className="mt-3 text-sm text-muted">Visita e compra no mesmo atendimento contam uma vez. Compras estornadas por inteiro não contam.</p>
    </Panel>
  );
}

export function Preferences({ customer: c, editable, onChange }: Props & { editable: boolean }) {
  const { active } = useSession();
  const action = useAction();
  const [text, setText] = useState(c.preferences);
  const [saved, setSaved] = useState(false);
  return (
    <div className="grid items-start gap-x-12 gap-y-8 *:min-w-0 lg:grid-cols-2">
      <Panel title="Preferências do cliente">
        {editable ? (
          <form className="grid gap-3" noValidate onSubmit={(e) => { e.preventDefault(); setSaved(false); void action.run(async () => { await api('PATCH', `/tenant/customers/${c.id}`, { preferences: text }); setSaved(true); onChange(); }); }}>
            <TextArea label="O que lembrar no atendimento" rows={3} value={text} onChange={(e) => setText(e.target.value)} hint="Por exemplo, horário ou serviço preferido. Todos que atendem conseguem ler." error={action.field('preferences')} />
            <Failure error={action.error} />
            {saved && <Notice tone="ok">Preferências salvas.</Notice>}
            <Button type="submit" tone="secondary" busy={action.busy} className="justify-self-start">Salvar preferências</Button>
          </form>
        ) : <p className="whitespace-pre-line break-words">{c.preferences || 'Nenhuma anotada.'}</p>}
      </Panel>
      <Panel title="Comunicação e termos">
        <p><strong>{c.marketing ? 'Aceita receber promoções.' : 'Não aceita receber promoções.'}</strong> Só o próprio cliente muda isso, pelo cartão.</p>
        <ul className="mt-3 text-sm">{c.consents.map((k) => (
          <li key={k.purpose + k.channel + k.grantedAt} className="border-t border-line py-2">{k.purpose === 'marketing' ? 'Promoções' : 'Termos do programa'}: aceito em {formatDateTime(k.grantedAt, active.timezone)}{k.revokedAt && `, retirado em ${formatDateTime(k.revokedAt, active.timezone)}`}</li>
        ))}</ul>
      </Panel>
    </div>
  );
}

export function Notes({ id }: { id: string }) {
  const { active } = useSession();
  const { data, error, reload } = useApi<CustomerNote[]>(`/tenant/customers/${id}/notes`);
  const [body, setBody] = useState('');
  const action = useAction();
  return (
    <Panel title="Notas internas">
      <form className="grid gap-3" noValidate onSubmit={(e) => { e.preventDefault(); void action.run(async () => { await api('POST', `/tenant/customers/${id}/notes`, { body }); setBody(''); reload(); }); }}>
        <TextArea label="Nova nota" rows={2} value={body} onChange={(e) => setBody(e.target.value)} hint="Só a equipe com acesso ao cadastro lê. O cliente pode pedir uma cópia. Evite dados de saúde e outros dados sensíveis." error={action.field('body')} />
        <Failure error={action.error ?? error} />
        <Button type="submit" tone="secondary" busy={action.busy} disabled={!body.trim()} className="justify-self-start">Salvar nota</Button>
      </form>
      {!data && !error && <Loading />}
      <ul className="mt-4">
        {data?.map((n) => (
          <li key={n.id} className="border-t border-line py-3">
            <p className="whitespace-pre-line break-words">{n.body}</p>
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted"><span>{n.author}, {formatDateTime(n.createdAt, active.timezone)}</span>
              <button type="button" className="min-h-11 font-semibold text-danger underline underline-offset-4" disabled={action.busy} onClick={() => void action.run(async () => { await api('POST', `/tenant/customers/${id}/notes/${n.id}/remove`); reload(); })}>Apagar nota</button></div>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function PersonalData({ customer: c, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const copy = useAction();
  const remove = useAction();
  return (
    <Panel title="Dados pessoais">
      <p className="text-muted">Use para atender pedidos do cliente sobre os próprios dados.</p>
      <Failure error={copy.error} />
      <div className="mt-4 flex flex-wrap gap-3">
        <Button tone="secondary" busy={copy.busy} onClick={() => void copy.run(async () => {
          const data = await api('GET', `/tenant/customers/${c.id}/data`);
          const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
          Object.assign(document.createElement('a'), { href: url, download: `dados-do-cliente-${formatDate(new Date().toISOString()).replaceAll('/', '-')}.json` }).click();
          URL.revokeObjectURL(url);
        })}>Baixar cópia dos dados</Button>
        <Button tone="danger" onClick={() => { remove.clear(); setOpen(true); }}>Excluir dados pessoais</Button>
      </div>
      <Dialog title="Excluir dados pessoais?" open={open} onClose={() => setOpen(false)}>
        <form className="grid gap-4" noValidate onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          void remove.run(async () => { await api('POST', `/tenant/customers/${c.id}/anonymize`, { confirm: f.get('confirm'), reason: f.get('reason') }); setOpen(false); onChange(); });
        }}>
          <p>Nome, telefone, e-mail, nascimento, preferências, notas e etiquetas de <strong>{c.name}</strong> são apagados. Saldos, recompensas e cupons deixam de poder ser usados. Compras e lançamentos continuam nos relatórios, sem identificação.</p>
          <p><strong>Não dá para desfazer.</strong></p>
          <TextField label="Motivo" name="reason" hint="Não escreva dados do cliente: o motivo fica na auditoria." error={remove.field('reason')} />
          <TextField label="Digite EXCLUIR para confirmar" name="confirm" autoComplete="off" error={remove.field('confirm')} />
          <Failure error={remove.error} />
          <div className="flex flex-wrap justify-end gap-3"><Button tone="secondary" onClick={() => setOpen(false)}>Voltar</Button><Button type="submit" tone="danger" busy={remove.busy}>Excluir dados</Button></div>
        </form>
      </Dialog>
    </Panel>
  );
}
