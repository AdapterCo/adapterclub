'use client';
import {
  type Coupon, type CouponCode, type CouponRules, couponRules, type CustomerListItem, DEFAULT_COUPON_RULES, describeCoupon, formatCents, type Page, type Segment, summarizeCoupon, type Unit,
} from '@club/contracts';
import { Badge, Button, Checkbox, Dialog, Failure, Loading, Notice, PageHeader, Panel, SelectField, TextArea, TextField } from '@club/ui';
import { api, useAction, useApi, useIdempotencyKey } from '@club/ui/client';
import { HundredthsField } from '@club/ui/money';
import { useState } from 'react';
import { UnitPicker } from '@/lib/fields';
import { COUPON_STATUS, REWARD_KIND } from '@/lib/options';
import { Denied, useSession } from '@/lib/session';

const day = (value: string) => value.split('-').reverse().join('/');

function Editor({ coupon, units, onClose }: { coupon: Coupon | null; units: Unit[]; onClose: (changed: boolean) => void }) {
  const [f, setF] = useState({
    name: coupon?.name ?? '', mode: coupon?.mode ?? 'public', code: '', startsOn: coupon?.startsOn ?? '', endsOn: coupon?.endsOn ?? '', maxUses: coupon?.maxUses?.toString() ?? '',
  });
  const [rules, setRules] = useState<CouponRules>({ ...DEFAULT_COUPON_RULES, ...coupon?.rules });
  const segments = useApi<Segment[]>('/tenant/segments');
  const action = useAction();
  const set = (patch: Partial<CouponRules>) => setRules((r) => ({ ...r, ...patch }));
  const discount = rules.kind.startsWith('discount');
  const parsed = couponRules.safeParse(rules);
  const body = {
    name: f.name, rules, startsOn: f.startsOn || null, endsOn: f.endsOn || null, maxUses: f.maxUses ? Number(f.maxUses) : null,
    ...(!coupon && { mode: f.mode, ...(f.mode === 'public' && { code: f.code }) }),
  };
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <Panel title={coupon ? `Editar ${coupon.name}` : 'Novo cupom'}>
        <form className="grid gap-5" noValidate onSubmit={(e) => {
          e.preventDefault();
          void action.run(async () => {
            await (coupon ? api('PATCH', `/tenant/coupons/${coupon.id}`, body) : api('POST', '/tenant/coupons', body));
            onClose(true);
          });
        }}>
          <TextField label="Nome da campanha" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Volta às aulas" error={action.field('name')} />
          {!coupon && (
            <div className="grid gap-5 sm:grid-cols-2">
              <SelectField label="Tipo de código" value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value as Coupon['mode'] })} hint={f.mode === 'public' ? 'Um código para divulgar a todos.' : 'Um código de uso único por pessoa.'}>
                <option value="public">Código público</option><option value="individual">Códigos individuais</option>
              </SelectField>
              {f.mode === 'public' && <TextField label="Código" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} placeholder="VOLTA10" autoComplete="off" error={action.field('code')} hint="De 4 a 20 letras e números. Não muda depois." />}
            </div>
          )}
          <div className="grid gap-5 sm:grid-cols-2">
            <SelectField label="Benefício" value={rules.kind} onChange={(e) => { const kind = e.target.value as CouponRules['kind']; set({ kind, value: kind.startsWith('discount') ? 1000 : null, maxDiscountCents: null }); }}>
              {Object.entries(REWARD_KIND).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </SelectField>
            {discount
              ? <HundredthsField key={rules.kind} label={rules.kind === 'discount_fixed' ? 'Desconto em reais' : 'Desconto em %'} value={rules.value} onChange={(value) => set({ value })} error={action.field('rules.value')} />
              : <TextField label="O que o cliente recebe" value={rules.item} onChange={(e) => set({ item: e.target.value })} placeholder="Café coado" error={action.field('rules.item')} />}
            {rules.kind === 'discount_percent' && <HundredthsField label="Desconto máximo, em reais" placeholder="Sem limite" value={rules.maxDiscountCents} onChange={(maxDiscountCents) => set({ maxDiscountCents })} error={action.field('rules.maxDiscountCents')} />}
            <HundredthsField label="Compra mínima, em reais" value={rules.minPurchaseCents} onChange={(v) => set({ minPurchaseCents: v ?? 0 })} error={action.field('rules.minPurchaseCents')} />
            <TextField label="Início (opcional)" type="date" value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value })} error={action.field('startsOn')} />
            <TextField label="Fim (opcional)" type="date" value={f.endsOn} onChange={(e) => setF({ ...f, endsOn: e.target.value })} error={action.field('endsOn')} />
            <TextField label="Limite total de usos" type="number" min={1} placeholder="Sem limite" value={f.maxUses} onChange={(e) => setF({ ...f, maxUses: e.target.value })} error={action.field('maxUses')} />
            <TextField label="Usos por cliente" type="number" min={1} placeholder="Sem limite" value={rules.maxPerCustomer ?? ''} onChange={(e) => set({ maxPerCustomer: e.target.value ? Number(e.target.value) : null })} error={action.field('rules.maxPerCustomer')} />
          </div>
          <SelectField label="Quem pode usar" value={rules.segmentId ?? ''} onChange={(e) => set({ segmentId: e.target.value || null })} error={action.field('rules.segmentId')} hint="O segmento é conferido na hora do uso.">
            <option value="">Todos os clientes</option>
            {segments.data?.filter((s) => s.status === 'active' || s.id === rules.segmentId).map((s) => <option key={s.id} value={s.id}>Só o segmento {s.name}</option>)}
          </SelectField>
          <TextArea label="Condições de uso (opcional)" rows={3} value={rules.terms} onChange={(e) => set({ terms: e.target.value })} error={action.field('rules.terms')} />
          <div>
            <Checkbox label="Permitir usar junto com cashback" checked={rules.allowCashback} onChange={(e) => set({ allowCashback: e.target.checked })} hint="O cupom é descontado antes do cashback." />
            <Checkbox label="A compra continua gerando pontos e cashback" checked={rules.earnsBenefits} onChange={(e) => set({ earnsBenefits: e.target.checked })} hint="O cálculo usa o valor já com desconto." />
            {(coupon?.mode ?? f.mode) === 'public' && <Checkbox label="Mostrar no cartão de quem pode usar" checked={rules.showInPortal} onChange={(e) => set({ showInPortal: e.target.checked })} />}
          </div>
          <UnitPicker label="Onde vale" value={rules.units} units={units} onChange={(v) => set({ units: v })} error={action.field('rules.units')} />
          {coupon && <p className="text-muted">Atendimentos já abertos terminam com a regra atual.</p>}
          <Failure error={action.error} />
          <div className="flex flex-wrap gap-3">
            <Button type="submit" busy={action.busy} disabled={!parsed.success || !f.name.trim()}>Salvar cupom</Button>
            <Button tone="secondary" disabled={action.busy} onClick={() => onClose(false)}>Voltar</Button>
          </div>
        </form>
      </Panel>
      <div className="grid gap-4 lg:sticky lg:top-8">
        <h2>Como o cliente vê</h2>
        {parsed.success ? (
          <div className="rounded-xl border-2 border-dashed border-ink bg-paper p-5">
            <p className="font-display text-xl font-bold">{describeCoupon(parsed.data)}</p>
            <p>{f.name || 'Nome da campanha'}</p>
            <ul className="mt-2 text-sm text-muted">{summarizeCoupon(parsed.data).map((l) => <li key={l}>{l}</li>)}</ul>
          </div>
        ) : <Notice tone="warn">{parsed.error.issues[0]?.message}. Corrija para ver a prévia e salvar.</Notice>}
      </div>
    </div>
  );
}

function Codes({ coupon, onIssued }: { coupon: Coupon; onIssued: () => void }) {
  const [version, setVersion] = useState(0);
  const { data, error } = useApi<Page<CouponCode>>(`/tenant/coupons/${coupon.id}/codes?limit=100&_=${version}`);
  const [quantity, setQuantity] = useState('1');
  const [query, setQuery] = useState('');
  const [customer, setCustomer] = useState('');
  const found = useApi<Page<CustomerListItem>>(query.trim().length > 1 ? `/tenant/customers?limit=10&status=active&q=${encodeURIComponent(query.trim())}` : null);
  const action = useAction();
  const keys = useIdempotencyKey();
  return (
    <div className="grid gap-4">
      {coupon.status !== 'ended' && (
        <form className="grid gap-4" noValidate onSubmit={(e) => {
          e.preventDefault();
          const body = customer ? { customerId: customer } : { quantity: Number(quantity) };
          void action.run(async () => {
            await api('POST', `/tenant/coupons/${coupon.id}/codes`, body, keys.keyFor(JSON.stringify(body)));
            keys.done();
            setVersion((v) => v + 1);
            onIssued();
          });
        }}>
          <TextField label="Buscar cliente (opcional)" value={query} onChange={(e) => { setQuery(e.target.value); setCustomer(''); }} hint="Com cliente, o cupom aparece no cartão dele e só ele pode usar." />
          {found.data && (
            <SelectField label="Cliente" value={customer} onChange={(e) => setCustomer(e.target.value)}>
              <option value="">{found.data.items.length ? 'Escolha' : 'Nenhum cliente encontrado'}</option>
              {found.data.items.map((c) => <option key={c.id} value={c.id}>{c.name}, {c.phone}</option>)}
            </SelectField>
          )}
          {!customer && !query && <TextField label="Quantidade de códigos avulsos" type="number" min={1} max={500} value={quantity} onChange={(e) => setQuantity(e.target.value)} error={action.field('quantity')} />}
          <Failure error={action.error ?? found.error} />
          <Button type="submit" busy={action.busy} disabled={Boolean(query) && !customer}>{customer ? 'Gerar código para o cliente' : 'Gerar códigos'}</Button>
        </form>
      )}
      <Failure error={error} />
      {!data && !error && <Loading />}
      {data && (
        <ul aria-label="Códigos gerados">
          {data.items.map((c) => (
            <li key={c.id} className="flex flex-wrap justify-between gap-2 border-b border-line py-2">
              <span className="font-semibold tracking-wide">{c.code}</span>
              <span className="text-sm text-muted">{c.customer ? c.customer.name : 'Avulso'}, {c.used ? 'usado ou em uso' : 'livre'}</span>
            </li>
          ))}
        </ul>
      )}
      {data?.nextCursor && <p className="text-muted">Mostrando os 100 códigos mais recentes.</p>}
    </div>
  );
}

export default function CouponsPage() {
  const { can } = useSession();
  const { data, error, reload } = useApi<Coupon[]>('/tenant/coupons');
  const units = useApi<Unit[]>('/tenant/units');
  const [editing, setEditing] = useState<Coupon | 'new' | null>(null);
  const [codes, setCodes] = useState<Coupon | null>(null);
  const [ending, setEnding] = useState<Coupon | null>(null);
  const action = useAction();
  if (!can('campaign.manage')) return <Denied />;
  if (error ?? units.error) return <Failure error={error ?? units.error} />;
  if (!data || !units.data) return <Loading />;
  if (editing) return <Editor coupon={editing === 'new' ? null : editing} units={units.data.filter((u) => u.status === 'active')} onClose={(changed) => { setEditing(null); if (changed) reload(); }} />;
  const change = (id: string, status: string) => action.run(async () => {
    await api('PATCH', `/tenant/coupons/${id}/status`, { status });
    setEnding(null);
    reload();
  });
  return (
    <>
      <PageHeader title="Cupons" action={<Button onClick={() => setEditing('new')}>Criar cupom</Button>}>Descontos e ofertas usados no atendimento, com limite e validade.</PageHeader>
      <div className="grid gap-4">
        {!ending && <Failure error={action.error} />}
        {!data.length && <p className="rounded-xl border-2 border-dashed border-line p-8 text-center text-muted">Nenhum cupom ainda. Crie um código para divulgar ou códigos individuais.</p>}
        {data.map((c) => {
          const status = COUPON_STATUS[c.status];
          const over = c.status === 'ended';
          return (
            <Panel key={c.id} title={c.name} action={<Badge tone={status.tone}>{status.label}</Badge>}>
              <p><strong>{c.description}</strong>{c.code && <> com o código <strong className="tracking-wide">{c.code}</strong></>}</p>
              <p className="text-muted">
                {c.confirmed} {c.confirmed === 1 ? 'uso confirmado' : 'usos confirmados'}{c.maxUses && ` de ${c.maxUses}`}, {formatCents(c.discountCents)} em descontos
                {c.mode === 'individual' && `, ${c.codes} ${c.codes === 1 ? 'código gerado' : 'códigos gerados'}`}.
                {c.startsOn && ` De ${day(c.startsOn)}.`}{c.endsOn && ` Até ${day(c.endsOn)}.`}
              </p>
              <div className="mt-4 flex flex-wrap gap-3">
                {!over && <Button tone="secondary" onClick={() => setEditing(c)}>Editar</Button>}
                {c.mode === 'individual' && <Button tone="secondary" onClick={() => setCodes(c)}>Códigos</Button>}
                {(c.status === 'draft' || c.status === 'paused') && <Button busy={action.busy} onClick={() => void change(c.id, 'active')}>Ativar</Button>}
                {(c.status === 'active' || c.status === 'scheduled') && <Button tone="secondary" busy={action.busy} onClick={() => void change(c.id, 'paused')}>Pausar</Button>}
                {!over && c.status !== 'draft' && <Button tone="danger" onClick={() => { action.clear(); setEnding(c); }}>Encerrar</Button>}
              </div>
            </Panel>
          );
        })}
      </div>
      <Dialog title={`Códigos de ${codes?.name ?? ''}`} open={codes !== null} onClose={() => setCodes(null)}>{codes && <Codes coupon={codes} onIssued={reload} />}</Dialog>
      <Dialog title="Encerrar este cupom?" open={ending !== null} onClose={() => setEnding(null)}>
        <div className="grid gap-4">
          <p>Ninguém mais poderá usar <strong>{ending?.name}</strong>, e a campanha não pode ser reaberta. Para parar por um tempo, use Pausar.</p>
          <Failure error={action.error} />
          <div className="flex flex-wrap justify-end gap-3">
            <Button tone="secondary" onClick={() => setEnding(null)}>Voltar</Button>
            <Button tone="danger" busy={action.busy} onClick={() => void change(ending!.id, 'ended')}>Encerrar cupom</Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
