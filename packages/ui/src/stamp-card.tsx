import { readableOn } from '@club/contracts';
import type { CSSProperties } from 'react';
import { Gift, inkOnPaper, Seal } from './brand.tsx';

/** Inclinação fixa por posição: cada carimbo parece batido à mão, sem mudar a cada renderização. */
const tilt = (i: number) => ((i * 47) % 23) - 11;

type Props = {
  establishment: string; programName: string; rewardName: string; logoUrl: string | null; primaryColor: string; secondaryColor: string;
  target: number; progress: number; freshFrom?: number; footer?: string;
  /** A loja já assina a faixa em volta: o cabeçalho traz só o nome do programa. */
  plain?: boolean;
};

export function StampCard({ establishment, programName, rewardName, logoUrl, primaryColor, secondaryColor, target, progress, freshFrom, footer, plain }: Props) {
  const ink = inkOnPaper(primaryColor);
  const columns = target <= 4 ? target : target <= 12 || target % 5 === 0 ? (target % 5 === 0 ? 5 : target % 4 === 0 ? 4 : 5) : 6;
  return (
    <article className="overflow-hidden rounded-2xl bg-paper shadow-[0_1px_0_#c9cde0,0_14px_30px_-18px_#1d1a3680]">
      {plain ? <h2 className="px-5 pt-5" style={{ color: ink }}>{programName}</h2> : <header className="flex items-center gap-3 px-5 py-4" style={{ background: primaryColor, color: readableOn(primaryColor) }}>
        {logoUrl && (
          // Logo já otimizada pela API (WebP de até 512 px).
          <img src={logoUrl} alt="" className="size-12 rounded-lg bg-white object-contain" />
        )}
        <div className="min-w-0">
          <p className="truncate font-display text-xl font-bold leading-tight">{establishment}</p>
          <p className="truncate text-sm">{programName}</p>
        </div>
      </header>}
      <div className={`px-5 pb-5 ${plain ? 'pt-4' : 'pt-5'}`}>
        <div role="img" aria-label={`${progress} de ${target} carimbos`} className="grid gap-2.5" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {Array.from({ length: target }, (_, i) => {
            const last = i === target - 1;
            if (i < progress) return <Seal key={i} name={establishment} color={ink} className={freshFrom !== undefined && i >= freshFrom ? 'stamp-new' : undefined} style={{ '--tilt': `${tilt(i)}deg`, transform: `rotate(${tilt(i)}deg)` } as CSSProperties} />;
            return (
              <span
                key={i}
                className="grid aspect-square place-items-center rounded-full border-2 border-dashed font-display text-sm font-semibold"
                style={last ? { background: secondaryColor, color: readableOn(secondaryColor), borderColor: ink } : { borderColor: '#9a9db6', color: '#55526e' }}
              >
                {last ? (
                  <Gift className="w-1/2" />
                ) : i + 1}
              </span>
            );
          })}
        </div>
        <p className="mt-4 font-display text-lg font-semibold leading-snug">{rewardName}</p>
        <p className="text-sm text-muted">
          {target - progress === 1 ? 'Falta 1 carimbo' : `Faltam ${target - progress} carimbos`}
          {footer && `. ${footer}`}
        </p>
      </div>
    </article>
  );
}
