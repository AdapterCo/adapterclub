'use client';
import type { AttendanceCustomer, Branding, PurchaseConfirmed, VisitResult } from '@club/contracts';
import { Badge, Button, Dialog, Failure, Notice, PageHeader, Panel, SelectField, StampCard, TextField } from '@club/ui';
import { api, formatDate, useAction, useIdempotencyKey } from '@club/ui/client';
import { BalanceCard } from '@club/ui/money';
import { useState } from 'react';
import { Denied, useSession } from '@/lib/session';
import { ConfirmCustomer, ReleaseDevice } from './access';
import { Catalog, Redemption } from './exchange';
import { PurchaseDialog, PurchaseReceipt } from './purchase';
import { Scanner } from './scanner';

const isCode = (value: string) => /[a-z]/i.test(value);

function Receipt({ result }: { result: VisitResult }) {
  if (!result.programs.length) return <Notice tone="warn">Visita registrada. Nenhum programa ativo dá carimbo nesta unidade.</Notice>;
  return (
    <div className="grid gap-2">
      {result.programs.map((p) => p.skipped
        ? <Notice key={p.programId} tone="warn">Visita registrada, sem carimbo em {p.name}. {p.skipped}</Notice>
        : <Notice key={p.programId} tone="ok">
            Visita confirmada: {p.stamps} {p.stamps === 1 ? 'carimbo' : 'carimbos'} em {p.name}.
            {p.rewardsEarned > 0 ? ' O cliente completou o cartão e ganhou a recompensa.' : ` Cartão com ${p.progress} de ${p.target}.`}
          </Notice>)}
    </div>
  );
}

export default function AttendancePage() {
  const { active, can } = useSession();
  const [unitId, setUnitId] = useState(() => {
    const saved = typeof window === 'undefined' ? null : localStorage.getItem(`unidade:${active.tenantId}`);
    return active.units.find((u) => u.id === saved)?.id ?? active.units[0]?.id ?? '';
  });
  const [query, setQuery] = useState('');
  const [scanning, setScanning] = useState(false);
  const [customer, setCustomer] = useState<AttendanceCustomer | null>(null);
  const [branding, setBranding] = useState<Branding | null>(null);
  const [receipt, setReceipt] = useState<VisitResult | null>(null);
  const [bought, setBought] = useState<PurchaseConfirmed | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [shownCode, setShownCode] = useState<string | null>(null);
  const search = useAction();
  const visit = useAction();
  const keys = useIdempotencyKey();
  if (!can('customer.read')) return <Denied />;

  const identify = (value: string) => search.run(async () => {
    setScanning(false);
    setCustomer(null);
    setReceipt(null);
    setBought(null);
    setMessage(null);
    visit.clear();
    const [found, brand] = await Promise.all([
      api<AttendanceCustomer>('POST', '/tenant/customers/identify', isCode(value) ? { code: value } : { phone: value }),
      branding ?? api<Branding>('GET', '/tenant/branding/current'),
    ]);
    setBranding(brand);
    setCustomer(found);
    setShownCode(isCode(value) ? value : null);
    setQuery('');
  });
  const refresh = async (id: string) => setCustomer(await api<AttendanceCustomer>('GET', `/tenant/customers/${id}`));
  const confirmVisit = () => visit.run(async () => {
    const body = { customerId: customer!.id, unitId };
    const result = await api<VisitResult>('POST', '/tenant/visits', body, keys.keyFor(JSON.stringify(body)));
    keys.done();
    setReceipt(result);
    setMessage(null);
    await refresh(customer!.id);
  });
  const done = (text: string | null) => { setMessage(text); void visit.run(() => refresh(customer!.id)); };
  const settled = (updated: AttendanceCustomer, text: string) => { setCustomer(updated); setMessage(text); };
  const unit = active.units.find((u) => u.id === unitId);
  const visited = Boolean(receipt || bought?.stamps.length);
  const available = customer?.grants.filter((g) => g.status === 'available') ?? [];

  return (
    <>
      <PageHeader title="Atendimento" />
      <div className="grid items-start gap-6 lg:grid-cols-[22rem_minmax(0,1fr)]">
        <Panel title="Identificar cliente">
          <form className="grid gap-4" noValidate onSubmit={(e) => { e.preventDefault(); void identify(query); }}>
            {active.units.length > 1 && (
              <SelectField label="Unidade do atendimento" value={unitId} onChange={(e) => { setUnitId(e.target.value); localStorage.setItem(`unidade:${active.tenantId}`, e.target.value); }}>
                {active.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </SelectField>
            )}
            <TextField label="Código do cartão ou telefone" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" required hint="Exemplo: ABCD-2345 ou (11) 90000-0001" error={search.field('phone') ?? search.field('_')} />
            <Failure error={search.error} />
            <Button type="submit" busy={search.busy} disabled={!query.trim()}>Buscar cliente</Button>
            <Button tone="secondary" onClick={() => setScanning(true)}>Ler código com a câmera</Button>
          </form>
        </Panel>

        <div className="grid gap-6">
          {!unit && <Notice tone="warn">Você ainda não tem uma unidade ativa. Peça acesso a um responsável.</Notice>}
          {!customer && unit && <p className="rounded-xl border-2 border-dashed border-line p-8 text-center text-muted">Peça ao cliente o código do cartão ou o telefone cadastrado para começar.</p>}
          {customer?.deviceRequestId && (
            <Panel title={customer.name}>
              {can('loyalty.issue') ? <ReleaseDevice key={customer.deviceRequestId} customer={customer} onDone={settled} onCancel={() => setCustomer(null)} /> : <Notice tone="warn">Seu perfil não permite liberar cartões. Chame um responsável.</Notice>}
            </Panel>
          )}
          {customer && !customer.deviceRequestId && (
            <Panel title={customer.name} action={<span className="text-muted">{customer.phone}</span>}>
              <div className="grid gap-5">
                {customer.status !== 'active' && <Notice tone="warn">Este cliente está inativo.</Notice>}
                <div aria-live="polite" className="grid gap-2">
                  {receipt && <Receipt result={receipt} />}
                  {bought && <PurchaseReceipt result={bought} />}
                  {message && <Notice tone="ok">{message}</Notice>}
                </div>
                <Failure error={visit.error} />
                {!customer.confirmed && customer.status === 'active' && (can('loyalty.issue')
                  ? <ConfirmCustomer key={customer.id} customer={customer} code={shownCode} onDone={settled} />
                  : <Notice tone="warn">Este cliente ainda não foi confirmado e não pode usar benefícios.</Notice>)}
                {can('loyalty.issue') && unit && (
                  <div className="flex flex-wrap items-center gap-3">
                    {(receipt || bought) && <Button onClick={() => { setCustomer(null); setReceipt(null); setBought(null); }}>Atender outro cliente</Button>}
                    {customer.status === 'active' && (
                      <PurchaseDialog key={customer.id} customer={customer} unitId={unitId} unitName={unit.name} visited={visited} again={Boolean(receipt || bought)}
                        onDone={(result) => { if (result) setBought(result); done(null); }} />
                    )}
                    {!visited && customer.status === 'active' && <Button tone="secondary" busy={visit.busy} onClick={() => void confirmVisit()}>{customer.programs.length ? 'Só carimbar, sem valor' : 'Só registrar a visita'}</Button>}
                  </div>
                )}
                {available.length > 0 && (
                  <div>
                    <h3 className="mb-2">Recompensas para resgatar</h3>
                    <ul className="grid gap-3">
                      {available.map((g) => (
                        <li key={g.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-warn-soft p-4">
                          <span><strong className="block">{g.rewardName}</strong><span className="text-sm text-warn">{g.expiresAt ? `Vale até ${formatDate(g.expiresAt, active.timezone)}` : 'Sem vencimento'}</span></span>
                          {can('reward.redeem') && unit && customer.confirmed && <Redemption key={g.id} action="Resgatar" name={g.rewardName} terms={g.terms} requiresCode={g.requiresCode} request={{ path: '/tenant/redemptions/reserve', body: { grantId: g.id, unitId } }} onDone={done} />}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {customer.grants.some((g) => g.status === 'reserved') && <Notice>Há uma recompensa reservada em outro atendimento. Ela volta a ficar disponível em até 10 minutos.</Notice>}
                {customer.balances.length > 0 && <div className="grid gap-4 xl:grid-cols-2">{customer.balances.map((b) => <BalanceCard key={b.id} balance={b} timezone={active.timezone} />)}</div>}
                {can('reward.redeem') && unit && customer.status === 'active' && customer.confirmed && <Catalog customer={customer} unitId={unitId} onDone={done} />}
                <div className="grid gap-4 xl:grid-cols-2">
                  {branding && customer.programs.map((p) => (
                    <StampCard key={p.id} establishment={active.tenantName} programName={p.name} rewardName={p.reward.name} logoUrl={branding.logoUrl} primaryColor={branding.primaryColor} secondaryColor={branding.secondaryColor} target={p.target} progress={p.progress}
                      freshFrom={receipt ?? bought ? p.progress - ((receipt?.programs ?? bought?.stamps ?? []).find((r) => r.programId === p.id)?.stamps ?? 0) : undefined} />
                  ))}
                </div>
                {!customer.programs.length && !customer.balances.length && <p className="text-muted"><Badge>Sem programa</Badge> Nenhum programa publicado no momento.</p>}
              </div>
            </Panel>
          )}
        </div>
      </div>
      <Dialog title="Aponte para o código do cliente" open={scanning} onClose={() => setScanning(false)}>
        <Scanner onCode={(code) => void identify(code)} />
      </Dialog>
    </>
  );
}
