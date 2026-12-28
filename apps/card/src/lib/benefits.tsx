'use client';
import type { CardDetail } from '@club/contracts';
import { BalanceNotes, formatPoints, formatValue } from '@club/ui/money';

const day = (value: string) => value.split('-').reverse().join('/');
/** "Corte grátis" vira "corte grátis" no meio da frase; nome próprio ou marca, com outra maiúscula, fica como está. */
const inline = (name: string) => (/^\p{Lu}[^\p{Lu}]*$/u.test(name) ? name.charAt(0).toLocaleLowerCase('pt-BR') + name.slice(1) : name);
const canTrade = (card: CardDetail, r: CardDetail['catalog'][number]) => !r.soldOut && !r.limitReached
  && (card.balances.find((b) => b.id === r.pointsProgramId)?.available ?? 0) >= r.pointsCost;

/** A frase do topo responde o que o cliente abriu o cartão para saber: o que já ganhou ou quanto falta. */
export function headline(card: CardDetail): { title: string; detail?: string } {
  const won = card.grants.filter((g) => g.status === 'available');
  const use = card.confirmed ? 'Mostre seu código no atendimento para usar.' : undefined;
  if (won.length) return { title: won.length === 1 ? `Você ganhou ${inline(won[0]!.rewardName)}` : `Você tem ${won.length} recompensas`, ...(use && { detail: use }) };
  const trade = card.catalog.find((r) => canTrade(card, r));
  if (trade) return { title: `Já dá para trocar por ${inline(trade.name)}`, detail: `Custa ${formatPoints(trade.pointsCost)}.` };
  const next = [...card.programs].sort((a, b) => a.target - a.progress - (b.target - b.progress))[0];
  if (next) {
    const left = next.target - next.progress;
    return { title: `${left === 1 ? 'Falta 1' : `Faltam ${left}`} para ganhar ${inline(next.reward.name)}` };
  }
  const balance = card.balances.find((b) => b.available > 0) ?? card.balances[0];
  return { title: balance ? `Você tem ${formatValue(balance.type, balance.available)}` : 'Seu cartão' };
}

export function Balances({ card }: { card: CardDetail }) {
  if (!card.balances.length) return null;
  return (
    <section aria-label="Seus saldos" className="mt-6 grid grid-cols-2 gap-x-4 border-t border-current/40">
      {card.balances.map((b) => (
        <div key={b.id} className="min-w-0 pt-3 only:col-span-2">
          <p className="font-display text-4xl tabular-nums">{formatValue(b.type, b.available)}</p>
          <p className="mt-1 font-semibold break-words">{b.name}</p>
          <BalanceNotes balance={b} className="text-sm" />
        </div>
      ))}
    </section>
  );
}

export function Coupons({ card }: { card: CardDetail }) {
  if (!card.coupons.length) return null;
  return (
    <section>
      <h2>Seus cupons</h2>
      <ul>
        {card.coupons.map((c) => (
          <li key={c.id} className="border-b border-line pt-3">
            <p className="flex flex-wrap items-baseline justify-between gap-x-4 font-semibold"><span>{c.description}</span><span className="text-xl font-bold tracking-wide">{c.code}</span></p>
            <p className="text-muted">{c.name}{c.endsOn && `, até ${day(c.endsOn)}`}. Diga o código no atendimento.</p>
            <details>
              <summary className="min-h-11 py-2 font-medium">Condições</summary>
              <ul className="grid list-disc gap-1 pl-5">{c.summary.map((l) => <li key={l}>{l}</li>)}</ul>
              {c.terms && <p className="mt-2 whitespace-pre-line">{c.terms}</p>}
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Catalog({ card }: { card: CardDetail }) {
  if (!card.catalog.length) return null;
  return (
    <section>
      <h2>Troque seus pontos</h2>
      <ul>
        {card.catalog.map((r) => {
          const missing = r.pointsCost - (card.balances.find((b) => b.id === r.pointsProgramId)?.available ?? 0);
          return (
            <li key={r.id} className="flex gap-4 border-b border-line py-3">
              {r.imageUrl && <img src={r.imageUrl} alt="" width={72} height={72} className="size-18 shrink-0 rounded-lg object-cover" />}
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-baseline justify-between gap-x-4 font-semibold"><span>{r.name}</span><span>{formatPoints(r.pointsCost)}</span></p>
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
