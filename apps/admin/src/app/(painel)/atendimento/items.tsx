'use client';
import { type CatalogItem, formatCents } from '@club/contracts';
import { Button, TextField } from '@club/ui';
import { HundredthsField } from '@club/ui/money';
import { useState } from 'react';

export type CartLine = { item: CatalogItem; quantity: number; unitCents: number | null };
export const cartTotal = (cart: CartLine[], onlyEligible = false) => cart.reduce((n, l) => n + (onlyEligible && !l.item.eligible ? 0 : l.quantity * (l.unitCents ?? 0)), 0);
const FILTER_FROM = 13;

/** Escolha do que foi consumido. Um toque inclui; tocar de novo soma mais um. */
export function ItemPicker({ items, cart, onChange, errorAt }: { items: CatalogItem[]; cart: CartLine[]; onChange: (cart: CartLine[]) => void; errorAt: (index: number) => string | undefined }) {
  const [filter, setFilter] = useState('');
  const change = (id: string, patch: Partial<CartLine>) => onChange(cart.map((l) => (l.item.id === id ? { ...l, ...patch } : l)).filter((l) => l.quantity > 0));
  const add = (item: CatalogItem) => {
    const line = cart.find((l) => l.item.id === item.id);
    if (line) change(item.id, { quantity: line.quantity + 1 });
    else onChange([...cart, { item, quantity: 1, unitCents: item.priceCents }]);
  };
  const shown = items.filter((i) => i.name.toLocaleLowerCase('pt-BR').includes(filter.trim().toLocaleLowerCase('pt-BR')));
  return (
    <div className="grid gap-4">
      {items.length >= FILTER_FROM && <TextField label="Procurar item" value={filter} onChange={(e) => setFilter(e.target.value)} autoComplete="off" />}
      <ul aria-label="Serviços e produtos" className="grid max-h-64 grid-cols-2 gap-2 overflow-y-auto p-0.5">
        {shown.map((i) => {
          const chosen = cart.some((l) => l.item.id === i.id);
          return (
            <li key={i.id}>
              <button type="button" onClick={() => add(i)} className={`flex min-h-14 w-full flex-col rounded-lg border-2 px-3 py-2 text-left hover:bg-wash ${chosen ? 'border-pad bg-pad-soft' : 'border-line'}`}>
                <span className="font-medium">{i.name}</span><span className="text-sm text-muted">{formatCents(i.priceCents)}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {!shown.length && <p className="text-muted">Nenhum item com esse nome.</p>}
      {cart.length > 0 && (
        <ul aria-label="Neste atendimento" className="divide-y divide-line border-y border-line">
          {cart.map((l, n) => (
            <li key={l.item.id} className="grid gap-2 py-3">
              <div className="flex items-center justify-between gap-3">
                <strong>{l.item.name}</strong>
                <span className="flex items-center gap-2">
                  <Button tone="secondary" aria-label={`Tirar um ${l.item.name}`} onClick={() => change(l.item.id, { quantity: l.quantity - 1 })}>−</Button>
                  <span className="min-w-6 text-center font-semibold tabular-nums">{l.quantity}</span>
                  <Button tone="secondary" aria-label={`Mais um ${l.item.name}`} onClick={() => change(l.item.id, { quantity: l.quantity + 1 })}>+</Button>
                </span>
              </div>
              <HundredthsField label={`Preço de ${l.item.name}, em reais`} value={l.unitCents} onChange={(unitCents) => change(l.item.id, { unitCents })} error={errorAt(n)} />
            </li>
          ))}
        </ul>
      )}
      <p className="flex justify-between font-display text-xl font-bold" aria-live="polite"><span>Total</span><span>{formatCents(cartTotal(cart))}</span></p>
    </div>
  );
}
