import { readableOn } from '@club/contracts';
import type { ReactNode } from 'react';
import { Gift } from './brand.tsx';

/** Bloco na cor da loja: um cartão entre outros. Dentro do próprio cartão, a cor ocupa a faixa do topo. */
export function StoreCard({ name, logoUrl, primaryColor, children }: { name: string; logoUrl: string | null; primaryColor: string; children?: ReactNode }) {
  return (
    <div className="grid gap-3 rounded-lg p-5" style={{ background: primaryColor, color: readableOn(primaryColor) }}>
      <div className="flex items-center gap-3">
        {/* Logo já otimizada pela API (WebP de até 512 px). */}
        {logoUrl && <img src={logoUrl} alt="" className="size-12 shrink-0 rounded-lg bg-white object-contain" />}
        <p className="min-w-0 font-display text-3xl break-words">{name}</p>
      </div>
      {children}
    </div>
  );
}

type RowProps = { target: number; progress: number; primaryColor: string; secondaryColor: string };
const columnsFor = (target: number) => (target <= 12 || target % 5 === 0 ? (target % 5 !== 0 && target % 4 === 0 && target > 4 ? 4 : 5) : 6);

/** Carimbos direto sobre a cor da loja. O cheio usa a cor do texto da faixa, e o número, a cor da loja. */
export function StampRow({ target, progress, primaryColor, secondaryColor }: RowProps) {
  return (
    <div role="img" aria-label={`${progress} de ${target} carimbos`} className="grid gap-2" style={{ gridTemplateColumns: `repeat(${columnsFor(target)}, minmax(0, 1fr))` }}>
      {Array.from({ length: target }, (_, i) => {
        const style = i < progress ? { background: readableOn(primaryColor), color: primaryColor }
          : i === target - 1 ? { background: secondaryColor, color: readableOn(secondaryColor) } : undefined;
        return (
          <span key={i} className={`grid aspect-square place-items-center rounded-full font-semibold ${style ? '' : 'ring-2 ring-current/50 ring-inset'}`} style={style}>
            {i >= progress && i === target - 1 ? <Gift className="w-1/2" /> : i + 1}
          </span>
        );
      })}
    </div>
  );
}
