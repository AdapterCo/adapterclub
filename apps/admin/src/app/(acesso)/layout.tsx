import { StampCard } from '@club/ui';
import type { ReactNode } from 'react';

export default function AccessLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh max-lg:grid-rows-[auto_1fr] lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <div className="flex flex-col justify-between gap-10 overflow-hidden bg-pad px-6 py-5 text-white lg:p-12">
        <p className="font-display text-2xl font-bold">Adapter Club</p>
        {/* Cartão de demonstração: a próxima visita completa. */}
        <div aria-hidden className="hidden w-full max-w-md -rotate-3 self-center text-ink lg:block">
          <StampCard plain establishment="Adapter Club" programName="Cartão fidelidade" rewardName="Recompensa da casa" logoUrl={null} primaryColor="#3b2a8c" secondaryColor="#f2b705" target={10} progress={9} />
        </div>
        <p className="hidden max-w-md font-display text-4xl leading-tight font-semibold text-balance lg:block">Cada visita confirmada vale um motivo para voltar.</p>
      </div>
      <main className="mx-auto w-full max-w-md px-6 py-10 lg:self-center">{children}</main>
    </div>
  );
}
