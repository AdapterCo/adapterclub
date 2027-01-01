'use client';
import type { Permission, StaffMe } from '@club/contracts';
import { Button, Failure, Loading } from '@club/ui';
import { api, useApi } from '@club/ui/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createContext, type ReactNode, useContext, useEffect } from 'react';

type Session = { me: StaffMe; active: NonNullable<StaffMe['active']>; can: (p: Permission) => boolean; reload: () => void };
const Context = createContext<Session | null>(null);

export function useSession() {
  const session = useContext(Context);
  if (!session) throw new Error('useSession fora do painel');
  return session;
}

/** Decide só o que mostrar. Quem autoriza é a API, em cada rota. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const { data: me, error, reload } = useApi<StaffMe>('/auth/staff/me');
  const signedOut = error?.status === 401;
  const noTenant = me && !me.active && !me.tenants.length;

  useEffect(() => {
    if (signedOut) router.replace('/entrar');
    else if (noTenant) router.replace(me.isPlatformAdmin ? '/plataforma' : '/nova-empresa');
  }, [signedOut, noTenant, me, router]);

  useEffect(() => {
    if (!me) return;
    const renew = () => void api('POST', '/auth/staff/refresh').catch(() => {});
    if (Date.parse(me.expiresAt) - Date.now() < 9 * 3_600_000) renew();
    const timer = setInterval(renew, 3 * 3_600_000);
    return () => clearInterval(timer);
  }, [me]);

  if (error && !signedOut) return <main className="mx-auto max-w-lg p-6"><Failure error={error} retry={reload} /></main>;
  if (!me || noTenant || signedOut) return <Loading />;
  if (!me.active) {
    return (
      <main className="mx-auto max-w-lg p-6">
        <h1 className="mb-4">Escolha a empresa</h1>
        <ul className="grid gap-3">
          {me.tenants.map((t) => (
            <li key={t.id}>
              <Button tone="secondary" className="w-full" onClick={() => void api('POST', '/auth/staff/select-tenant', { tenantId: t.id }).then(reload)}>{t.name}</Button>
            </li>
          ))}
        </ul>
        {me.isPlatformAdmin && <p className="mt-6"><Link href="/plataforma">Administração da plataforma</Link></p>}
      </main>
    );
  }
  const { active } = me;
  if (me.ownerNeedsMfa) {
    return (
      <main className="mx-auto grid max-w-lg gap-4 p-6">
        <h1>Proteja sua conta primeiro</h1>
        <p>Proprietários abrem o painel com a senha e um código do celular. Assim, quem descobrir a sua senha não mexe na empresa nem nos clientes.</p>
        <p><Link href="/seguranca">Ligar a verificação em duas etapas</Link></p>
        {me.tenants.filter((t) => t.id !== active.tenantId).map((t) => (
          <Button key={t.id} tone="secondary" className="justify-self-start" onClick={() => void api('POST', '/auth/staff/select-tenant', { tenantId: t.id }).then(reload)}>Abrir {t.name}</Button>
        ))}
        <button type="button" className="min-h-11 justify-self-start underline underline-offset-4" onClick={() => void api('POST', '/auth/staff/logout').finally(() => router.replace('/entrar'))}>Sair</button>
      </main>
    );
  }
  // A chave remonta as telas ao trocar de empresa: nenhum dado da anterior permanece.
  return <Context.Provider key={active.tenantId} value={{ me, active, can: (p) => active.permissions.includes(p), reload }}>{children}</Context.Provider>;
}

export const Denied = () => (
  <div className="max-w-prose">
    <h1>Acesso não liberado</h1>
    <p className="mt-2 text-muted">Seu perfil não inclui esta área. Peça a um responsável pela empresa para liberar em Equipe.</p>
  </div>
);
