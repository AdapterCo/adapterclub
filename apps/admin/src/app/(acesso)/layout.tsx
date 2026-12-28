import type { StaticImageData } from 'next/image';
import { StampRow } from '@club/ui';
import type { ReactNode } from 'react';
import logo from '@/lib/adapter-logo.svg';

export default function AccessLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh max-lg:grid-rows-[auto_1fr] lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <div className="flex flex-col justify-between gap-10 bg-pad px-6 py-4 text-white lg:p-12">
        <img src={(logo as StaticImageData).src} alt="Adapter Club" className="h-11 w-auto self-start brightness-0 invert lg:h-16" />
        {/* Cartão de demonstração: a próxima visita completa. */}
        <div className="hidden max-w-lg gap-8 lg:grid">
          <p className="font-display text-7xl leading-[0.92]! text-balance">Cada visita vale um motivo para voltar</p>
          <div aria-hidden><StampRow target={5} progress={4} primaryColor="#006afd" secondaryColor="#ffc933" /></div>
        </div>
      </div>
      <main className="mx-auto w-full max-w-md px-6 py-10 lg:self-center">{children}</main>
    </div>
  );
}
