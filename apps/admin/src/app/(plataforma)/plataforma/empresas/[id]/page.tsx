'use client';
import { type ChannelState, type Feature, FEATURE_LABEL, FEATURES, LIMIT_LABEL, LIMITS, type Plan, type PlanLimits, type PlatformTenantDetail, SUBSCRIPTION_LABEL, SUBSCRIPTION_TRANSITIONS } from '@club/contracts';
import { Badge, Button, Dialog, Failure, Loading, Notice, PageHeader, Panel, SelectField, TextField } from '@club/ui';
import { api, formatDate, formatDateTime, useAction, useApi } from '@club/ui/client';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { Features, SUBSCRIPTION_TONE, UsageList } from '@/lib/plans';
import { plural, TENANT_STATUS } from '@/lib/tenants';

const CHANNEL: Record<ChannelState, [string, 'ok' | 'warn' | 'danger' | 'neutral']> = { disconnected: ['Desligado', 'neutral'], test: ['Em teste', 'warn'], live: ['Em uso', 'ok'], error: ['Com erro', 'danger'] };

function SubscriptionForm({ t, plans, onSaved }: { t: PlatformTenantDetail; plans: Plan[]; onSaved: () => void }) {
  const action = useAction();
  const [ends, setEnds] = useState(t.periodEnd ? 'keep' : 'never');
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const status = f.get('status');
      void action.run(async () => {
        await api('PATCH', `/platform/tenants/${t.id}/subscription`, {
          ...(f.get('planId') !== t.plan.id && { planId: f.get('planId') }), ...(status !== t.subscription && { status }), ...(ends === 'date' ? { periodEnd: f.get('periodEnd') } : ends === 'never' ? { periodEnd: null } : {}), reason: f.get('reason'),
        });
        onSaved();
      });
    }}>
      <SelectField label="Plano" name="planId" defaultValue={t.plan.id} error={action.field('planId')}>{plans.filter((p) => p.status === 'active' || p.id === t.plan.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</SelectField>
      <SelectField label="Situação da assinatura" name="status" defaultValue={t.subscription}>{[t.subscription, ...SUBSCRIPTION_TRANSITIONS[t.subscription]].map((s) => <option key={s} value={s}>{SUBSCRIPTION_LABEL[s]}</option>)}</SelectField>
      <SelectField label="Vencimento" value={ends} onChange={(e) => setEnds(e.target.value)}>{t.periodEnd && <option value="keep">Manter {formatDate(t.periodEnd, t.timezone)}</option>}<option value="never">Sem vencimento</option><option value="date">Escolher data</option></SelectField>
      {ends === 'date' && <TextField label="Vale até o fim do dia" name="periodEnd" type="date" error={action.field('periodEnd')} />}
      <TextField label="Motivo" name="reason" hint="Fica na auditoria, que a empresa também vê." error={action.field('reason')} />
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy}>Salvar assinatura</Button>
    </form>
  );
}

function OverridesForm({ t, onSaved }: { t: PlatformTenantDetail; onSaved: () => void }) {
  const action = useAction();
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const features: Partial<Record<Feature, boolean>> = {};
      for (const k of FEATURES) if (f.get(k)) features[k] = f.get(k) === 'on';
      const limits: PlanLimits = {};
      for (const l of LIMITS) { const v = (f.get(l) as string).trim(); if (v) limits[l] = Number(v); }
      void action.run(async () => { await api('PATCH', `/platform/tenants/${t.id}/subscription`, { overrides: { features, limits }, reason: f.get('reason') }); onSaved(); });
    }}>
      <p>Vale só para esta empresa e vence o que está no plano.</p>
      <div className="grid gap-3 sm:grid-cols-2">{FEATURES.map((k) => <SelectField key={k} label={FEATURE_LABEL[k]} name={k} defaultValue={k in t.overrides.features ? (t.overrides.features[k] ? 'on' : 'off') : ''}><option value="">Conforme o plano</option><option value="on">Liberado</option><option value="off">Bloqueado</option></SelectField>)}</div>
      <div className="grid gap-3 sm:grid-cols-2">{LIMITS.map((l) => <TextField key={l} label={LIMIT_LABEL[l]} name={l} type="number" min={0} inputMode="numeric" placeholder="Conforme o plano" defaultValue={t.overrides.limits[l] ?? ''} />)}</div>
      <TextField label="Motivo" name="reason" error={action.field('reason')} />
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy}>Salvar ajustes</Button>
    </form>
  );
}

type Open = 'subscription' | 'overrides' | 'support' | 'suspended' | 'active' | 'closed' | null;
const TITLE: Record<NonNullable<Open>, string> = { subscription: 'Alterar assinatura', overrides: 'Ajustes desta empresa', support: 'Consultar como suporte', suspended: 'Suspender empresa', active: 'Reativar empresa', closed: 'Encerrar empresa' };

export default function TenantPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { data: t, error, reload } = useApi<PlatformTenantDetail>(`/platform/tenants/${id}`);
  const plans = useApi<Plan[]>('/platform/plans');
  const [open, setOpen] = useState<Open>(null);
  const action = useAction();
  if (error) return <Failure error={error} retry={reload} />;
  if (!t) return <Loading />;
  const saved = () => { setOpen(null); reload(); };
  const show = (what: Open) => { action.clear(); setOpen(what); };
  return (
    <>
      <p className="mb-3"><Link href="/plataforma">Voltar às empresas</Link></p>
      <PageHeader title={t.name}>{t.segment}. Cadastrada em {formatDate(t.createdAt)}.</PageHeader>
      <div className="grid items-start gap-x-12 gap-y-8 *:min-w-0 lg:grid-cols-2">
        <Panel title="Situação">
          <div className="grid gap-3">
            <p><Badge tone={TENANT_STATUS[t.status]?.[1]}>{TENANT_STATUS[t.status]?.[0] ?? t.status}</Badge> {t.suspendedBy === 'billing' ? 'Suspensa pela assinatura.' : t.suspendedBy === 'platform' && 'Suspensa pela administração.'}</p>
            <p>Nos últimos 30 dias, {plural(t.activity.visits30, 'visita', 'visitas')} e {plural(t.activity.purchases30, 'compra', 'compras')}. {t.activity.lastActivityAt ? `Última atividade em ${formatDateTime(t.activity.lastActivityAt, t.timezone)}.` : 'Sem atividade de clientes.'}</p>
            <div className="flex flex-wrap gap-3">
              {(t.status === 'active' || t.status === 'trial') && <Button tone="danger" onClick={() => show('suspended')}>Suspender</Button>}
              {(t.status === 'suspended' || t.status === 'closed') && <Button tone="secondary" onClick={() => show('active')}>Reativar</Button>}
              {t.status !== 'closed' && <Button tone="danger" onClick={() => show('closed')}>Encerrar</Button>}
              <Link href={`/plataforma/auditoria?empresa=${t.id}`} className="flex min-h-11 items-center">Ver auditoria</Link>
            </div>
          </div>
        </Panel>
        <Panel title="Assinatura">
          <div className="grid gap-3">
            <p className="flex flex-wrap items-center gap-2"><strong>{t.plan.name}</strong><Badge tone={SUBSCRIPTION_TONE[t.subscription]}>{SUBSCRIPTION_LABEL[t.subscription]}</Badge></p>
            <p>{t.periodEnd ? `Vence em ${formatDate(t.periodEnd, t.timezone)}.` : 'Sem vencimento.'} {t.graceUntil && `Tolerância até ${formatDate(t.graceUntil, t.timezone)}.`}</p>
            <Features features={t.features} />
            <div className="flex flex-wrap gap-3"><Button tone="secondary" onClick={() => show('subscription')}>Alterar assinatura</Button><Button tone="secondary" onClick={() => show('overrides')}>Ajustar recursos</Button></div>
          </div>
        </Panel>
        <Panel title="Uso"><UsageList usage={t.usage} /></Panel>
        <Panel title="Recursos externos">
          <ul className="divide-y divide-line">{t.channels.map((c) => <li key={c.name} className="flex flex-wrap items-center justify-between gap-3 py-2"><span>{c.name}{!c.homologated && <span className="block text-sm text-muted">Não homologado</span>}</span><Badge tone={CHANNEL[c.state][1]}>{CHANNEL[c.state][0]}</Badge></li>)}</ul>
        </Panel>
        <Panel title="Suporte">
          <div className="grid gap-3">
            {t.support ? <><Notice tone="warn">Consulta aberta até {formatDateTime(t.support.expiresAt)}: {t.support.reason}</Notice><Button className="justify-self-start" onClick={() => router.push('/')}>Ir para o painel da empresa</Button></>
              : <p>Para ver o painel desta empresa, informe o motivo. O acesso é só de leitura, tem prazo e aparece na auditoria dela.</p>}
            {!t.support && t.status !== 'closed' && <Button tone="secondary" className="justify-self-start" onClick={() => show('support')}>Consultar como suporte</Button>}
          </div>
        </Panel>
      </div>
      <Dialog title={open ? TITLE[open] : ''} open={open !== null} onClose={() => setOpen(null)}>
        {open === 'subscription' && plans.data && <SubscriptionForm t={t} plans={plans.data} onSaved={saved} />}
        {open === 'overrides' && <OverridesForm t={t} onSaved={saved} />}
        {open === 'support' && (
          <form className="grid gap-4" noValidate onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void action.run(async () => { await api('POST', `/platform/tenants/${t.id}/support-access`, { reason: f.get('reason'), minutes: Number(f.get('minutes')) }); router.push('/'); }); }}>
            <TextField label="Motivo da consulta" name="reason" hint="Use o número do chamado. Não escreva dados de clientes." error={action.field('reason')} />
            <SelectField label="Duração" name="minutes" defaultValue="30"><option value="15">15 minutos</option><option value="30">30 minutos</option><option value="60">1 hora</option><option value="120">2 horas</option></SelectField>
            <Failure error={action.error} />
            <Button type="submit" busy={action.busy}>Abrir consulta</Button>
          </form>
        )}
        {(open === 'suspended' || open === 'active' || open === 'closed') && (
          <form className="grid gap-4" noValidate onSubmit={(e) => { e.preventDefault(); const reason = new FormData(e.currentTarget).get('reason'); void action.run(async () => { await api('PATCH', `/platform/tenants/${t.id}/status`, { status: open, reason }); saved(); }); }}>
            <p>{open === 'suspended' ? 'A empresa passa a só consultar e exportar. Os clientes continuam vendo seus cartões.' : open === 'closed' ? 'A equipe perde o acesso e o cartão sai do ar. Nenhum dado é apagado.' : 'A empresa volta a operar, se a assinatura permitir.'}</p>
            <TextField label="Motivo" name="reason" error={action.field('reason')} />
            <Failure error={action.error} />
            <Button type="submit" tone={open === 'active' ? 'primary' : 'danger'} busy={action.busy}>{TITLE[open]}</Button>
          </form>
        )}
      </Dialog>
    </>
  );
}
