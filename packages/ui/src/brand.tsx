import { contrast, readableOn } from '@club/contracts';
import type { CSSProperties, ReactNode } from 'react';

const INK = '#1d1a36';
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** `part` de `a` sobre `b`, em hexadecimal. */
const mix = (a: string, b: string, part: number) => {
  const [x, y] = [rgb(a), rgb(b)];
  return `#${x.map((v, i) => Math.round(v * part + y[i]! * (1 - part)).toString(16).padStart(2, '0')).join('')}`;
};

/** Cor da marca usada como tinta sobre papel; se for clara demais, usa a tinta padrão. */
export const inkOnPaper = (color: string) => (contrast(color, '#ffffff') >= 3 ? color : INK);

/**
 * A cor da loja no lugar da almofada do Adapter Club: botões, marcações e avisos da tela do cliente.
 * Exige 4,5:1 com branco, porque ela também recebe texto branco; abaixo disso, vale a tinta padrão.
 */
export function brandTheme(primaryColor: string) {
  const pad = contrast(primaryColor, '#ffffff') >= 4.5 ? primaryColor : INK;
  return { '--color-pad': pad, '--color-pad-deep': mix(pad, '#000000', 0.78), '--color-pad-soft': mix(pad, '#ffffff', 0.12) } as CSSProperties;
}

/** Faixa de ponta a ponta na cor da loja. O cartão vem logo depois, por cima da borda de baixo. */
export const BrandTop = ({ color, children }: { color: string; children: ReactNode }) => (
  <div className="-mx-4 -mt-6 px-4 pt-6 pb-24" style={{ background: color, color: readableOn(color), boxShadow: `0 0 0 100vmax ${color}`, clipPath: 'inset(0 -100vmax)' }}>{children}</div>
);

/** Abertura da página de entrada. O painel usa a mesma peça na prévia, onde ela não é o título da página. */
export const BrandIntro = ({ name, branding: b, preview }: { name: string; branding: { logoUrl: string | null; primaryColor: string; headline: string; description: string }; preview?: boolean }) => {
  const Title = preview ? 'p' : 'h1';
  return (
    <BrandTop color={b.primaryColor}>
      <div className="flex items-center gap-3">
        {b.logoUrl && <img src={b.logoUrl} alt="" className="size-12 shrink-0 rounded-lg bg-white object-contain" />}
        <p className="min-w-0 truncate font-display text-lg font-semibold">{name}</p>
      </div>
      <Title className="mt-6 font-display text-4xl leading-none font-bold tracking-tight text-balance break-words">{b.headline}</Title>
      {b.description && <p className="mt-3 text-lg">{b.description}</p>}
    </BrandTop>
  );
};

const EDGE = Array.from({ length: 48 }, (_, i) => {
  const angle = (i / 48) * Math.PI * 2;
  const r = i % 2 ? 44 : 48;
  return `${(50 + r * Math.cos(angle)).toFixed(1)},${(50 + r * Math.sin(angle)).toFixed(1)}`;
}).join(' ');

/** Carimbo com a inicial da loja. */
export const Seal = ({ name, color = 'var(--color-pad)', className, style }: { name: string; color?: string; className?: string | undefined; style?: CSSProperties }) => (
  <svg viewBox="0 0 100 100" aria-hidden className={className} style={style}>
    <polygon points={EDGE} fill={color} />
    <circle cx="50" cy="50" r="36" fill="none" stroke="#fff" strokeWidth="2.5" />
    <text x="50" y="52" textAnchor="middle" dominantBaseline="central" fill="#fff" fontSize="42" fontWeight="750" fontFamily="var(--font-display)">{name.trim().charAt(0).toUpperCase() || '•'}</text>
  </svg>
);

export const Gift = ({ className }: { className?: string }) => (
  <svg viewBox="0 0 24 24" aria-hidden className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
    <path d="M4 11h16v9H4zM3 7h18v4H3zM12 7v13M12 7C7 7 7 2 10 3c1.5 1 2 4 2 4zm0 0c5 0 5-5 2-4-1.5 1-2 4-2 4z" />
  </svg>
);

/** Vale destacável: recortes nas laterais e linha de picote. Só para o que o cliente já pode usar. */
export const Ticket = ({ color = '#ffffff', stub, children }: { color?: string; stub?: ReactNode; children: ReactNode }) => (
  <div className="ticket flex" style={{ background: color, color: readableOn(color) === '#000000' ? INK : '#ffffff' }}>
    {stub && <div className="grid w-18 shrink-0 place-items-center border-r-2 border-dashed border-current/40">{stub}</div>}
    <div className="min-w-0 flex-1 px-5 py-4">{children}</div>
  </div>
);
