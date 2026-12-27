import { contrast, readableOn } from '@club/contracts';
import type { CSSProperties } from 'react';

/** Cor da marca usada como tinta sobre papel; se for clara demais, usa a tinta padrão. */
const inkOnPaper = (color: string) => (contrast(color, '#ffffff') >= 3 ? color : '#1d1a36');
/** Inclinação fixa por posição: cada carimbo parece batido à mão, sem mudar a cada renderização. */
const tilt = (i: number) => ((i * 47) % 23) - 11;

const SEAL = Array.from({ length: 48 }, (_, i) => {
  const angle = (i / 48) * Math.PI * 2;
  const r = i % 2 ? 44 : 48;
  return `${(50 + r * Math.cos(angle)).toFixed(1)},${(50 + r * Math.sin(angle)).toFixed(1)}`;
}).join(' ');

function Stamp({ letter, color, index, fresh }: { letter: string; color: string; index: number; fresh: boolean }) {
  return (
    <svg viewBox="0 0 100 100" className={fresh ? 'stamp-new' : undefined} style={{ '--tilt': `${tilt(index)}deg`, transform: `rotate(${tilt(index)}deg)` } as CSSProperties}>
      <polygon points={SEAL} fill={color} />
      <circle cx="50" cy="50" r="36" fill="none" stroke="#fff" strokeWidth="2.5" />
      <text x="50" y="52" textAnchor="middle" dominantBaseline="central" fill="#fff" fontSize="42" fontWeight="750" fontFamily="var(--font-display)">{letter}</text>
    </svg>
  );
}

type Props = {
  establishment: string; programName: string; rewardName: string; logoUrl: string | null; primaryColor: string; secondaryColor: string;
  target: number; progress: number; freshFrom?: number; footer?: string;
};

export function StampCard({ establishment, programName, rewardName, logoUrl, primaryColor, secondaryColor, target, progress, freshFrom, footer }: Props) {
  const ink = inkOnPaper(primaryColor);
  const letter = establishment.trim().charAt(0).toUpperCase() || '•';
  const columns = target <= 4 ? target : target <= 12 || target % 5 === 0 ? (target % 5 === 0 ? 5 : target % 4 === 0 ? 4 : 5) : 6;
  return (
    <article className="overflow-hidden rounded-2xl bg-paper shadow-[0_1px_0_#c9cde0,0_14px_30px_-18px_#1d1a3680]">
      <header className="flex items-center gap-3 px-5 py-4" style={{ background: primaryColor, color: readableOn(primaryColor) }}>
        {logoUrl && (
          // Logo já otimizada pela API (WebP de até 512 px).
          <img src={logoUrl} alt="" className="size-12 rounded-lg bg-white object-contain" />
        )}
        <div className="min-w-0">
          <p className="truncate font-display text-xl font-bold leading-tight">{establishment}</p>
          <p className="truncate text-sm">{programName}</p>
        </div>
      </header>
      <div className="px-5 pt-5 pb-4">
        <div role="img" aria-label={`${progress} de ${target} carimbos`} className="grid gap-2.5" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {Array.from({ length: target }, (_, i) => {
            const last = i === target - 1;
            if (i < progress) return <Stamp key={i} letter={letter} color={ink} index={i} fresh={freshFrom !== undefined && i >= freshFrom} />;
            return (
              <span
                key={i}
                className="grid aspect-square place-items-center rounded-full border-2 border-dashed font-display text-sm font-semibold"
                style={last ? { background: secondaryColor, color: readableOn(secondaryColor), borderColor: ink } : { borderColor: '#9a9db6', color: '#55526e' }}
              >
                {last ? (
                  <svg viewBox="0 0 24 24" className="w-1/2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
                    <path d="M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7C7 7 7 2 10 3c1.5 1 2 4 2 4zm0 0c5 0 5-5 2-4-1.5 1-2 4-2 4z" />
                  </svg>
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
