'use client';
import { type AttendanceCustomer, type CatalogItem, formatCents, inScope, type PurchaseConfirmed, type PurchaseView } from '@club/contracts';
import { Button, Checkbox, Dialog, DialogActions, Failure, Loading, Notice, SelectField, TextField } from '@club/ui';
import { api, formatDate, useAction, useApi, useIdempotencyKey } from '@club/ui/client';
import { formatValue, HundredthsField } from '@club/ui/money';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';
import { useSession } from '@/lib/session';
import { CartList, type CartLine, cartTotal, ItemPicker } from './items';

export function PurchaseSummary({ purchase: p }: { purchase: PurchaseView }) {
  const line = 'flex justify-between gap-4';
  return (
    <dl className="grid gap-1">
      {p.items.map((i, n) => <div key={n} className={`${line} text-muted`}><dt>{i.quantity > 1 && `${i.quantity} x `}{i.name}</dt><dd>{formatCents(i.quantity * i.unitCents)}</dd></div>)}
      <div className={line}><dt>Valor da compra</dt><dd>{formatCents(p.grossCents)}</dd></div>
      {p.coupon && <div className={line}><dt>Cupom {p.coupon.code}: {p.coupon.description}</dt><dd>{p.discountCents > 0 ? `-${formatCents(p.discountCents)}` : 'Entregar ao cliente'}</dd></div>}
      {p.creditCents > 0 && <div className={line}><dt>Pago com cashback</dt><dd>-{formatCents(p.creditCents)}</dd></div>}
      <div className={`${line} mt-1 border-t-2 border-ink pt-2 font-display text-xl`}><dt>{p.status === 'open' ? 'Cobrar do cliente' : 'Total pago'}</dt><dd>{formatCents(p.netCents)}</dd></div>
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

const ROW = 'flex min-h-11 flex-wrap items-center justify-between gap-x-3';
const LINK = 'min-h-11 font-semibold underline underline-offset-4';

/**
 * Serviços à esquerda e a conta à direita, sem abrir janela. `before` e `after` completam a coluna do cliente.
 * `visited`: a visita deste atendimento já foi registrada, então o carimbo começa desligado.
 */
export function Purchase({ customer, unitId, unitName, visited, before, after, onDone }: { customer: AttendanceCustomer; unitId: string; unitName: string; visited: boolean; before: ReactNode; after: ReactNode; onDone: (result: PurchaseConfirmed) => void }) {
  const { can } = useSession();
  const [purchase, setPurchase] = useState<PurchaseView | null>(null);
  const list = useApi<CatalogItem[]>('/tenant/catalog-items');
  const items = list.data?.filter((i) => i.status === 'active');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [valueOnly, setValueOnly] = useState(false);
  const byItems = !valueOnly && Boolean(items?.length);
  const [typed, setTyped] = useState<number | null>(null);
  const [ineligible, setIneligible] = useState<number | null>(null);
  const [coupon, setCoupon] = useState('');
  const [withCoupon, setWithCoupon] = useState(false);
  const [credit, setCredit] = useState<number | null>(null);
  const [withCredit, setWithCredit] = useState(false);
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
    setPurchase(null);
    setCart([]);
    setTyped(null);
    setValueOnly(false);
    setStamp(null);
    setIneligible(null);
    setCoupon('');
    setWithCoupon(false);
    setCredit(null);
    setWithCredit(false);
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
  const release = () => action.run(async () => {
    try {
      if (purchase) await send(`/tenant/purchases/${purchase.id}/cancel`, {});
    } finally {
      keys.done();
      setPurchase(null);
      setCode('');
    }
  });
  const noCredit = () => { setCredit(null); setWithCredit(false); };
  const firstName = customer.name.split(' ')[0];
  /** No celular, o total acompanha a tela assim que há algo para cobrar. */
  const floating = byItems && cart.length > 0;

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_23rem]">
      <div className="grid content-start gap-6 px-4 py-5 lg:px-6 lg:py-6">
        {before}
        <section className="grid gap-3">
          <h3 className="text-[1.75rem]!">O que foi feito hoje?</h3>
          {!list.data && !list.error && <Loading />}
          {list.error && <Failure error={list.error} retry={list.reload} />}
          {byItems && (
            <ItemPicker items={items!} cart={cart} onChange={setCart}>
              <button type="button" className="h-full min-h-20 w-full p-3 text-left font-semibold text-pad hover:bg-wash" onClick={() => { setValueOnly(true); noCredit(); }}>Digitar só o valor</button>
            </ItemPicker>
          )}
          {!byItems && (list.data || list.error) && <p>Digite o valor da compra na conta de {firstName}.</p>}
          {valueOnly && items && items.length > 0 && <Button tone="secondary" className="justify-self-start" onClick={() => { setValueOnly(false); noCredit(); }}>Escolher da lista</Button>}
          {items?.length === 0 && <p className="text-muted">Para saber o que cada cliente consome, {can('campaign.manage') ? <Link href="/servicos">cadastre seus serviços e produtos</Link> : 'peça a um responsável para cadastrar os serviços e produtos'}.</p>}
        </section>
        {after}
      </div>
      <form noValidate onSubmit={(e) => { e.preventDefault(); if (!invalid) void review(); }} className="flex flex-col bg-wash lg:sticky lg:top-18 lg:h-[calc(100dvh-4.5rem)]">
        <div className="min-h-0 flex-1 px-4 py-5 lg:overflow-y-auto lg:px-6 lg:py-6">
          <h3 className="text-[1.75rem]!">Conta de {firstName}</h3>
          <p className="text-muted">{unitName}</p>
          {byItems && cart.length === 0 && <p className="border-b border-line py-4">Toque no que foi feito para somar aqui.</p>}
          {byItems && cart.length > 0 && <CartList cart={cart} onChange={setCart} errorAt={(n) => action.field(`items.${n}`) ?? action.field(`items.${n}.unitCents`)} />}
          {!byItems && (list.data || list.error) && (
            <div className="grid gap-3 border-b border-line py-4">
              <HundredthsField label="Valor da compra, em reais" value={typed} onChange={setTyped} error={action.field('grossCents')} />
              <HundredthsField label="Parte sem benefício (opcional)" value={ineligible} onChange={setIneligible} error={action.field('ineligibleCents')} hint="Produtos que não geram nem aceitam benefícios." />
            </div>
          )}
          {can('reward.redeem') && (
            <div className="border-b border-line py-1.5">
              <div className={ROW}><span>Cupom</span><button type="button" className={LINK} onClick={() => { setWithCoupon(!withCoupon); setCoupon(''); }}>{withCoupon ? 'Não usar cupom' : 'Adicionar cupom'}</button></div>
              {withCoupon && (
                <div className="grid gap-3 pb-3">
                  {customer.coupons.length > 0 && (
                    <SelectField label="Cupons do cliente" value={customer.coupons.some((c) => c.code === coupon) ? coupon : ''} onChange={(e) => setCoupon(e.target.value)}>
                      <option value="">Escolher</option>
                      {customer.coupons.map((c) => <option key={c.id} value={c.code}>{c.name}: {c.description}</option>)}
                    </SelectField>
                  )}
                  <TextField label="Código do cupom" value={coupon} onChange={(e) => setCoupon(e.target.value)} autoComplete="off" autoCapitalize="characters" error={action.field('couponCode')} />
                </div>
              )}
            </div>
          )}
          {cashback && (
            <div className="border-b border-line py-1.5">
              <div className={ROW}>
                <span>Cashback, tem {formatCents(cashback.available)}</span>
                {withCredit ? <button type="button" className={LINK} onClick={noCredit}>Não usar</button>
                  : most > 0 && most >= cashback.minRedeem && <button type="button" className={LINK} onClick={() => { setCredit(most); setWithCredit(true); }}>Usar {formatCents(most)}</button>}
              </div>
              {cashbacks.length > 1 && (
                <SelectField label="Cashback a usar" value={cashback.id} onChange={(e) => { setProgramId(e.target.value); noCredit(); }}>
                  {cashbacks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </SelectField>
              )}
              {withCredit && <div className="py-2"><HundredthsField label="Quanto usar de cashback" value={credit} onChange={setCredit} error={action.field('cashback.amountCents')} /></div>}
            </div>
          )}
          {customer.programs.length > 0 && <div className="py-1.5"><Checkbox label="Dar o carimbo da visita" checked={visit} onChange={(e) => setStamp(e.target.checked)} hint={visited ? 'O carimbo deste atendimento já foi dado.' : undefined} /></div>}
          {!purchase && <Failure error={action.error} />}
        </div>
        {floating && <div className="h-34 lg:hidden" />}
        <div data-bar className={`bg-ink px-4 pt-4 pb-5 text-white lg:px-6 ${floating ? 'max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-10' : ''}`}>
          <p className="flex items-baseline justify-between gap-3" aria-live="polite"><span>Total</span><span className="font-display text-5xl tabular-nums">{formatCents(gross || 0)}</span></p>
          <Button type="submit" tone="gold" className="mt-3 min-h-14 w-full text-lg" busy={action.busy && !purchase} disabled={invalid}>Conferir e registrar</Button>
        </div>
      </form>
      <Dialog title="Confira antes de cobrar" open={Boolean(purchase)} onClose={() => { if (purchase) void release(); }}>
        {purchase && (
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
                <Button tone="secondary" disabled={action.busy} onClick={() => void release()}>Corrigir</Button>
                <Button busy={action.busy} onClick={() => void confirm()}>Confirmar compra paga</Button>
              </div>
            </DialogActions>
          </div>
        )}
      </Dialog>
    </div>
  );
}
