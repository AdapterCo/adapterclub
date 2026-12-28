'use client';
import type { AttendanceCustomer, PurchaseConfirmed, VisitResult } from '@club/contracts';
import { Button, Dialog, Failure, Notice } from '@club/ui';
import { api, formatDate, useAction, useIdempotencyKey } from '@club/ui/client';
import { BalanceNotes, formatValue } from '@club/ui/money';
import { useState } from 'react';
import { Denied, useSession } from '@/lib/session';
import { ConfirmCustomer, phone, ReleaseDevice } from './access';
import { Catalog, Redemption } from './exchange';
import { Purchase, PurchaseReceipt } from './purchase';
import { Scanner } from './scanner';

const isCode = (value: string) => /[a-z]/i.test(value);
const BAR = 'min-h-11 shrink-0 rounded-lg px-4 font-semibold text-white ring-2 ring-white ring-inset hover:bg-pad-deep disabled:cursor-not-allowed';
/** Acima disso as bolinhas não cabem ao lado do nome: fica só a contagem. */
const MAX_DOTS = 12;

/** Situação do cliente em cada programa, para ler de relance. */
function Standing({ customer }: { customer: AttendanceCustomer }) {
  const { active } = useSession();
  if (!customer.programs.length && !customer.balances.length) return <p className="text-muted">Nenhum programa publicado no momento.</p>;
  return (
    <ul className="flex flex-wrap gap-x-8 gap-y-4">
      {customer.programs.map((p) => (
        <li key={p.id}>
          {p.target <= MAX_DOTS && <span role="img" aria-label={`${p.progress} de ${p.target} carimbos`} className="mb-1.5 flex gap-1.5">{Array.from({ length: p.target }, (_, i) => <span key={i} className={`size-5 rounded-full ${i < p.progress ? 'bg-pad' : 'ring-2 ring-field ring-inset'}`} />)}</span>}
          <span className="block text-muted">{p.progress} de {p.target} para {p.reward.name}</span>
        </li>
      ))}
      {customer.balances.map((b) => (
        <li key={b.id} className="max-w-xs">
          <span className="block font-display text-2xl tabular-nums">{formatValue(b.type, b.available)}</span>
          <span className="block text-muted">{b.name}</span>
          <BalanceNotes balance={b} timezone={active.timezone} className="text-sm text-muted" />
        </li>
      ))}
    </ul>
  );
}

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
  const [receipt, setReceipt] = useState<VisitResult | null>(null);
  const [bought, setBought] = useState<PurchaseConfirmed | null>(null);
  const [more, setMore] = useState(false);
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
    setMore(false);
    visit.clear();
    setCustomer(await api<AttendanceCustomer>('POST', '/tenant/customers/identify', isCode(value) ? { code: value } : { phone: value }));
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

  const attended = Boolean(receipt || bought);
  const canIssue = can('loyalty.issue') && customer?.status === 'active';
  const fieldError = search.field('phone') ?? search.field('_');

  const header = customer && (
    <>
      <div aria-live="polite" className="grid gap-2 empty:hidden">
        {receipt && <Receipt result={receipt} />}
        {bought && <PurchaseReceipt result={bought} />}
        {message && <Notice tone="ok">{message}</Notice>}
      </div>
      {attended && (
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => { setCustomer(null); setReceipt(null); setBought(null); }}>Atender outro cliente</Button>
          {canIssue && unit && !more && <Button tone="secondary" onClick={() => setMore(true)}>Registrar mais uma compra</Button>}
        </div>
      )}
      <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
        <div className="min-w-0">
          <h2 className="text-[2.875rem]! break-words">{customer.name}</h2>
          <p className="mt-1 text-muted">{phone(customer.phone)}</p>
        </div>
        <Standing customer={customer} />
      </div>
      {customer.status !== 'active' && <Notice tone="warn">Este cliente está inativo.</Notice>}
      <Failure error={visit.error} />
      {!customer.confirmed && customer.status === 'active' && (can('loyalty.issue')
        ? <ConfirmCustomer key={customer.id} customer={customer} code={shownCode} onDone={settled} />
        : <Notice tone="warn">Este cliente ainda não foi confirmado e não pode usar benefícios.</Notice>)}
      {available.length > 0 && (
        <section aria-label="Recompensas para entregar" className="-mx-4 bg-gold px-4 lg:-mx-6 lg:px-6">
          <ul className="divide-y divide-ink/25">
            {available.map((g) => (
              <li key={g.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <span><strong className="font-semibold">{g.rewardName}</strong> para entregar{g.expiresAt && `, vale até ${formatDate(g.expiresAt, active.timezone)}`}</span>
                {can('reward.redeem') && unit && customer.confirmed && <Redemption key={g.id} action="Entregar" name={g.rewardName} terms={g.terms} requiresCode={g.requiresCode} request={{ path: '/tenant/redemptions/reserve', body: { grantId: g.id, unitId } }} onDone={done} />}
              </li>
            ))}
          </ul>
        </section>
      )}
      {customer.grants.some((g) => g.status === 'reserved') && <Notice>Há uma recompensa reservada em outro atendimento. Ela volta a ficar disponível em até 10 minutos.</Notice>}
    </>
  );
  const footer = customer && (
    <>
      {canIssue && unit && !visited && (
        <p className="text-muted">{bought ? 'A visita desta compra ainda não foi registrada.' : 'Passou na loja sem comprar?'} <button type="button" disabled={visit.busy} aria-busy={visit.busy || undefined} className="min-h-11 font-semibold text-pad underline underline-offset-4" onClick={() => void confirmVisit()}>{customer.programs.length ? 'Dar só o carimbo' : 'Só registrar a visita'}</button></p>
      )}
      {can('reward.redeem') && unit && customer.status === 'active' && customer.confirmed && <Catalog customer={customer} unitId={unitId} onDone={done} />}
    </>
  );

  return (
    <>
      <h1 className="sr-only">Atendimento</h1>
      <form className="z-10 flex flex-wrap items-center gap-2.5 bg-pad px-4 py-3 lg:sticky lg:top-0 lg:min-h-18 lg:flex-nowrap lg:px-6" noValidate onSubmit={(e) => { e.preventDefault(); if (query.trim()) void identify(query); }}>
        {active.units.length > 1 && (
          <select aria-label="Unidade do atendimento" value={unitId} onChange={(e) => { setUnitId(e.target.value); localStorage.setItem(`unidade:${active.tenantId}`, e.target.value); }} className="min-h-11 rounded-lg bg-paper px-3 text-ink max-lg:w-full">
            {active.units.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        )}
        <input aria-label="Código do cartão ou telefone" placeholder="Código do cartão ou telefone" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" aria-invalid={fieldError ? true : undefined} aria-describedby={search.error ? 'busca-erro' : undefined} className="min-h-11 min-w-0 flex-1 rounded-lg bg-paper px-3 text-ink placeholder:text-muted max-sm:basis-full" />
        <button type="submit" disabled={search.busy} aria-label="Buscar cliente" className={`${BAR} max-sm:flex-1`}>Buscar</button>
        <button type="button" onClick={() => setScanning(true)} className={`${BAR} max-sm:flex-1`}>Ler com a câmera</button>
      </form>
      {search.error && <div id="busca-erro" className="px-4 pt-4 lg:px-6"><Failure error={search.error} />{fieldError && fieldError !== search.error.message && <p className="mt-1 font-medium text-danger">{fieldError}</p>}</div>}
      {!unit && <div className="px-4 pt-4 lg:px-6"><Notice tone="warn">Você ainda não tem uma unidade ativa. Peça acesso a um responsável.</Notice></div>}
      {!customer && unit && (
        <div className="max-w-xl px-4 py-8 lg:px-6 lg:py-14">
          <h2 className="text-[2.875rem]!">Quem você vai atender?</h2>
          <p className="mt-3">Leia o código do cartão com a câmera ou digite o telefone cadastrado, com DDD.</p>
        </div>
      )}
      {customer?.deviceRequestId && (
        <div className="grid max-w-2xl gap-5 px-4 py-5 lg:px-6 lg:py-6">
          <h2 className="text-[2.875rem]! break-words">{customer.name}</h2>
          {can('loyalty.issue') ? <ReleaseDevice key={customer.deviceRequestId} customer={customer} onDone={settled} onCancel={() => setCustomer(null)} /> : <Notice tone="warn">Seu perfil não permite liberar cartões. Chame um responsável.</Notice>}
        </div>
      )}
      {customer && !customer.deviceRequestId && (canIssue && unit && (!attended || more)
        ? <Purchase key={customer.id} customer={customer} unitId={unitId} unitName={unit.name} visited={visited} before={header} after={footer} onDone={(result) => { setBought(result); setMore(false); done(null); }} />
        : <div className="grid gap-6 px-4 py-5 lg:px-6 lg:py-6">{header}{footer}</div>)}
      <Dialog title="Aponte para o código do cliente" open={scanning} onClose={() => setScanning(false)}>
        <Scanner onCode={(code) => void identify(code)} />
      </Dialog>
    </>
  );
}
