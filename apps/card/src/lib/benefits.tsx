'use client';
import type { CardDetail } from '@club/contracts';
import { Ticket } from '@club/ui/brand';
import { BalanceCard, formatPoints } from '@club/ui/money';

const day = (value: string) => value.split('-').reverse().join('/');

export function Balances({ card }: { card: CardDetail }) {
  if (!card.balances.length) return null;
  return <section aria-label="Seus saldos" className="grid gap-3">{card.balances.map((b) => <BalanceCard key={b.id} balance={b} />)}</section>;
}

export function Coupons({ card }: { card: CardDetail }) {
  if (!card.coupons.length) return null;
  return (
    <section>
      <h2 className="mb-3">Seus cupons</h2>
      <ul className="grid gap-3">
        {card.coupons.map((c) => (
          <li key={c.id}><Ticket>
            <strong className="block font-display text-xl">{c.description}</strong>
            <span className="block">{c.name}{c.endsOn && `, até ${day(c.endsOn)}`}</span>
            <span className="mt-2 block text-sm text-muted">Diga este código no atendimento:</span>
            <span className="mt-1 block w-fit rounded-lg bg-pad-soft px-3 py-1 font-display text-2xl font-bold tracking-wide">{c.code}</span>
            <details>
              <summary className="min-h-11 py-2 font-medium">Condições</summary>
              <ul className="grid list-disc gap-1 pl-5">{c.summary.map((l) => <li key={l}>{l}</li>)}</ul>
              {c.terms && <p className="mt-2 whitespace-pre-line">{c.terms}</p>}
            </details>
          </Ticket></li>
        ))}
      </ul>
    </section>
  );
}

export function Catalog({ card }: { card: CardDetail }) {
  if (!card.catalog.length) return null;
  return (
    <section>
      <h2 className="mb-3">Troque seus pontos</h2>
      <ul className="divide-y divide-line rounded-xl bg-paper px-4 ring-1 ring-line">
        {card.catalog.map((r) => {
          const missing = r.pointsCost - (card.balances.find((b) => b.id === r.pointsProgramId)?.available ?? 0);
          return (
            <li key={r.id} className="flex gap-4 py-4">
              {r.imageUrl && <img src={r.imageUrl} alt="" width={72} height={72} className="size-18 shrink-0 rounded-lg object-cover" />}
              <div className="min-w-0">
                <strong className="block">{r.name}</strong>
                <span className="block font-display font-bold">{formatPoints(r.pointsCost)}</span>
                {r.description && <span className="block text-sm">{r.description}</span>}
                <span className={`block text-sm ${!r.soldOut && !r.limitReached && missing <= 0 ? 'font-medium text-ok' : 'text-muted'}`}>
                  {r.soldOut ? 'Esgotada no momento' : r.limitReached ? 'Você já trocou o máximo permitido' : missing > 0 ? `Faltam ${formatPoints(missing)}` : 'Você já pode trocar'}{r.availableUntil && `. Até ${day(r.availableUntil)}`}
                </span>
                {r.terms && <span className="block text-sm text-muted">{r.terms}</span>}
              </div>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-muted">Para trocar, mostre seu código no atendimento.</p>
    </section>
  );
}
