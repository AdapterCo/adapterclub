'use client';
import { exampleValues, type MessageTemplate, renderTemplate, type TemplateInput, templateInput, VARIABLES } from '@club/contracts';
import { Badge, Button, Failure, Loading, Notice, Panel, SelectField, TextArea, TextField } from '@club/ui';
import { api, useAction, useApi } from '@club/ui/client';
import { useState } from 'react';
import { Bubble, useRefresh } from '@/lib/messaging';
import { TEMPLATE_STATUS } from '@/lib/options';
import { useSession } from '@/lib/session';

const STARTERS: TemplateInput[] = [
  { name: 'Sentimos sua falta', category: 'marketing', body: 'Olá {{nome}}, faz tempo que você não aparece na {{empresa}}. Que tal marcar uma visita esta semana? Seu cartão está em {{link}} e continua valendo.' },
  { name: 'Aniversário', category: 'marketing', body: 'Olá {{nome}}, a {{empresa}} deseja um feliz aniversário! Passe aqui para comemorar com a gente.' },
  { name: 'Recompensa entregue', category: 'utility', body: 'Olá {{nome}}, confirmamos a entrega de {{beneficio}} na unidade {{unidade}} em {{data}}. Se não foi você, fale com a {{empresa}} pelo atendimento.' },
  { name: 'Benefício perto de vencer', category: 'utility', body: 'Olá {{nome}}, seu benefício na {{empresa}} vence em breve: {{beneficio}}, até {{data}}. Veja no cartão: {{link}} a qualquer hora.' },
];

function Editor({ template, onClose }: { template: (TemplateInput & { id?: string; status?: string }) | null; onClose: (saved: boolean) => void }) {
  const { active } = useSession();
  const [f, setF] = useState<TemplateInput>({ name: template?.name ?? '', category: template?.category ?? 'marketing', body: template?.body ?? '' });
  const action = useAction();
  const parsed = templateInput.safeParse(f);
  const versioned = template?.id && template.status !== 'draft';
  return (
    <div className="grid items-start gap-x-12 gap-y-8 *:min-w-0 lg:grid-cols-[minmax(0,1fr)_24rem]">
      <Panel title={template?.id ? `Editar ${template.name}` : 'Novo modelo'}>
        <form className="grid gap-5" noValidate onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => { await (template?.id ? api('PATCH', `/tenant/message-templates/${template.id}`, f) : api('POST', '/tenant/message-templates', f)); onClose(true); });
        }}>
          {versioned && <Notice>O texto enviado para análise não muda. Salvar cria uma nova versão, que passa por análise de novo.</Notice>}
          <TextField label="Nome do modelo" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} error={action.field('name')} />
          <SelectField label="Tipo" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value as TemplateInput['category'] })} hint={f.category === 'marketing' ? 'Vai só a quem aceita promoções e sai com a frase de descadastro.' : 'Informa algo que o cliente já fez ou ganhou. Não pode ter convite nem oferta.'}>
            <option value="marketing">Oferta ou convite</option><option value="utility">Aviso sobre o benefício</option>
          </SelectField>
          <TextArea label="Mensagem" rows={6} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} hint="Comece e termine com texto, não com uma variável." error={action.field('body')} />
          <fieldset>
            <legend className="font-medium">Acrescentar ao fim</legend>
            <div className="mt-2 flex flex-wrap gap-2">{Object.entries(VARIABLES).map(([name, v]) => <button key={name} type="button" className="min-h-11 rounded-lg bg-paper px-3 text-sm ring-1 ring-inset ring-field hover:bg-pad-soft" onClick={() => setF({ ...f, body: `${f.body}{{${name}}}` })}>{v.label}</button>)}</div>
          </fieldset>
          {f.body.length > 9 && !parsed.success && <Notice tone="warn">{parsed.error.issues[0]?.message}.</Notice>}
          <Failure error={action.error} />
          <div className="flex flex-wrap gap-3">
            <Button type="submit" busy={action.busy} disabled={!parsed.success}>{versioned ? 'Salvar nova versão' : 'Salvar modelo'}</Button>
            <Button tone="secondary" disabled={action.busy} onClick={() => onClose(false)}>Voltar</Button>
          </div>
        </form>
      </Panel>
      <div className="grid gap-4 lg:sticky lg:top-8">
        <h2>Como o cliente recebe</h2>
        <Bubble text={renderTemplate(f.body, { ...exampleValues, empresa: active.tenantName }) || 'Escreva a mensagem'} footer={f.category === 'marketing'} />
      </div>
    </div>
  );
}

function Row({ t, onEdit, onChange }: { t: MessageTemplate; onEdit: () => void; onChange: () => void }) {
  const { active } = useSession();
  const action = useAction();
  const status = TEMPLATE_STATUS[t.status];
  const post = (name: string) => void action.run(async () => { await api('POST', `/tenant/message-templates/${t.id}/${name}`); onChange(); });
  return (
    <Panel title={`${t.name}, versão ${t.version}`} action={<Badge tone={status.tone}>{status.label}</Badge>}>
      <p className="mb-3 text-muted">{t.category === 'marketing' ? 'Oferta ou convite' : 'Aviso sobre o benefício'}</p>
      <Bubble text={t.body} footer={t.category === 'marketing'} />
      {t.statusReason && <p className="mt-3 font-medium text-danger">Motivo informado pelo WhatsApp: {t.statusReason === 'ACCOUNT_CHANGED' ? 'a conta conectada mudou' : t.statusReason}.</p>}
      {active.allUnits && t.status !== 'archived' && (
        <div className="mt-4 grid gap-3">
          <Failure error={action.error} />
          <div className="flex flex-wrap gap-3">
            {t.status === 'draft' && <Button busy={action.busy} onClick={() => post('submit')}>Enviar para análise</Button>}
            {t.status === 'pending' && <Button tone="secondary" busy={action.busy} onClick={() => post('sync')}>Verificar agora</Button>}
            <Button tone="secondary" onClick={onEdit}>{t.status === 'draft' ? 'Editar' : 'Criar nova versão'}</Button>
            <Button tone="secondary" busy={action.busy} onClick={() => post('archive')}>Arquivar</Button>
          </div>
        </div>
      )}
    </Panel>
  );
}

export function Templates() {
  const { active } = useSession();
  const { data, error, reload } = useApi<MessageTemplate[]>('/tenant/message-templates');
  const [editing, setEditing] = useState<{ template: (TemplateInput & { id?: string; status?: string }) | null } | null>(null);
  const [archived, setArchived] = useState(false);
  useRefresh(Boolean(data?.some((t) => t.status === 'pending')), reload);
  if (error) return <Failure error={error} />;
  if (!data) return <Loading />;
  if (editing) return <Editor template={editing.template} onClose={(saved) => { setEditing(null); if (saved) reload(); }} />;
  const hidden = data.filter((t) => t.status === 'archived').length;
  const starters = STARTERS.filter((s) => !data.some((t) => t.name === s.name));
  return (
    <div className="grid gap-4 *:min-w-0">
      {active.allUnits && <Button className="justify-self-start" onClick={() => setEditing({ template: null })}>Criar modelo</Button>}
      {data.filter((t) => archived || t.status !== 'archived').map((t) => <Row key={t.id} t={t} onEdit={() => setEditing({ template: t })} onChange={reload} />)}
      {hidden > 0 && <Button tone="secondary" className="justify-self-start" onClick={() => setArchived(!archived)}>{archived ? 'Esconder arquivados' : `Mostrar arquivados (${hidden})`}</Button>}
      {active.allUnits && starters.length > 0 && (
        <Panel title="Comece por um texto pronto">
          <ul>{starters.map((s) => (
            <li key={s.name} className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-3">
              <span className="min-w-0 flex-1 basis-60"><strong>{s.name}</strong><span className="block text-sm text-muted">{s.body}</span></span>
              <Button tone="secondary" aria-label={`Usar texto ${s.name}`} onClick={() => setEditing({ template: s })}>Usar texto</Button>
            </li>
          ))}</ul>
        </Panel>
      )}
    </div>
  );
}
