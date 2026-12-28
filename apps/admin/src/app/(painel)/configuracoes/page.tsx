'use client';
import { Button, Failure, Loading, Notice, PageHeader, Panel, SelectField, TextField } from '@club/ui';
import { api, useAction, useApi } from '@club/ui/client';
import { useState } from 'react';
import { SEGMENTS, TIMEZONES } from '@/lib/options';
import { Denied, useSession } from '@/lib/session';
import { WalletsPanel } from '@/lib/wallets';

type Tenant = { name: string; segment: string; timezone: string; contactEmail: string | null; contactPhone: string | null };

export default function SettingsPage() {
  const { active, can, reload } = useSession();
  const { data, error } = useApi<Tenant>('/tenant');
  const [saved, setSaved] = useState(false);
  const action = useAction();
  const publication = useAction();
  if (!can('tenant.manage')) return <Denied />;
  if (error) return <Failure error={error} />;
  if (!data) return <Loading />;
  const published = active.publicationStatus === 'published';
  return (
    <>
      <PageHeader title="Configurações" />
      <div className="grid items-start gap-x-12 gap-y-8 lg:grid-cols-2">
        <Panel title="Dados da empresa">
          <form className="grid gap-4" noValidate onSubmit={(e) => {
            e.preventDefault();
            const body = Object.fromEntries([...new FormData(e.currentTarget)].filter(([, v]) => v !== ''));
            setSaved(false);
            void action.run(async () => { await api('PATCH', '/tenant', body); setSaved(true); reload(); });
          }}>
            <TextField label="Nome do estabelecimento" name="name" defaultValue={data.name} required error={action.field('name')} />
            <SelectField label="Segmento" name="segment" defaultValue={data.segment}>{[...new Set([data.segment, ...SEGMENTS])].map((s) => <option key={s}>{s}</option>)}</SelectField>
            <SelectField label="Fuso horário" name="timezone" defaultValue={data.timezone} hint="Define o início e o fim do dia nos relatórios e limites diários.">{TIMEZONES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</SelectField>
            <TextField label="E-mail de contato" name="contactEmail" type="email" defaultValue={data.contactEmail ?? ''} error={action.field('contactEmail')} />
            <TextField label="Telefone de contato" name="contactPhone" type="tel" defaultValue={data.contactPhone ?? ''} error={action.field('contactPhone')} />
            <Failure error={action.error} />
            {saved && <Notice tone="ok">Alterações salvas.</Notice>}
            <Button type="submit" busy={action.busy} className="justify-self-start">Salvar alterações</Button>
          </form>
        </Panel>
        <div className="grid gap-6">
        <Panel title="Página do cliente">
          <div className="grid gap-4">
            <p>{published ? 'Publicada. Clientes podem entrar no clube pelo link.' : active.publicationStatus === 'paused' ? 'Pausada. Novos cadastros estão bloqueados; quem já participa continua vendo o cartão.' : 'Ainda não publicada.'}</p>
            <Failure error={publication.error} />
            <Button tone={published ? 'danger' : 'primary'} busy={publication.busy} className="justify-self-start" onClick={() => void publication.run(async () => {
              await api('POST', '/tenant/publication', { status: published ? 'paused' : 'published' });
              reload();
            })}>{published ? 'Pausar página' : 'Publicar página'}</Button>
          </div>
        </Panel>
        <WalletsPanel />
        </div>
      </div>
    </>
  );
}
