'use client';
import { type Campaign, type CampaignInput, campaignInput, type CampaignPreview, type CampaignRecipient, type Coupon, type MessageTemplate, type Page, reasonLabel, type Segment, variablesIn } from '@club/contracts';
import { Badge, Button, Dialog, Failure, Loading, Notice, Panel, SelectField, TextField } from '@club/ui';
import { api, formatDateTime, useAction, useApi } from '@club/ui/client';
import Link from 'next/link';
import { useState } from 'react';
import { Bubble, MessageBadge, people, Stats, toInstant, useRefresh } from '@/lib/messaging';
import { CAMPAIGN_STATUS, TEMPLATE_STATUS } from '@/lib/options';
import { useSession } from '@/lib/session';

type Choices = { templates: MessageTemplate[]; segments: Segment[]; coupons: Coupon[] };

function Editor({ campaign, choices, onClose }: { campaign: Campaign | null; choices: Choices; onClose: (saved: boolean) => void }) {
  const { active } = useSession();
  const templates = choices.templates.filter((t) => t.category === 'marketing' && (['draft', 'pending', 'approved'].includes(t.status) || t.id === campaign?.templateId));
  const [f, setF] = useState<CampaignInput>(campaign ?? { name: '', objective: '', templateId: templates.find((t) => t.status === 'approved')?.id ?? templates[0]!.id, segmentId: null, unitId: active.allUnits ? null : (active.units[0]?.id ?? null), couponCampaignId: null, maxRecipients: null });
  const [preview, setPreview] = useState<{ for: CampaignInput; data: CampaignPreview } | null>(null);
  const action = useAction();
  const test = useAction();
  const set = (patch: Partial<CampaignInput>) => setF((old) => ({ ...old, ...patch }));
  const template = templates.find((t) => t.id === f.templateId);
  const usesCoupon = template ? variablesIn(template.body).includes('cupom') : false;
  const error = (name: string) => action.field(name) ?? test.field(name);
  const parsed = campaignInput.safeParse(f);
  return (
    <div className="grid items-start gap-6 *:min-w-0 lg:grid-cols-[minmax(0,1fr)_24rem]">
      <Panel title={campaign ? `Editar ${campaign.name}` : 'Nova campanha'}>
        <form className="grid gap-5" noValidate onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => { await (campaign ? api('PATCH', `/tenant/campaigns/${campaign.id}`, f) : api('POST', '/tenant/campaigns', f)); onClose(true); });
        }}>
          <TextField label="Nome da campanha" value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="Quem não vem há dois meses" error={error('name')} />
          <TextField label="Objetivo (opcional)" value={f.objective} onChange={(e) => set({ objective: e.target.value })} hint="Para a equipe lembrar por que enviou. O cliente não vê." error={error('objective')} />
          <SelectField label="Modelo de mensagem" value={f.templateId} onChange={(e) => { const next = templates.find((t) => t.id === e.target.value)!; set({ templateId: next.id, ...(!variablesIn(next.body).includes('cupom') && { couponCampaignId: null }) }); }} error={error('templateId')}>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}, versão {t.version} ({TEMPLATE_STATUS[t.status].label.toLowerCase()})</option>)}
          </SelectField>
          {usesCoupon && (
            <SelectField label="Cupom" value={f.couponCampaignId ?? ''} onChange={(e) => set({ couponCampaignId: e.target.value || null })} hint="Se for individual, cada cliente recebe um código próprio." error={error('couponCampaignId')}>
              <option value="">Escolha</option>
              {choices.coupons.filter((c) => c.status === 'active' || c.id === f.couponCampaignId).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </SelectField>
          )}
          <div className="grid gap-5 sm:grid-cols-2">
            <SelectField label="Para quem" value={f.segmentId ?? ''} onChange={(e) => set({ segmentId: e.target.value || null })} hint="O grupo é calculado na hora do envio." error={error('segmentId')}>
              <option value="">Todos que aceitam promoções</option>
              {choices.segments.filter((s) => s.status === 'active' || s.id === f.segmentId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
            {(active.units.length > 1 || !active.allUnits) && (
              <SelectField label="Unidade" value={f.unitId ?? ''} onChange={(e) => set({ unitId: e.target.value || null })} hint="Só quem já visitou ou comprou nela." error={error('unitId')}>
                {active.allUnits && <option value="">Todas</option>}
                {active.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </SelectField>
            )}
            <TextField label="Máximo de clientes" type="number" min={1} placeholder="Sem limite" value={f.maxRecipients ?? ''} onChange={(e) => set({ maxRecipients: e.target.value ? Number(e.target.value) : null })} hint="Entram primeiro os mais recentes." error={error('maxRecipients')} />
          </div>
          <Failure error={action.error} />
          <div className="flex flex-wrap gap-3">
            <Button type="submit" busy={action.busy} disabled={!parsed.success || (usesCoupon && !f.couponCampaignId)}>Salvar rascunho</Button>
            <Button tone="secondary" disabled={action.busy} onClick={() => onClose(false)}>Voltar</Button>
          </div>
        </form>
      </Panel>
      <div className="grid gap-4 lg:sticky lg:top-8">
        <h2>Antes de enviar</h2>
        <Button tone="secondary" busy={test.busy} disabled={!f.templateId || (usesCoupon && !f.couponCampaignId)} onClick={() => void test.run(async () => setPreview({ for: f, data: await api('POST', '/tenant/campaigns/preview', { ...f, name: f.name.trim().length > 1 ? f.name : 'Prévia' }) }))}>Ver público e mensagem</Button>
        <Failure error={test.error} />
        {preview?.for === f && <Preview data={preview.data} />}
      </div>
    </div>
  );
}

function Preview({ data: p }: { data: CampaignPreview }) {
  return (
    <div className="grid gap-4" role="status">
      <Bubble text={p.text} footer />
      <p className="text-sm text-muted">Nome e cupom acima são exemplos.</p>
      <p><strong className="font-display text-2xl">{people(p.eligible)}</strong> {p.eligible === 1 ? 'recebe' : 'recebem'}, em cerca de {p.minutes === 1 ? '1 minuto' : `${p.minutes} minutos`}.</p>
      <p className="text-muted">{people(p.matched)} no público{p.withoutConsent > 0 && `, ${p.withoutConsent} sem aceitar promoções`}{p.overLimit > 0 && `, ${p.overLimit} acima do limite`}. O limite semanal por cliente é conferido no envio.</p>
      {p.warnings.map((w) => <Notice key={w} tone="warn">{w}</Notice>)}
    </div>
  );
}

function Approval({ campaign, onDone }: { campaign: Campaign; onDone: () => void }) {
  const { active } = useSession();
  const { data, error } = useApiPreview(campaign);
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [at, setAt] = useState('');
  const action = useAction();
  if (error) return <Failure error={error} />;
  if (!data) return <Loading />;
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      void action.run(async () => { await api('POST', `/tenant/campaigns/${campaign.id}/schedule`, { at: when === 'now' ? null : toInstant(at, active.timezone), confirm: true }); onDone(); });
    }}>
      <Preview data={data} />
      <SelectField label="Quando enviar" value={when} onChange={(e) => setWhen(e.target.value as 'now')}><option value="now">Agora</option><option value="later">Agendar</option></SelectField>
      {when === 'later' && <TextField label="Data e hora" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} hint="No horário da empresa." error={action.field('at')} />}
      <p>Seu nome fica registrado como quem aprovou. Mensagem enviada não pode ser recolhida.</p>
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy} disabled={when === 'later' && !at}>{when === 'now' ? `Aprovar e enviar para ${people(data.eligible)}` : 'Aprovar e agendar'}</Button>
    </form>
  );
}
/** Prévia da campanha salva, com o público deste momento. */
function useApiPreview(campaign: Campaign) {
  const action = useAction();
  const [data, setData] = useState<CampaignPreview | null>(null);
  const [asked, setAsked] = useState(false);
  if (!asked) {
    setAsked(true);
    const { name, objective, templateId, segmentId, unitId, couponCampaignId, maxRecipients } = campaign;
    queueMicrotask(() => void action.run(async () => setData(await api('POST', '/tenant/campaigns/preview', { name, objective, templateId, segmentId, unitId, couponCampaignId, maxRecipients }))));
  }
  return { data, error: action.error };
}

const FILTERS = { '': 'Todos', pending: 'Na fila', sent: 'Enviadas', delivered: 'Entregues', read: 'Lidas', failed: 'Falharam', suppressed: 'Não enviadas' };
function Recipients({ id }: { id: string }) {
  const { active } = useSession();
  const [status, setStatus] = useState('');
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const { data, error, reload } = useApi<Page<CampaignRecipient>>(`/tenant/campaigns/${id}/recipients?limit=25${status && `&status=${status}`}${cursor ? `&cursor=${cursor}` : ''}`);
  useRefresh(Boolean(data?.items.some((r) => r.status === 'pending' || r.status === 'sending')), reload);
  return (
    <div className="grid gap-4">
      <SelectField label="Mostrar" value={status} onChange={(e) => { setStatus(e.target.value); setCursors([]); }}>{Object.entries(FILTERS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</SelectField>
      <Failure error={error} />
      {!data && !error && <Loading />}
      {data && !data.items.length && <p className="text-muted">Ninguém nesta situação.</p>}
      <ul>{data?.items.map((r) => (
        <li key={r.id} className="border-b border-line py-2"><Link href={`/clientes/${r.customer.id}`}>{r.customer.name}</Link><MessageBadge status={r.status} reason={r.reason} />{r.sentAt && <span className="text-sm text-muted">{formatDateTime(r.sentAt, active.timezone)}</span>}</li>
      ))}</ul>
      <div className="flex gap-3">
        {cursors.length > 0 && <Button tone="secondary" onClick={() => setCursors(cursors.slice(0, -1))}>Anteriores</Button>}
        {data?.nextCursor && <Button tone="secondary" onClick={() => setCursors([...cursors, data.nextCursor!])}>Próximos</Button>}
      </div>
    </div>
  );
}

function Row({ c, onEdit, onChange, open }: { c: Campaign; onEdit: () => void; onChange: () => void; open: (kind: 'approve' | 'recipients' | 'cancel') => void }) {
  const { active, can } = useSession();
  const action = useAction();
  const act = (name: string) => void action.run(async () => { await api('PATCH', `/tenant/campaigns/${c.id}/status`, { action: name }); onChange(); });
  const status = CAMPAIGN_STATUS[c.status];
  const at = (label: string, value: string | null) => value && `${label} ${formatDateTime(value, active.timezone)}. `;
  return (
    <Panel title={c.name} action={<Badge tone={status.tone}>{status.label}</Badge>}>
      {c.objective && <p>{c.objective}</p>}
      <p className="text-muted">
        Modelo {c.templateName}. Para {c.segmentName ? `o segmento ${c.segmentName}` : 'todos que aceitam promoções'}{c.unitName && `, unidade ${c.unitName}`}{c.maxRecipients && `, até ${people(c.maxRecipients)}`}.{c.couponName && ` Cupom ${c.couponName}.`}
      </p>
      <p className="text-muted">{c.status === 'scheduled' ? at('Agendada para', c.scheduleAt) : at('Iniciada em', c.startedAt)}{at('Encerrada em', c.finishedAt)}</p>
      {c.status === 'failed' && <div className="mt-3"><Notice tone="danger">Não foi iniciada: {reasonLabel(c.statusReason)?.toLowerCase()}. Nada foi enviado.</Notice></div>}
      {c.startedAt && <div className="mt-4"><Stats stats={c.stats} days={c.attributionDays} /></div>}
      <div className="mt-4 grid gap-3">
        <Failure error={action.error} />
        <div className="flex flex-wrap gap-3">
          {c.status === 'draft' && <><Button onClick={() => open('approve')}>Revisar e enviar</Button><Button tone="secondary" onClick={onEdit}>Editar</Button></>}
          {c.status === 'scheduled' && <Button tone="secondary" busy={action.busy} onClick={() => act('unschedule')}>Voltar a rascunho</Button>}
          {c.status === 'running' && <Button tone="secondary" busy={action.busy} onClick={() => act('pause')}>Pausar</Button>}
          {c.status === 'paused' && <Button busy={action.busy} onClick={() => act('resume')}>Retomar</Button>}
          {c.startedAt && can('customer.read') && <Button tone="secondary" onClick={() => open('recipients')}>Ver clientes</Button>}
          {(c.status === 'completed' || c.status === 'running') && c.stats.failed > 0 && <Button tone="secondary" busy={action.busy} onClick={() => act('retry')}>Repetir falhas temporárias</Button>}
          {['draft', 'scheduled', 'running', 'paused'].includes(c.status) && <Button tone="danger" onClick={() => open('cancel')}>Cancelar campanha</Button>}
        </div>
      </div>
    </Panel>
  );
}

export function Campaigns() {
  const campaigns = useApi<Campaign[]>('/tenant/campaigns');
  const templates = useApi<MessageTemplate[]>('/tenant/message-templates');
  const segments = useApi<Segment[]>('/tenant/segments');
  const coupons = useApi<Coupon[]>('/tenant/coupons');
  const [editing, setEditing] = useState<Campaign | 'new' | null>(null);
  const [dialog, setDialog] = useState<{ kind: 'approve' | 'recipients' | 'cancel'; campaign: Campaign } | null>(null);
  const cancel = useAction();
  useRefresh(Boolean(campaigns.data?.some((c) => c.status === 'running' || c.status === 'scheduled')) && !dialog, campaigns.reload);
  const error = campaigns.error ?? templates.error ?? segments.error ?? coupons.error;
  if (error) return <Failure error={error} />;
  if (!campaigns.data || !templates.data || !segments.data || !coupons.data) return <Loading />;
  const choices = { templates: templates.data, segments: segments.data, coupons: coupons.data };
  const close = () => { setDialog(null); campaigns.reload(); };
  if (editing) return <Editor campaign={editing === 'new' ? null : editing} choices={choices} onClose={(saved) => { setEditing(null); if (saved) campaigns.reload(); }} />;
  const hasTemplate = templates.data.some((t) => t.category === 'marketing' && ['draft', 'pending', 'approved'].includes(t.status));
  return (
    <div className="grid gap-4 *:min-w-0">
      {hasTemplate ? <Button className="justify-self-start" onClick={() => setEditing('new')}>Criar campanha</Button> : <Notice>Para criar uma campanha, escreva antes um modelo de oferta em Modelos de mensagem.</Notice>}
      {!campaigns.data.length && hasTemplate && <p className="rounded-xl border-2 border-dashed border-line p-8 text-center text-muted">Nenhuma campanha ainda. Crie a primeira e veja quem recebe antes de enviar.</p>}
      {campaigns.data.map((c) => <Row key={c.id} c={c} onEdit={() => setEditing(c)} onChange={campaigns.reload} open={(kind) => { cancel.clear(); setDialog({ kind, campaign: c }); }} />)}
      <Dialog title={dialog?.kind === 'approve' ? `Enviar ${dialog.campaign.name}` : dialog?.kind === 'cancel' ? 'Cancelar esta campanha?' : `Clientes de ${dialog?.campaign.name ?? ''}`} open={dialog !== null} onClose={() => setDialog(null)}>
        {dialog?.kind === 'approve' && <Approval campaign={dialog.campaign} onDone={close} />}
        {dialog?.kind === 'recipients' && <Recipients id={dialog.campaign.id} />}
        {dialog?.kind === 'cancel' && (
          <div className="grid gap-4">
            <p>O que está na fila de <strong>{dialog.campaign.name}</strong> não será enviado. O que já saiu não volta. A campanha não pode ser reaberta.</p>
            <Failure error={cancel.error} />
            <div className="flex flex-wrap justify-end gap-3"><Button tone="secondary" onClick={() => setDialog(null)}>Voltar</Button><Button tone="danger" busy={cancel.busy} onClick={() => void cancel.run(async () => { await api('PATCH', `/tenant/campaigns/${dialog.campaign.id}/status`, { action: 'cancel' }); close(); })}>Cancelar campanha</Button></div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
