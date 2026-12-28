'use client';
import { type AttendanceCustomer, type CatalogItem, formatCents, inScope, type PurchaseConfirmed, type PurchaseView } from '@club/contracts';
import { Button, Checkbox, Dialog, DialogActions, Failure, Loading, Notice, SelectField, TextField } from '@club/ui';
import { api, formatDate, useAction, useApi, useIdempotencyKey } from '@club/ui/client';
import { formatValue, HundredthsField } from '@club/ui/money';
import Link from 'next/link';
import { useState } from 'react';
import { useSession } from '@/lib/session';
import { type CartLine, cartTotal, ItemPicker } from './items';

export function PurchaseSummary({ purchase: p }: { purchase: PurchaseView }) {
  const line = 'flex justify-between gap-4';
  return (
    <dl className="grid gap-1">
      {p.items.map((i, n) => <div key={n} className={`${line} text-muted`}><dt>{i.quantity > 1 && `${i.quantity} x `}{i.name}</dt><dd>{formatCents(i.quantity * i.unitCents)}</dd></div>)}
      <div className={line}><dt>Valor da compra</dt><dd>{formatCents(p.grossCents)}</dd></div>
      {p.coupon && <div className={line}><dt>Cupom {p.coupon.code}: {p.coupon.description}</dt><dd>{p.discountCents > 0 ? `-${formatCents(p.discountCents)}` : 'Entregar ao cliente'}</dd></div>}
      {p.creditCents > 0 && <div className={line}><dt>Pago com cashback</dt><dd>-{formatCents(p.creditCents)}</dd></div>}
      <div className={`${line} mt-1 border-t-2 border-ink pt-2 font-display text-xl font-bold`}><dt>{p.status === 'open' ? 'Cobrar do cliente' : 'Total pago'}</dt><dd>{formatCents(p.netCents)}</dd></div>
    </dl>
  );
}

export function PurchaseReceipt({ result: { purchase: p, stamps } }: { result: PurchaseConfirmed }) {
  const { active } = useSession();
  return (
    <Notice tone="ok">
      Compra confirmada: {formatCents(p.netCents)}.
      {p.earnings.map((e) => <span key={e.programId} className="block">{e.name}: +{formatValue(e.type, e.amount)}{e.pendingUntil && `, liberado em ${formatDate(e.pendingUntil, active.timezone)}`}</span>)}
      {stamps.map((s) => <span key={s.programId} className="block">{s.name}: {s.skipped ?? `+${s.stamps} ${s.stamps === 1 ? 'carimbo' : 'carimbos'}${s.rewardsEarned ? ', cartão completo e recompensa liberada' : ''}`}</span>)}
      {!p.earnings.length && !stamps.length && <span className="block">Esta compra não gerou benefício.</span>}
    </Notice>
  );
}

/** `visited`: a visita deste atendimento já foi registrada, então o carimbo começa desligado. */
export function PurchaseDialog({ customer, unitId, unitName, visited, again, onDone }: { customer: AttendanceCustomer; unitId: string; unitName: string; visited: boolean; again: boolean; onDone: (result: PurchaseConfirmed | null) => void }) {
  const { can } = useSession();
  const [open, setOpen] = useState(false);
  const [purchase, setPurchase] = useState<PurchaseView | null>(null);
  const list = useApi<CatalogItem[]>(open ? '/tenant/catalog-items' : null);
  const items = list.data?.filter((i) => i.status === 'active');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [valueOnly, setValueOnly] = useState(false);
  const byItems = !valueOnly && Boolean(items?.length);
  const [typed, setTyped] = useState<number | null>(null);
  const [ineligible, setIneligible] = useState<number | null>(null);
  const [coupon, setCoupon] = useState('');
  const [credit, setCredit] = useState<number | null>(null);
  const cashbacks = can('reward.redeem') ? customer.balances.filter((b) => b.type === 'cashback' && b.available > 0 && inScope(b.redemptionUnits, unitId)) : [];
  const [programId, setProgramId] = useState('');
  const [stamp, setStamp] = useState<boolean | null>(null);
  const visit = customer.programs.length > 0 && (stamp ?? !visited);
  const [code, setCode] = useState('');
  const action = useAction();
  const keys = useIdempotencyKey();
  const cashback = cashbacks.find((b) => b.id === programId) ?? cashbacks[0];
  const prices = byItems ? cart.map((l) => l.unitCents) : [typed, ineligible];
  const gross = byItems ? (cart.length ? cartTotal(cart) : null) : typed;
  const eligible = byItems ? cartTotal(cart, true) : Math.max(0, (typed ?? 0) - (ineligible ?? 0));
  const invalid = [...prices, credit].some((n) => Number.isNaN(n)) || (byItems && prices.includes(null)) || gross === null || (gross === 0 && !coupon.trim());
  // Estimativa antes do cupom; a API recalcula e tem a palavra final.
  const most = cashback && gross ? Math.min(cashback.available, Math.floor((eligible * (cashback.maxUseBps ?? 10_000)) / 10_000)) : 0;
  const send = <T,>(path: string, body: unknown) => api<T>('POST', path, body, keys.keyFor(path + JSON.stringify(body)));
  const reset = () => {
    keys.done();
    setOpen(false);
    setPurchase(null);
    setCart([]);
    setTyped(null);
    setValueOnly(false);
    setStamp(null);
    setIneligible(null);
    setCoupon('');
    setCredit(null);
    setCode('');
    action.clear();
  };

  const review = () => action.run(async () => {
    setPurchase(await send<PurchaseView>('/tenant/purchases', {
      customerId: customer.id, unitId, registerVisit: visit,
      ...(byItems ? { items: cart.map((l) => ({ catalogItemId: l.item.id, name: l.item.name, quantity: l.quantity, unitCents: l.unitCents })) } : { grossCents: typed, ineligibleCents: ineligible ?? 0 }),
      ...(coupon.trim() && { couponCode: coupon.trim() }), ...(cashback && credit && { cashback: { programId: cashback.id, amountCents: credit } }),
    }));
    keys.done();
  });
  const confirm = () => action.run(async () => {
    const result = await send<PurchaseConfirmed>(`/tenant/purchases/${purchase!.id}/confirm`, code ? { customerCode: code } : {});
    reset();
    onDone(result);
  });
  /** Libera cupom e cashback reservados. Se falhar, a reserva vence sozinha em 10 minutos. */
  const release = (then: () => void) => action.run(async () => {
    try {
      if (purchase) await send(`/tenant/purchases/${purchase.id}/cancel`, {});
    } finally {
      keys.done();
      setPurchase(null);
      setCode('');
      then();
    }
  });
  const close = () => { if (open) void release(() => { reset(); if (purchase) onDone(null); }); };

  return (
    <>
      <Button tone={again ? 'secondary' : 'primary'} onClick={() => setOpen(true)}>Registrar atendimento</Button>
      <Dialog title={purchase ? 'Confira antes de cobrar' : `Registrar atendimento em ${unitName}`} open={open} onClose={close}>
        {!purchase ? (
          <form className="grid gap-4" noValidate onSubmit={(e) => { e.preventDefault(); if (!invalid) void review(); }}>
            {!list.data && !list.error && <Loading />}
            {list.error && <Failure error={list.error} retry={list.reload} />}
            {byItems && <ItemPicker items={items!} cart={cart} onChange={setCart} errorAt={(n) => action.field(`items.${n}`) ?? action.field(`items.${n}.unitCents`)} />}
            {!byItems && (list.data || list.error) && (
              <>
                <HundredthsField label="Valor da compra, em reais" value={typed} onChange={setTyped} error={action.field('grossCents')} />
                <HundredthsField label="Parte sem benefício (opcional)" value={ineligible} onChange={setIneligible} error={action.field('ineligibleCents')} hint="Produtos que não geram nem aceitam benefícios." />
              </>
            )}
            {items && items.length > 0 && <Button tone="secondary" className="justify-self-start" onClick={() => { setValueOnly(!valueOnly); setCredit(null); }}>{valueOnly ? 'Escolher da lista' : 'Digitar só o valor'}</Button>}
            {items?.length === 0 && <p className="text-sm text-muted">Para saber o que cada cliente consome, {can('campaign.manage') ? <Link href="/servicos">cadastre seus serviços e produtos</Link> : 'peça a um responsável para cadastrar os serviços e produtos'}.</p>}
            {can('reward.redeem') && (
              <>
                {customer.coupons.length > 0 && (
                  <SelectField label="Cupons do cliente" value={customer.coupons.some((c) => c.code === coupon) ? coupon : ''} onChange={(e) => setCoupon(e.target.value)}>
                    <option value="">Não usar</option>
                    {customer.coupons.map((c) => <option key={c.id} value={c.code}>{c.name}: {c.description}</option>)}
                  </SelectField>
                )}
                <TextField label="Código do cupom (opcional)" value={coupon} onChange={(e) => setCoupon(e.target.value)} autoComplete="off" autoCapitalize="characters" error={action.field('couponCode')} />
              </>
            )}
            {cashbacks.length > 1 && (
              <SelectField label="Cashback a usar" value={cashback!.id} onChange={(e) => { setProgramId(e.target.value); setCredit(null); }}>
                {cashbacks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </SelectField>
            )}
            {cashback && (
              <div className="grid gap-2">
                <HundredthsField label="Usar cashback (opcional)" value={credit} onChange={setCredit} error={action.field('cashback.amountCents')} hint={`Disponível: ${formatCents(cashback.available)}`} />
                {most >= cashback.minRedeem && <Button tone="secondary" className="justify-self-start" onClick={() => setCredit(most)}>Usar {formatCents(most)}</Button>}
              </div>
            )}
            {customer.programs.length > 0 && <Checkbox label="Dar o carimbo da visita" checked={visit} onChange={(e) => setStamp(e.target.checked)} hint={visited ? 'O carimbo deste atendimento já foi dado.' : 'Desligue se o cliente já recebeu o carimbo desta visita.'} />}
            <Failure error={action.error} />
            <DialogActions>
              {byItems && <p className="flex justify-between font-display text-2xl font-bold" aria-live="polite"><span>Total</span><span className="tabular-nums">{formatCents(gross || 0)}</span></p>}
              <div className="grid grid-cols-[auto_1fr] gap-3">
                <Button tone="secondary" disabled={action.busy} onClick={close}>Cancelar</Button>
                <Button type="submit" busy={action.busy} disabled={invalid}>Revisar compra</Button>
              </div>
            </DialogActions>
          </form>
        ) : (
          <div className="grid gap-4">
            <PurchaseSummary purchase={purchase} />
            {purchase.earnings.length > 0 && (
              <div>
                <h3>O cliente vai ganhar</h3>
                <ul>{purchase.earnings.map((e) => <li key={e.programId}>{e.name}: {e.skipped ?? `+${formatValue(e.type, e.amount)}`}</li>)}</ul>
              </div>
            )}
            {purchase.requiresCode && <TextField label="Código do cartão do cliente" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="characters" error={action.field('customerCode')} hint="O cliente toca em “Mostrar código” no cartão." />}
            <p className="text-muted">Receba o pagamento e confirme em até 10 minutos. O Adapter Club não cobra o cliente por você.</p>
            <Failure error={action.error} />
            <DialogActions>
              <div className="grid grid-cols-[auto_1fr] gap-3">
                <Button tone="secondary" disabled={action.busy} onClick={() => void release(() => {})}>Corrigir</Button>
                <Button busy={action.busy} onClick={() => void confirm()}>Confirmar compra paga</Button>
              </div>
            </DialogActions>
          </div>
        )}
      </Dialog>
    </>
  );
}
