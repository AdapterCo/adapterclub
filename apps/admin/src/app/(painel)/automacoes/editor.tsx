'use client';
import {
  type Automation, type AutomationDefinition, automationInput, type AutomationTrigger, automationVariables, type Coupon, describeTrigger, type MessageTemplate, type Program, PROMOTIONAL_TRIGGERS,
  type Reward, SEGMENT_TEMPLATES, type Tag, type TriggerType, type Unit, VARIABLES, variablesIn,
} from '@club/contracts';
import { Button, Checkbox, Failure, Panel, SelectField, TextField } from '@club/ui';
import { api, useAction, useApi } from '@club/ui/client';
import { useState } from 'react';
import { Benefit, shown, toNumber } from '@/lib/benefit-editor';
import { FilterEditor } from '@/lib/filter-editor';
import { Bubble } from '@/lib/messaging';
import { TEMPLATE_STATUS } from '@/lib/options';

export type Choices = { programs: Program[]; coupons: Coupon[]; rewards: Reward[]; units: Unit[]; tags: Tag[]; templates: MessageTemplate[] };
export function useChoices(): { data: Choices | null; error: ReturnType<typeof useApi>['error'] } {
  const programs = useApi<Program[]>('/tenant/programs');
  const coupons = useApi<Coupon[]>('/tenant/coupons');
  const rewards = useApi<Reward[]>('/tenant/rewards');
  const units = useApi<Unit[]>('/tenant/units');
  const tags = useApi<Tag[]>('/tenant/tags');
  const templates = useApi<MessageTemplate[]>('/tenant/message-templates');
  const ready = programs.data && coupons.data && rewards.data && units.data && tags.data && templates.data;
  return {
    error: programs.error ?? coupons.error ?? rewards.error ?? units.error ?? tags.error ?? templates.error,
    data: ready ? { programs: programs.data!, coupons: coupons.data!, rewards: rewards.data!, units: units.data!, tags: tags.data!, templates: templates.data! } : null,
  };
}

export type Starter = { name: string; trigger: AutomationTrigger };
export const STARTERS: Starter[] = [
  { name: 'Boas-vindas', trigger: { type: 'customer_joined' } }, { name: 'Trazer de volta', trigger: { type: 'inactive', days: 60 } }, { name: 'Aniversário', trigger: { type: 'birthday', daysBefore: 0 } },
  { name: 'Benefício perto de vencer', trigger: { type: 'benefit_expiring', days: 7 } }, { name: 'Obrigado por voltar', trigger: { type: 'returned', days: 60 } },
];
const TRIGGER: Record<TriggerType, string> = {
  customer_joined: 'Alguém entra no clube', activity: 'Visita ou compra confirmada', inactive: 'Cliente fica sem vir', returned: 'Cliente volta depois de um tempo', near_reward: 'Falta pouco para a recompensa',
  reward_earned: 'Recompensa conquistada por carimbos', benefit_expiring: 'Benefício perto de vencer', referral_qualified: 'Indicação confirmada', birthday: 'Aniversário',
};
function initial(type: TriggerType, stamps: Program[]): AutomationTrigger | null {
  switch (type) {
    case 'activity': return { type, event: 'any' };
    case 'inactive': case 'returned': return { type, days: 60 };
    case 'near_reward': return stamps[0] ? { type, programId: stamps[0].id, missing: 1 } : null;
    case 'benefit_expiring': return { type, days: 7 };
    case 'birthday': return { type, daysBefore: 0 };
    default: return { type };
  }
}
const BLANK: AutomationDefinition = { trigger: { type: 'customer_joined' }, conditions: null, templateId: null, benefit: { kind: 'none' }, tagId: null, cooldownDays: 0, startsOn: null, endsOn: null, maxPerCustomer: null, maxPerMonth: null };

export function Editor({ automation, starter, choices, onClose }: { automation: Automation | null; starter?: Starter; choices: Choices; onClose: (saved: boolean) => void }) {
  const [name, setName] = useState(automation?.name ?? starter?.name ?? '');
  const [d, setD] = useState<AutomationDefinition>(automation?.definition ?? { ...BLANK, ...(starter && { trigger: starter.trigger }) });
  const action = useAction();
  const set = (patch: Partial<AutomationDefinition>) => setD((old) => ({ ...old, ...patch }));
  const error = (field: string) => action.field(`definition.${field}`);
  const { trigger: t } = d;
  const stamps = choices.programs.filter((p) => p.type === 'stamp' && p.status === 'published');
  const allowed: string[] = automationVariables(t.type, d.benefit.kind);
  const templates = choices.templates.filter((m) => m.id === d.templateId || (['draft', 'pending', 'approved'].includes(m.status) && (m.category === 'marketing' || !PROMOTIONAL_TRIGGERS.includes(t.type)) && variablesIn(m.body).every((v) => allowed.includes(v))));
  const template = choices.templates.find((m) => m.id === d.templateId);
  const tags = choices.tags.filter((x) => x.rule === null && (x.status === 'active' || x.id === d.tagId));
  const parsed = automationInput.safeParse({ name, definition: d });
  // O modelo escolhido pode usar um dado que o novo gatilho ou benefício não fornece.
  const missing = template ? variablesIn(template.body).filter((v) => !allowed.includes(v)) : [];
  const filterOptions = { units: choices.units, programs: choices.programs, tags: choices.tags.filter((x) => x.status === 'active') };
  const problem = !parsed.success ? parsed.error.issues[0]?.message : missing.length ? 'O modelo usa um dado que esta automação não fornece' : null;
  return (
    <Panel title={automation ? `Editar ${automation.name}` : 'Nova automação'}>
      <form className="grid max-w-3xl gap-6" noValidate onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => { const body = { name, definition: d }; await (automation ? api('PATCH', `/tenant/automations/${automation.id}`, body) : api('POST', '/tenant/automations', body)); onClose(true); });
      }}>
        <TextField label="Nome da automação" value={name} onChange={(e) => setName(e.target.value)} hint="Aparece para o cliente no extrato quando há benefício." error={action.field('name')} />
        <fieldset className="grid gap-4">
          <legend className="mb-2 font-display font-semibold">Quando</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <SelectField label="O que acontece" value={t.type} onChange={(e) => { const next = initial(e.target.value as TriggerType, stamps); if (next) set({ trigger: next }); }}>
              {(Object.keys(TRIGGER) as TriggerType[]).filter((k) => k === t.type || initial(k, stamps)).map((k) => <option key={k} value={k}>{TRIGGER[k]}</option>)}
            </SelectField>
            {t.type === 'activity' && <SelectField label="Conta" value={t.event} onChange={(e) => set({ trigger: { ...t, event: e.target.value as 'any' } })}><option value="any">Visita ou compra</option><option value="visit">Só visita</option><option value="purchase">Só compra</option></SelectField>}
            {(t.type === 'inactive' || t.type === 'returned' || t.type === 'benefit_expiring') && <TextField label={t.type === 'benefit_expiring' ? 'Dias antes de vencer' : 'Dias sem vir'} type="number" min={1} value={shown(t.days)} onChange={(e) => set({ trigger: { ...t, days: toNumber(e.target.value) } })} error={error('trigger.days')} />}
            {t.type === 'birthday' && <TextField label="Dias antes" type="number" min={0} max={30} value={shown(t.daysBefore)} onChange={(e) => set({ trigger: { ...t, daysBefore: toNumber(e.target.value) } })} hint="Zero é no próprio dia." error={error('trigger.daysBefore')} />}
            {t.type === 'near_reward' && (
              <>
                <SelectField label="Programa" value={t.programId} onChange={(e) => set({ trigger: { ...t, programId: e.target.value } })} error={error('trigger.programId')}>{stamps.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</SelectField>
                <TextField label="Carimbos que faltam, no máximo" type="number" min={1} value={shown(t.missing)} onChange={(e) => set({ trigger: { ...t, missing: toNumber(e.target.value) } })} error={error('trigger.missing')} />
              </>
            )}
          </div>
          {parsed.success && <p className="text-muted">{describeTrigger(t, stamps.find((p) => t.type === 'near_reward' && p.id === t.programId)?.name)}.</p>}
          <Checkbox label="Só para alguns clientes" checked={d.conditions !== null} onChange={(e) => set({ conditions: e.target.checked ? SEGMENT_TEMPLATES[0]!.filter : null })} />
          {d.conditions && <FilterEditor value={d.conditions} onChange={(conditions) => set({ conditions })} options={filterOptions} error={(n) => action.field(n.replace('filter', 'definition.conditions'))} />}
        </fieldset>
        <fieldset className="grid gap-4">
          <legend className="mb-2 font-display font-semibold">O que fazer</legend>
          <SelectField label="Mensagem" value={d.templateId ?? ''} onChange={(e) => set({ templateId: e.target.value || null })} hint={PROMOTIONAL_TRIGGERS.includes(t.type) ? 'Este gatilho é um convite: usa modelo de oferta e só vai a quem aceita promoções.' : 'Aparecem os modelos que servem para este gatilho.'} error={error('templateId')}>
            <option value="">Não enviar</option>
            {templates.map((m) => <option key={m.id} value={m.id}>{m.name}, versão {m.version} ({TEMPLATE_STATUS[m.status].label.toLowerCase()})</option>)}
          </SelectField>
          {template && <Bubble text={template.body} footer={template.category === 'marketing'} />}
          <p className="text-sm text-muted">Dados disponíveis no texto: {allowed.map((v) => `{{${v}}} ${VARIABLES[v as keyof typeof VARIABLES].label.toLowerCase()}`).join('; ')}.</p>
          {t.type !== 'benefit_expiring' && <Benefit title="Benefício" value={d.benefit} onChange={(benefit) => set({ benefit })} options={choices} exclude={t.type === 'near_reward' || t.type === 'reward_earned' ? ['stamps'] : []} error={(n) => error(`benefit.${n}`)} />}
          {d.benefit.kind !== 'none' && <p className="text-muted">O benefício é concedido mesmo a quem não aceita promoções. Esses clientes veem no cartão, sem receber mensagem.</p>}
          {tags.length > 0 && <SelectField label="Etiqueta" value={d.tagId ?? ''} onChange={(e) => set({ tagId: e.target.value || null })} error={error('tagId')}><option value="">Nenhuma</option>{tags.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</SelectField>}
        </fieldset>
        <fieldset>
          <legend className="mb-2 font-display font-semibold">Limites</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField label="Intervalo por cliente, em dias" type="number" min={0} value={shown(d.cooldownDays)} onChange={(e) => set({ cooldownDays: toNumber(e.target.value) })} hint="Zero não limita." error={error('cooldownDays')} />
            <TextField label="Vezes por cliente" type="number" min={1} placeholder="Sem limite" value={d.maxPerCustomer ?? ''} onChange={(e) => set({ maxPerCustomer: e.target.value ? Number(e.target.value) : null })} error={error('maxPerCustomer')} />
            <TextField label="Vezes por mês, no total" type="number" min={1} placeholder="Sem limite" value={d.maxPerMonth ?? ''} onChange={(e) => set({ maxPerMonth: e.target.value ? Number(e.target.value) : null })} hint="Controla o custo dos benefícios." error={error('maxPerMonth')} />
            <div />
            <TextField label="Início (opcional)" type="date" value={d.startsOn ?? ''} onChange={(e) => set({ startsOn: e.target.value || null })} error={error('startsOn')} />
            <TextField label="Fim (opcional)" type="date" value={d.endsOn ?? ''} onChange={(e) => set({ endsOn: e.target.value || null })} error={error('endsOn')} />
          </div>
        </fieldset>
        {automation?.status === 'active' && <p className="text-muted">A nova regra vale para o que acontecer a partir de agora.</p>}
        {problem && <p className="font-medium text-warn">{problem}.</p>}
        <Failure error={action.error} />
        <div className="flex flex-wrap gap-3">
          <Button type="submit" busy={action.busy} disabled={problem !== null}>Salvar automação</Button>
          <Button tone="secondary" disabled={action.busy} onClick={() => onClose(false)}>Voltar</Button>
        </div>
      </form>
    </Panel>
  );
}
