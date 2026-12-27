'use client';
import {
  calculateEarning, type CashbackRules, cashbackRules, DEFAULT_CASHBACK_RULES, DEFAULT_POINTS_RULES, type PointsRules, pointsRules, type Program, summarizeValueRules,
  type Unit, type ValueType,
} from '@club/contracts';
import { Button, Checkbox, Dialog, Failure, Notice, Panel, SelectField, TextField } from '@club/ui';
import { api, useAction } from '@club/ui/client';
import { formatValue, HundredthsField } from '@club/ui/money';
import { useState } from 'react';
import { UnitPicker } from '@/lib/fields';

const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
type Rules = PointsRules & CashbackRules;
const pick = (type: ValueType, rules: Rules) => (type === 'points' ? pointsRules : cashbackRules).safeParse(rules);

export function ValueEditor({ type, program, units, onClose }: { type: ValueType; program: Program | null; units: Unit[]; onClose: (changed: boolean) => void }) {
  const points = type === 'points';
  const [name, setName] = useState(program?.name ?? (points ? 'Pontos' : 'Cashback'));
  const [rules, setRules] = useState<Rules>({
    ...DEFAULT_POINTS_RULES, ...DEFAULT_CASHBACK_RULES, ...(points ? DEFAULT_POINTS_RULES : DEFAULT_CASHBACK_RULES), ...((program?.draft ?? program?.published)?.rules as Partial<Rules> | undefined),
  });
  const [review, setReview] = useState(false);
  const action = useAction();
  const set = (patch: Partial<Rules>) => setRules((r) => ({ ...r, ...patch }));
  const number = (key: keyof Rules) => ({
    type: 'number', value: (rules[key] as number | null) ?? '', error: action.field(`rules.${key}`),
    onChange: (e: { target: { value: string } }) => set({ [key]: e.target.value === '' ? null : Number(e.target.value) }),
  });
  const money = (key: keyof Rules) => ({ value: rules[key] as number | null, onChange: (v: number | null) => set({ [key]: v }), error: action.field(`rules.${key}`) });
  const optionalAmount = (key: 'maxPerPurchase' | 'maxPerDay', label: string) => points
    ? <TextField label={`${label}, em pontos`} min={1} placeholder="Sem limite" {...number(key)} />
    : <HundredthsField label={`${label}, em reais`} placeholder="Sem limite" {...money(key)} />;
  const parsed = pick(type, rules);
  const summary = parsed.success ? summarizeValueRules(parsed.data) : null;
  const body = { type, name, rules: parsed.success ? parsed.data : rules };
  const save = () => (program ? api<Program>('PATCH', `/tenant/programs/${program.id}`, body) : api<Program>('POST', '/tenant/programs', body));

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <Panel title={program ? `Editar ${program.name}` : points ? 'Novo programa de pontos' : 'Novo programa de cashback'}>
        <form className="grid gap-5" noValidate onSubmit={(e) => { e.preventDefault(); if (parsed.success) void action.run(async () => { await save(); onClose(true); }); }}>
          <TextField label="Nome do programa" value={name} onChange={(e) => setName(e.target.value)} error={action.field('name')} />
          <h3>Quanto o cliente ganha</h3>
          <div className="grid gap-5 sm:grid-cols-2">
            {points ? (
              <>
                <TextField label="Pontos ganhos" min={1} max={1000} {...number('points')} />
                <HundredthsField label="A cada quantos reais" {...money('perCents')} />
              </>
            ) : (
              <>
                <SelectField label="Forma de cálculo" value={rules.mode} onChange={(e) => set({ mode: e.target.value as CashbackRules['mode'] })}>
                  <option value="percent">Percentual da compra</option><option value="fixed">Valor fixo por compra</option>
                </SelectField>
                <HundredthsField key={rules.mode} label={rules.mode === 'percent' ? 'Percentual devolvido' : 'Valor por compra, em reais'} {...money('value')} />
              </>
            )}
            <HundredthsField label="Compra mínima, em reais" {...money('minPurchaseCents')} hint="Conta só o que foi pago em itens elegíveis." />
            <SelectField label="Arredondamento" value={rules.rounding} onChange={(e) => set({ rounding: e.target.value as Rules['rounding'] })}>
              <option value="down">Para baixo</option><option value="nearest">Para o mais próximo</option>
            </SelectField>
            {optionalAmount('maxPerPurchase', 'Máximo por compra')}
            {optionalAmount('maxPerDay', 'Máximo por dia')}
          </div>
          {points && (
            <fieldset>
              <legend className="font-medium">Dias com pontos multiplicados (opcional)</legend>
              <div className="grid grid-cols-2 sm:grid-cols-4">
                {WEEKDAYS.map((d, i) => <Checkbox key={d} label={d} checked={rules.bonusWeekdays.includes(i)} onChange={(e) => set({ bonusWeekdays: e.target.checked ? [...rules.bonusWeekdays, i] : rules.bonusWeekdays.filter((x) => x !== i) })} />)}
              </div>
              {rules.bonusWeekdays.length > 0 && <TextField label="Multiplicar por" min={2} max={10} {...number('bonusMultiplier')} />}
            </fieldset>
          )}
          <h3>Prazos e uso</h3>
          <div className="grid gap-5 sm:grid-cols-2">
            <TextField label="Liberar depois de quantos dias" min={0} max={365} {...number('holdDays')} hint="Use o prazo de devolução da loja. Zero libera na hora." />
            <TextField label="Validade, em dias" min={1} max={3650} placeholder="Não vence" {...number('validityDays')} />
            <TextField label="Tempo mínimo de cadastro, em dias" min={0} max={3650} {...number('minMembershipDays')} />
            {points ? <TextField label="Mínimo de pontos para trocar" min={1} {...number('minRedeem')} /> : (
              <>
                <HundredthsField label="Uso mínimo, em reais" {...money('minRedeem')} />
                <HundredthsField label="Máximo da compra pago com cashback, em %" {...money('maxUseBps')} />
              </>
            )}
          </div>
          <div>
            {!points && <Checkbox label="Dar cashback também sobre a parte paga com cashback" checked={rules.earnOnCredit} onChange={(e) => set({ earnOnCredit: e.target.checked })} />}
            <Checkbox label="Pedir o código do cartão para usar" checked={rules.requireCustomerCode} onChange={(e) => set({ requireCustomerCode: e.target.checked })} hint="O cliente precisa mostrar o código atual no celular." />
            <Checkbox label="Acumular junto com outros programas" checked={rules.allowStacking} onChange={(e) => set({ allowStacking: e.target.checked })} hint="Para somar benefícios na mesma compra, ligue esta opção em todos os programas envolvidos. Desligada, vale o programa publicado há mais tempo." />
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <UnitPicker label="Onde ganha" value={rules.accrualUnits} units={units} onChange={(accrualUnits) => set({ accrualUnits })} error={action.field('rules.accrualUnits')} />
            <UnitPicker label="Onde pode usar" value={rules.redemptionUnits} units={units} onChange={(redemptionUnits) => set({ redemptionUnits })} error={action.field('rules.redemptionUnits')} />
          </div>
          <Failure error={action.error} />
          <div className="flex flex-wrap gap-3">
            <Button busy={action.busy} disabled={!summary || !name.trim()} onClick={() => setReview(true)}>Revisar e publicar</Button>
            <Button type="submit" tone="secondary" busy={action.busy} disabled={!summary}>Salvar rascunho</Button>
            <Button tone="secondary" disabled={action.busy} onClick={() => onClose(false)}>Voltar</Button>
          </div>
        </form>
      </Panel>
      <div className="grid gap-4 lg:sticky lg:top-8">
        <h2>Como o cliente vê</h2>
        {parsed.success && summary ? (
          <>
            <div className="rounded-xl border-l-8 border-gold bg-paper p-5 ring-1 ring-line">
              <p>Uma compra de R$ 100,00 gera</p>
              <p className="font-display text-3xl font-bold">{formatValue(type, 10_000 < parsed.data.minPurchaseCents ? 0 : calculateEarning(parsed.data, 10_000, -1))}</p>
            </div>
            <ul className="grid list-disc gap-1 pl-5">{summary.map((l) => <li key={l}>{l}</li>)}</ul>
          </>
        ) : <Notice tone="warn">{parsed.error?.issues[0]?.message ?? 'Revise os valores'}. Corrija para ver a prévia e publicar.</Notice>}
      </div>
      <Dialog title="Publicar estas regras?" open={review} onClose={() => setReview(false)}>
        <div className="grid gap-4">
          {summary && <ul className="grid list-disc gap-1 pl-5">{summary.map((l) => <li key={l}>{l}</li>)}</ul>}
          {program?.published && <p>Os saldos já conquistados mantêm o vencimento. As próximas compras seguem estas regras.</p>}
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
