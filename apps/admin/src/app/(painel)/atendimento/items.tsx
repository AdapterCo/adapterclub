'use client';
import { type CatalogItem, formatCents } from '@club/contracts';
import { TextField } from '@club/ui';
import { HundredthsField } from '@club/ui/money';
import { type ReactNode, useState } from 'react';

export type CartLine = { item: CatalogItem; quantity: number; unitCents: number | null };
export const cartTotal = (cart: CartLine[], onlyEligible = false) => cart.reduce((n, l) => n + (onlyEligible && !l.item.eligible ? 0 : l.quantity * (l.unitCents ?? 0)), 0);
const FILTER_FROM = 13;

type CartProps = { cart: CartLine[]; onChange: (cart: CartLine[]) => void };

/** Escolha do que foi consumido. Um toque inclui; tocar de novo soma mais um. */
export function ItemPicker({ items, cart, onChange, children }: CartProps & { items: CatalogItem[]; children?: ReactNode }) {
  const [filter, setFilter] = useState('');
  const add = (item: CatalogItem) => onChange(cart.some((l) => l.item.id === item.id)
    ? cart.map((l) => (l.item.id === item.id ? { ...l, quantity: l.quantity + 1 } : l))
    : [...cart, { item, quantity: 1, unitCents: item.priceCents }]);
  const shown = items.filter((i) => i.name.toLocaleLowerCase('pt-BR').includes(filter.trim().toLocaleLowerCase('pt-BR')));
  return (
    <div className="grid gap-4">
      {items.length >= FILTER_FROM && <TextField label="Procurar item" value={filter} onChange={(e) => setFilter(e.target.value)} autoComplete="off" />}
      <ul aria-label="Serviços e produtos" className="grid grid-cols-2 border-t border-l border-line sm:grid-cols-3">
        {shown.map((i) => {
          const quantity = cart.find((l) => l.item.id === i.id)?.quantity;
          return (
            <li key={i.id} className="border-r border-b border-line">
              <button type="button" onClick={() => add(i)} className={`flex h-full min-h-20 w-full flex-col justify-between gap-2 p-3 text-left hover:bg-wash ${quantity ? 'bg-pad-soft ring-3 ring-pad ring-inset' : ''}`}>
                <span className="flex w-full justify-between gap-2 leading-tight font-semibold"><span className="min-w-0 break-words">{i.name}</span>{quantity && <span className="font-display text-2xl">{quantity}</span>}</span>
                <span className="tabular-nums">{formatCents(i.priceCents)}</span>
              </button>
            </li>
          );
        })}
        {children && <li className="border-r border-b border-line">{children}</li>}
      </ul>
      {!shown.length && <p className="text-muted">Nenhum item com esse nome.</p>}
    </div>
  );
}

const STEP = 'grid size-11 place-items-center rounded-lg bg-paper text-xl font-semibold hover:bg-line';

/** O que já entrou no atendimento. O preço só vira campo quando a equipe pede ou quando há algo errado nele. */
export function CartList({ cart, onChange, errorAt }: CartProps & { errorAt: (index: number) => string | undefined }) {
  const [editing, setEditing] = useState<string[]>([]);
  const change = (id: string, patch: Partial<CartLine>) => onChange(cart.map((l) => (l.item.id === id ? { ...l, ...patch } : l)).filter((l) => l.quantity > 0));
  return (
    <ul aria-label="Neste atendimento" className="divide-y divide-line border-b border-line">
      {cart.map(({ item, quantity, unitCents }, n) => {
        const open = editing.includes(item.id) || Boolean(errorAt(n)) || unitCents === null || Number.isNaN(unitCents);
        return (
          <li key={item.id} className="grid gap-1 py-3">
            <p className="flex items-baseline justify-between gap-3 font-semibold"><span className="min-w-0 break-words">{item.name}</span><span className="tabular-nums">{formatCents(quantity * (unitCents || 0))}</span></p>
            <div className="flex items-center justify-between gap-3">
              <span className="flex items-center gap-1">
                <button type="button" className={STEP} aria-label={`Tirar um ${item.name}`} onClick={() => change(item.id, { quantity: quantity - 1 })}>−</button>
                <span className="min-w-8 text-center font-semibold tabular-nums">{quantity}</span>
                <button type="button" className={STEP} aria-label={`Mais um ${item.name}`} onClick={() => change(item.id, { quantity: quantity + 1 })}>+</button>
              </span>
              {!open && <button type="button" className="min-h-11 underline underline-offset-4" aria-label={`Mudar preço de ${item.name}`} onClick={() => setEditing([...editing, item.id])}>Mudar preço</button>}
            </div>
            {open && <HundredthsField label={`Preço de ${item.name}, em reais`} value={unitCents} onChange={(cents) => { if (!editing.includes(item.id)) setEditing([...editing, item.id]); change(item.id, { unitCents: cents }); }} error={errorAt(n)} />}
          </li>
        );
      })}
    </ul>
  );
}
