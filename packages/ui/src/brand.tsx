import { contrast, readableOn } from '@club/contracts';
import type { CSSProperties, ReactNode } from 'react';

const INK = '#071b3a';
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** `part` de `a` sobre `b`, em hexadecimal. */
const mix = (a: string, b: string, part: number) => {
  const [x, y] = [rgb(a), rgb(b)];
  return `#${x.map((v, i) => Math.round(v * part + y[i]! * (1 - part)).toString(16).padStart(2, '0')).join('')}`;
};

/**
 * A cor da loja no lugar do azul da Adapter: botões, marcações e avisos da tela do cliente.
 * Exige 4,5:1 com branco, porque ela também recebe texto branco; abaixo disso, vale a tinta padrão.
 */
export function brandTheme(primaryColor: string) {
  const pad = contrast(primaryColor, '#ffffff') >= 4.5 ? primaryColor : INK;
  return { '--color-pad': pad, '--color-pad-deep': mix(pad, '#000000', 0.78), '--color-pad-soft': mix(pad, '#ffffff', 0.12) } as CSSProperties;
}

/** Faixa de ponta a ponta na cor da loja. */
export const BrandTop = ({ color, children }: { color: string; children: ReactNode }) => (
  <div className="-mx-4 -mt-6 px-4 pt-6 pb-7" style={{ background: color, color: readableOn(color), boxShadow: `0 0 0 100vmax ${color}`, clipPath: 'inset(0 -100vmax)' }}>{children}</div>
);

/** Abertura da página de entrada. O painel usa a mesma peça na prévia, onde ela não é o título da página. */
export const BrandIntro = ({ name, branding: b, preview, children }: { name: string; branding: { logoUrl: string | null; primaryColor: string; headline: string; description: string }; preview?: boolean; children?: ReactNode }) => {
  const Title = preview ? 'p' : 'h1';
  return (
    <BrandTop color={b.primaryColor}>
      <div className="flex min-h-11 items-center gap-3">
        {b.logoUrl && <img src={b.logoUrl} alt="" className="size-12 shrink-0 rounded-lg bg-white object-contain" />}
        <p className="min-w-0 truncate font-semibold">{name}</p>
      </div>
      <Title className={`mt-6 font-display leading-[0.95]! text-balance break-words ${preview ? 'text-5xl' : 'text-[clamp(2.5rem,14vw,3.75rem)]!'}`}>{b.headline}</Title>
      {b.description && <p className="mt-3 text-lg">{b.description}</p>}
      {children}
    </BrandTop>
  );
};

export const Gift = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" aria-hidden className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
    <path d="M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7C7 7 7 2 10 3c1.5 1 2 4 2 4zm0 0c5 0 5-5 2-4-1.5 1-2 4-2 4z" />
  </svg>
);
