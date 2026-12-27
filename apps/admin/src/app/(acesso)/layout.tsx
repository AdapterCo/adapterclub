import type { ReactNode } from 'react';

export default function AccessLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <div className="flex items-end bg-pad px-6 py-8 text-white lg:p-12">
        <div>
          <p className="font-display text-2xl font-bold">Adapter Club</p>
          <p className="mt-2 hidden max-w-sm font-display text-4xl font-semibold leading-tight lg:block">Cada visita confirmada vale um motivo para voltar.</p>
        </div>
      </div>
      <main className="mx-auto w-full max-w-md self-center px-6 py-10">{children}</main>
    </div>
  );
}
