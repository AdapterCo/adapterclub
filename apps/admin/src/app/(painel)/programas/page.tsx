'use client';
import { type Branding, DEFAULT_STAMP_RULES, type Program, type ProgramType, type Reward, stampRules, type StampRules, summarizeStampRules, type Unit } from '@club/contracts';
import { Badge, Button, buttonClass, Checkbox, Dialog, Failure, Loading, Notice, PageHeader, Panel, SelectField, StampRow, StoreCard, TextField } from '@club/ui';
import { api, useAction, useApi } from '@club/ui/client';
import Link from 'next/link';
import { useState } from 'react';
import { UnitPicker } from '@/lib/fields';
import { PROGRAM_STATUS } from '@/lib/options';
import { Denied, useSession } from '@/lib/session';
import { ValueEditor } from './value-editor';

const INTERVALS = [[0, 'Sem intervalo'], [60, '1 hora'], [240, '4 horas'], [720, '12 horas'], [1440, '1 dia'], [10080, '7 dias']] as const;

type StampProgram = Extract<Program, { type: 'stamp' }>;

function Editor({ program, rewards, units, branding, onClose }: { program: StampProgram | null; rewards: Reward[]; units: Unit[]; branding: Branding; onClose: (changed: boolean) => void }) {
  const { active } = useSession();
  const source = program?.draft ?? program?.published;
  const [name, setName] = useState(program?.name ?? 'Cartão fidelidade');
  const [rewardId, setRewardId] = useState(source?.rewardId ?? rewards[0]!.id);
  const [rules, setRules] = useState<StampRules>(source?.rules ?? DEFAULT_STAMP_RULES);
  const [review, setReview] = useState(false);
  const action = useAction();
  const set = (patch: Partial<StampRules>) => setRules({ ...rules, ...patch });
  const number = (key: keyof StampRules) => ({
    type: 'number', value: (rules[key] as number | null) ?? '', error: action.field(`rules.${key}`),
    onChange: (e: { target: { value: string } }) => set({ [key]: e.target.value === '' ? null : Number(e.target.value) }),
  });
  const rewardName = rewards.find((r) => r.id === rewardId)?.name ?? '';
  const valid = stampRules.safeParse(rules).success;
  const body = { type: 'stamp', name, rewardId, rules };
  const save = async () => program ? api<Program>('PATCH', `/tenant/programs/${program.id}`, body) : api<Program>('POST', '/tenant/programs', body);

  return (
    <div className="grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <Panel title={program ? `Editar ${program.name}` : 'Novo programa de carimbos'}>
        <form className="grid gap-5" noValidate onSubmit={(e) => { e.preventDefault(); void action.run(async () => { await save(); onClose(true); }); }}>
          <TextField label="Nome do programa" value={name} onChange={(e) => setName(e.target.value)} error={action.field('name')} />
          <SelectField label="Recompensa" value={rewardId} onChange={(e) => setRewardId(e.target.value)} error={action.field('rewardId')}>
            {rewards.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </SelectField>
          <div className="grid gap-5 sm:grid-cols-2">
            <TextField label="Carimbos para completar" min={2} max={50} {...number('target')} />
            <TextField label="Carimbos por visita" min={1} max={10} {...number('stampsPerVisit')} />
            <SelectField label="Intervalo mínimo entre visitas" value={rules.minIntervalMinutes} onChange={(e) => set({ minIntervalMinutes: Number(e.target.value) })} hint="Evita dois carimbos no mesmo atendimento.">
              {INTERVALS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </SelectField>
            <TextField label="Máximo de carimbos por dia" min={1} max={50} placeholder="Sem limite" {...number('maxStampsPerDay')} />
            <TextField label="Validade do cartão, em dias" min={1} max={3650} placeholder="Não vence" {...number('cycleValidityDays')} />
            <TextField label="Validade da recompensa, em dias" min={1} max={3650} placeholder="Não vence" {...number('rewardValidityDays')} />
            <TextField label="Tempo mínimo de cadastro, em dias" min={0} max={3650} {...number('minMembershipDays')} />
            <SelectField label="Carimbos que passarem da meta" value={rules.excess} onChange={(e) => set({ excess: e.target.value as StampRules['excess'] })}>
              <option value="carry">Vão para o próximo cartão</option><option value="discard">Não são aproveitados</option>
            </SelectField>
          </div>
          <div>
            <Checkbox label="Começar um novo cartão ao completar" checked={rules.repeatable} onChange={(e) => set({ repeatable: e.target.checked })} />
            <Checkbox label="Pedir o código do cartão para resgatar" checked={rules.requireCustomerCode} onChange={(e) => set({ requireCustomerCode: e.target.checked })} hint="O cliente precisa mostrar o código atual no celular." />
            <Checkbox label="Acumular junto com outros programas" checked={rules.allowStacking} onChange={(e) => set({ allowStacking: e.target.checked })} hint="Para somar benefícios na mesma visita ou compra, ligue esta opção em todos os programas envolvidos. Desligada, vale o programa publicado há mais tempo." />
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <UnitPicker label="Onde dá carimbo" value={rules.accrualUnits} units={units} onChange={(accrualUnits) => set({ accrualUnits })} error={action.field('rules.accrualUnits')} />
            <UnitPicker label="Onde pode resgatar" value={rules.redemptionUnits} units={units} onChange={(redemptionUnits) => set({ redemptionUnits })} error={action.field('rules.redemptionUnits')} />
          </div>
          <Failure error={action.error} />
          <div className="flex flex-wrap gap-3">
            <Button busy={action.busy} disabled={!valid || !name.trim()} onClick={() => setReview(true)}>Revisar e publicar</Button>
            <Button type="submit" tone="secondary" busy={action.busy}>Salvar rascunho</Button>
            <Button tone="secondary" disabled={action.busy} onClick={() => onClose(false)}>Voltar</Button>
          </div>
        </form>
      </Panel>
      <div className="grid gap-4 lg:sticky lg:top-8">
        <h2>Como o cliente vê</h2>
        {valid ? (
          <>
            <StoreCard name={active.tenantName} logoUrl={branding.logoUrl} primaryColor={branding.primaryColor}>
              <StampRow target={rules.target} progress={Math.min(2, rules.target - 1)} primaryColor={branding.primaryColor} secondaryColor={branding.secondaryColor} />
              <p>{name}: {rules.target} carimbos para {rewardName}</p>
            </StoreCard>
            <ul className="grid list-disc gap-1 pl-5">{summarizeStampRules(rules, rewardName).map((l) => <li key={l}>{l}</li>)}</ul>
          </>
        ) : <Notice tone="warn">Preencha a meta e os carimbos por visita com valores válidos para ver a prévia.</Notice>}
      </div>
      <Dialog title="Publicar estas regras?" open={review} onClose={() => setReview(false)}>
        <div className="grid gap-4">
          {valid && <ul className="grid list-disc gap-1 pl-5">{summarizeStampRules(rules, rewardName).map((l) => <li key={l}>{l}</li>)}</ul>}
          {program?.published && <p>Cartões em andamento terminam com as regras com que começaram. Os próximos usam estas.</p>}
          <Failure error={action.error} />
          <div className="flex flex-wrap justify-end gap-3">
            <Button tone="secondary" onClick={() => setReview(false)}>Continuar editando</Button>
            <Button busy={action.busy} onClick={() => void action.run(async () => {
              const saved = await save();
              await api('POST', `/tenant/programs/${saved.id}/publish`);
              onClose(true);
            })}>Publicar programa</Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}

export default function ProgramsPage() {
  const { can } = useSession();
  const programs = useApi<Program[]>('/tenant/programs');
  const rewards = useApi<Reward[]>('/tenant/rewards');
  const units = useApi<Unit[]>('/tenant/units');
  const branding = useApi<Branding>('/tenant/branding/current');
  const [editing, setEditing] = useState<Program | ProgramType | null>(null);
  const action = useAction();
  if (!can('campaign.manage')) return <Denied />;
  const error = programs.error ?? rewards.error ?? units.error ?? branding.error;
  if (error) return <Failure error={error} />;
  if (!programs.data || !rewards.data || !units.data || !branding.data) return <Loading />;
  const usable = rewards.data.filter((r) => r.status === 'active');

  if (editing) {
    const program = typeof editing === 'string' ? null : editing;
    const type = typeof editing === 'string' ? editing : editing.type;
    const shared = { units: units.data.filter((u) => u.status === 'active'), onClose: (changed: boolean) => { setEditing(null); if (changed) programs.reload(); } };
    return type === 'stamp'
      ? <Editor program={program as StampProgram | null} rewards={usable} branding={branding.data} {...shared} />
      : <ValueEditor type={type} program={program} {...shared} />;
  }
  return (
    <>
      <PageHeader title="Programas de fidelidade" action={
        <div className="flex flex-wrap gap-3">
          {usable.length > 0 && <Button onClick={() => setEditing('stamp')}>Criar programa de carimbos</Button>}
          <Button tone="secondary" onClick={() => setEditing('points')}>Criar programa de pontos</Button>
          <Button tone="secondary" onClick={() => setEditing('cashback')}>Criar programa de cashback</Button>
        </div>
      }>
        Carimbos por visita confirmada. Pontos e cashback por compra paga.
      </PageHeader>
      <div className="grid gap-4">
        <Failure error={action.error} />
        {!usable.length && <Panel><p className="mb-4">O cartão de carimbos entrega uma recompensa. Cadastre a primeira para criar um.</p><Link href="/recompensas" className={buttonClass()}>Cadastrar recompensa</Link></Panel>}
        {!programs.data.length && <p className="border-y border-line py-6 text-muted">Nenhum programa ainda. Escolha acima como o cliente será recompensado.</p>}
        {programs.data.map((p) => (
          <Panel key={p.id} title={p.name} action={<Badge tone={PROGRAM_STATUS[p.status]?.tone}>{PROGRAM_STATUS[p.status]?.label}</Badge>}>
            <ul className="grid list-disc gap-1 pl-5">{(p.published ?? p.draft)!.summary.map((l) => <li key={l}>{l}</li>)}</ul>
            {p.published && p.draft && <div className="mt-4"><Notice tone="warn">Há alterações em rascunho, ainda não publicadas.</Notice></div>}
            <div className="mt-4 flex flex-wrap gap-3">
              <Button tone="secondary" disabled={p.type === 'stamp' && !usable.length} onClick={() => setEditing(p)}>Editar</Button>
              {p.type === 'points' && <Link href="/recompensas" className={buttonClass('secondary')}>Recompensas para troca</Link>}
              {p.status !== 'draft' && (
                <Button tone="secondary" busy={action.busy} onClick={() => void action.run(async () => {
                  await api('PATCH', `/tenant/programs/${p.id}/status`, { status: p.status === 'published' ? 'paused' : 'published' });
                  programs.reload();
                })}>{p.status === 'published' ? 'Pausar' : 'Retomar'}</Button>
              )}
            </div>
          </Panel>
        ))}
      </div>
    </>
  );
}
