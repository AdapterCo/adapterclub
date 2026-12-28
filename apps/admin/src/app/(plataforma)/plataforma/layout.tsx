'use client';
import type { StaticImageData } from 'next/image';
import type { StaffMe } from '@club/contracts';
import { Failure, Loading } from '@club/ui';
import { api, useApi } from '@club/ui/client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect } from 'react';
import logo from '@/lib/adapter-logo.svg';

const NAV = [['/plataforma', 'Empresas'], ['/plataforma/planos', 'Planos'], ['/plataforma/operacao', 'Operação'], ['/plataforma/auditoria', 'Auditoria']] as const;

/** Área separada do painel das empresas. Quem autoriza é a API, em cada rota. */
export default function PlatformLayout({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { data: me, error, reload } = useApi<StaffMe>('/auth/staff/me');
  const signedOut = error?.status === 401;
  useEffect(() => { if (signedOut) router.replace('/entrar'); }, [signedOut, router]);
  if (error && !signedOut) return <main className="mx-auto max-w-lg p-6"><Failure error={error} retry={reload} /></main>;
  if (!me || signedOut) return <Loading />;
  if (!me.isPlatformAdmin) return <main className="mx-auto max-w-lg p-6"><h1>Acesso não liberado</h1><p className="mt-2">Esta área é da administração do Adapter Club. <Link href="/">Voltar ao painel</Link></p></main>;
  if (me.platformNeedsMfa) return <main className="mx-auto max-w-lg p-6"><h1>Proteja sua conta primeiro</h1><p className="mt-2">A administração exige a verificação em duas etapas. <Link href="/seguranca">Ligar agora</Link></p></main>;
  return (
    <div className="min-h-dvh">
      <a href="#conteudo" className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:bg-paper focus:p-3">Ir para o conteúdo</a>
      <header className="bg-ink text-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3 lg:px-8">
          <div className="flex items-center gap-4"><img src={(logo as StaticImageData).src} alt="" className="h-10 w-auto brightness-0 invert" /><p className="font-display text-2xl">Administração do Adapter Club</p></div>
          <div className="flex flex-wrap items-center gap-x-5 text-sm">
            {me.tenants.length > 0 && <Link href="/" className="flex min-h-11 items-center font-semibold underline underline-offset-4">Painel da empresa</Link>}
            <Link href="/seguranca" className="flex min-h-11 items-center font-semibold underline underline-offset-4">Segurança da conta</Link>
            <button type="button" className="min-h-11 font-semibold underline underline-offset-4" onClick={() => void api('POST', '/auth/staff/logout').finally(() => router.replace('/entrar'))}>Sair</button>
          </div>
          <nav aria-label="Administração" className="w-full">
            <ul className="flex flex-wrap gap-1">{NAV.map(([href, label]) => {
              const current = href === '/plataforma' ? pathname === href || pathname.startsWith('/plataforma/empresas') : pathname.startsWith(href);
              return <li key={href}><Link href={href} aria-current={current ? 'page' : undefined} className={`flex min-h-11 items-center rounded-lg px-3 font-medium ${current ? 'bg-white text-ink' : 'underline-offset-4 hover:underline'}`}>{label}</Link></li>;
            })}</ul>
          </nav>
        </div>
      </header>
      <main id="conteudo" className="mx-auto w-full max-w-6xl px-4 py-6 lg:px-8 lg:py-8">{children}</main>
    </div>
  );
}
