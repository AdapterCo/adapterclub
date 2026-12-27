'use client';
import { formatMinute, type MessageTemplate, type MessagingChannel, type MessagingSettingsInput, NOTIFICATION_KINDS, NOTIFICATIONS, variablesIn } from '@club/contracts';
import { Badge, Button, Failure, Loading, Notice, Panel, SelectField, TextField } from '@club/ui';
import { api, useAction, useApi } from '@club/ui/client';
import { useState } from 'react';
import { useSession } from '@/lib/session';

function Connection({ channel, onChange }: { channel: MessagingChannel; onChange: () => void }) {
  const { can, active } = useSession();
  const action = useAction();
  const c = channel.connection;
  const manage = can('integration.manage') && active.allUnits;
  const post = (path: string) => void action.run(async () => { await api('POST', `/tenant/messaging/${path}`); onChange(); });
  return (
    <Panel title="Conta de WhatsApp" action={<Badge tone={c?.status === 'active' ? 'ok' : c ? 'danger' : 'neutral'}>{!c ? 'Não conectada' : c.status === 'active' ? 'Conectada' : c.status === 'error' ? 'Com problema' : 'Desligada'}</Badge>}>
      {c && <p>{c.displayPhone}</p>}
      {channel.provider === 'off' && <p className="text-muted">Quem administra o sistema precisa ligar o WhatsApp neste ambiente.</p>}
      {channel.provider !== 'off' && !manage && <p className="text-muted">Só quem tem a permissão Conectar o WhatsApp, em todas as unidades, muda a conta.</p>}
      <Failure error={action.error} />
      {manage && channel.provider === 'dev' && c?.status !== 'active' && <Button className="mt-4" busy={action.busy} onClick={() => post('connection/simulator')}>Conectar simulador</Button>}
      {manage && channel.provider === 'cloud' && (
        <form className="mt-4 grid gap-4" noValidate onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const body = Object.fromEntries(new FormData(form));
          void action.run(async () => { await api('PUT', '/tenant/messaging/connection', body); form.reset(); onChange(); });
        }}>
          <p className="text-muted">Copie os dados do seu app no painel da Meta. O token é guardado cifrado e não aparece de novo.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label="Telefone, como aparece ao cliente" name="displayPhone" error={action.field('displayPhone')} />
            <TextField label="Identificação do número de telefone" name="phoneNumberId" inputMode="numeric" error={action.field('phoneNumberId')} />
            <TextField label="Identificação da conta do WhatsApp Business" name="wabaId" inputMode="numeric" error={action.field('wabaId')} />
            <TextField label="Token de acesso permanente" name="accessToken" type="password" autoComplete="off" error={action.field('accessToken')} />
          </div>
          <Button type="submit" busy={action.busy} className="justify-self-start">{c ? 'Trocar conta' : 'Conectar WhatsApp'}</Button>
        </form>
      )}
      {manage && c?.status === 'active' && <Button tone="danger" className="mt-4" busy={action.busy} onClick={() => post('connection/disable')}>Desligar envios</Button>}
    </Panel>
  );
}

const minutes = (value: string) => { const [h, m] = value.split(':').map(Number); return (h ?? 0) * 60 + (m ?? 0); };
const number = (v: string) => (v === '' ? Number.NaN : Number(v));
const shown = (n: number) => (Number.isNaN(n) ? '' : n);

function Rules({ channel, onChange }: { channel: MessagingChannel; onChange: () => void }) {
  const templates = useApi<MessageTemplate[]>('/tenant/message-templates');
  const [s, setS] = useState<MessagingSettingsInput>(channel.settings);
  const [saved, setSaved] = useState(false);
  const action = useAction();
  const set = (patch: Partial<MessagingSettingsInput>) => { setSaved(false); setS((old) => ({ ...old, ...patch })); };
  if (templates.error) return <Failure error={templates.error} />;
  if (!templates.data) return <Loading />;
  const usable = (kind: keyof typeof NOTIFICATIONS) => templates.data!.filter((t) => t.id === s.notifications[kind] || (t.status === 'approved' && t.category === 'utility' && variablesIn(t.body).every((v) => (NOTIFICATIONS[kind].variables as readonly string[]).includes(v))));
  return (
    <Panel title="Regras de envio">
      <form className="grid gap-5" noValidate onSubmit={(e) => { e.preventDefault(); setSaved(false); void action.run(async () => { await api('PUT', '/tenant/messaging/settings', s); setSaved(true); onChange(); }); }}>
        <div className="grid gap-5 sm:grid-cols-2">
          <TextField label="Não enviar ofertas a partir de" type="time" value={formatMinute(s.quietStart)} onChange={(e) => set({ quietStart: minutes(e.target.value) })} error={action.field('quietStart')} />
          <TextField label="Voltar a enviar às" type="time" value={formatMinute(s.quietEnd)} onChange={(e) => set({ quietEnd: minutes(e.target.value) })} hint="Horários iguais desligam o silêncio." error={action.field('quietEnd')} />
          <TextField label="Ofertas por cliente em 7 dias" type="number" min={1} max={7} value={shown(s.weeklyCap)} onChange={(e) => set({ weeklyCap: number(e.target.value) })} hint="Soma campanhas e automações." error={action.field('weeklyCap')} />
          <TextField label="Envios por minuto" type="number" min={1} max={1000} value={shown(s.perMinute)} onChange={(e) => set({ perMinute: number(e.target.value) })} error={action.field('perMinute')} />
          <TextField label="Dias para contar o retorno" type="number" min={1} max={30} value={shown(s.attributionDays)} onChange={(e) => set({ attributionDays: number(e.target.value) })} hint="Vale para as próximas campanhas e para todas as automações." error={action.field('attributionDays')} />
        </div>
        <fieldset className="grid gap-4 sm:grid-cols-2">
          <legend className="mb-2 font-display font-semibold">Avisos automáticos ao cliente</legend>
          {NOTIFICATION_KINDS.map((kind) => (
            <SelectField key={kind} label={NOTIFICATIONS[kind].label} value={s.notifications[kind] ?? ''} onChange={(e) => set({ notifications: { ...s.notifications, [kind]: e.target.value || null } })} error={action.field(`notifications.${kind}`)}>
              <option value="">Não avisar</option>{usable(kind).map((t) => <option key={t.id} value={t.id}>{t.name}, versão {t.version}</option>)}
            </SelectField>
          ))}
        </fieldset>
        <p className="text-muted">Avisos usam modelos aprovados do tipo aviso, saem a qualquer hora e o cliente pode desligar no cartão.</p>
        <Failure error={action.error} />
        {saved && <Notice tone="ok">Regras salvas.</Notice>}
        <Button type="submit" busy={action.busy} className="justify-self-start">Salvar regras</Button>
      </form>
    </Panel>
  );
}

export function Channel({ channel, onChange }: { channel: MessagingChannel; onChange: () => void }) {
  const { active } = useSession();
  return (
    <div className="grid gap-4 *:min-w-0">
      <Connection channel={channel} onChange={onChange} />
      {active.allUnits ? <Rules channel={channel} onChange={onChange} /> : <Notice>As regras de envio valem para a empresa toda. Só quem atua em todas as unidades pode alterar.</Notice>}
    </div>
  );
}
