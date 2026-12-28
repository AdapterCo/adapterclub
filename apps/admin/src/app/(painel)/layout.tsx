'use client';
import { type Feature, FEATURE_LABEL, type Permission } from '@club/contracts';
import { Button, Notice } from '@club/ui';
import { api, formatDateTime } from '@club/ui/client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useState } from 'react';
import { SessionProvider, useSession } from '@/lib/session';

const NAV: { href: string; label: string; permission?: Permission; feature?: Feature }[] = [
  { href: '/', label: 'Visão geral' },
  { href: '/atendimento', label: 'Atendimento', permission: 'customer.read' },
  { href: '/clientes', label: 'Clientes', permission: 'customer.read' },
  { href: '/segmentos', label: 'Segmentos', permission: 'customer.read', feature: 'segments' },
  { href: '/pendencias', label: 'Pendências', permission: 'customer.manage' },
  { href: '/servicos', label: 'Serviços e produtos', permission: 'campaign.manage' },
  { href: '/programas', label: 'Programas de fidelidade', permission: 'campaign.manage' },
  { href: '/recompensas', label: 'Recompensas', permission: 'campaign.manage' },
  { href: '/cupons', label: 'Cupons', permission: 'campaign.manage', feature: 'coupons' },
  { href: '/indicacoes', label: 'Indicações', permission: 'customer.read', feature: 'referrals' },
  { href: '/campanhas', label: 'Campanhas', permission: 'campaign.manage', feature: 'campaigns' },
  { href: '/automacoes', label: 'Automações', permission: 'campaign.manage', feature: 'automations' },
  { href: '/relatorios', label: 'Relatórios', permission: 'report.read' },
  { href: '/captacao', label: 'QR Code e NFC' },
  { href: '/unidades', label: 'Unidades', permission: 'unit.manage' },
  { href: '/personalizacao', label: 'Personalização', permission: 'tenant.manage' },
  { href: '/integracoes', label: 'Integrações', permission: 'integration.manage', feature: 'integrations' },
  { href: '/equipe', label: 'Equipe', permission: 'members.manage' },
  { href: '/auditoria', label: 'Auditoria', permission: 'audit.read' },
  { href: '/configuracoes', label: 'Configurações', permission: 'tenant.manage' },
  { href: '/assinatura', label: 'Assinatura', permission: 'billing.manage' },
];

function Shell({ children }: { children: ReactNode }) {
  const { me, active, can, reload } = useSession();
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const feature = NAV.find((n) => n.href !== '/' && pathname.startsWith(n.href))?.feature;
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[16rem_minmax(0,1fr)]">
      <a href="#conteudo" className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:bg-paper focus:p-3">Ir para o conteúdo</a>
      <div className="bg-pad text-white lg:sticky lg:top-0 lg:h-dvh lg:overflow-y-auto">
        <div className="flex items-center justify-between gap-3 px-4 py-3 lg:px-5 lg:pt-6">
          <div className="min-w-0">
            <p className="truncate font-display text-lg font-bold">{active.tenantName}</p>
            <p className="text-sm">Adapter Club</p>
          </div>
          <button type="button" aria-expanded={open} aria-controls="menu" onClick={() => setOpen(!open)} className="min-h-11 rounded-lg px-3 font-semibold ring-1 ring-white/60 lg:hidden">Menu</button>
        </div>
        <div id="menu" className={`${open ? 'block' : 'hidden'} px-2 pb-5 lg:block`}>
          <nav aria-label="Principal">
            <ul>
              {NAV.filter((n) => !n.permission || can(n.permission)).map(({ href, label }) => {
                const current = href === '/' ? pathname === '/' : pathname.startsWith(href);
                return (
                  <li key={href}>
                    <Link href={href} onClick={() => setOpen(false)} aria-current={current ? 'page' : undefined} className={`flex min-h-11 items-center rounded-lg px-3 font-medium ${current ? 'bg-white text-pad' : 'hover:bg-pad-deep'}`}>{label}</Link>
                  </li>
                );
              })}
            </ul>
          </nav>
          <div className="mt-4 grid gap-1 border-t border-white/30 px-3 pt-4 text-sm">
            {me.tenants.length > 1 && (
              <label className="grid gap-1">
                Empresa
                <select
                  value={active.tenantId} className="min-h-11 rounded-lg bg-white px-2 text-ink"
                  onChange={(e) => void api('POST', '/auth/staff/select-tenant', { tenantId: e.target.value }).then(() => { router.push('/'); reload(); })}
                >
                  {me.tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </label>
            )}
            {me.isPlatformAdmin && <Link href="/plataforma" className="flex min-h-11 items-center font-semibold underline underline-offset-4">Administração da plataforma</Link>}
            <span className="truncate">{me.name}</span>
            <Link href="/seguranca" className="flex min-h-11 items-center font-semibold underline underline-offset-4">Segurança da conta</Link>
            <button type="button" className="min-h-11 text-left font-semibold underline underline-offset-4" onClick={() => void api('POST', '/auth/staff/logout').finally(() => router.replace('/entrar'))}>Sair</button>
          </div>
        </div>
      </div>
      <main id="conteudo" className="mx-auto w-full max-w-6xl px-4 py-6 lg:px-8 lg:py-8">
        {active.status === 'suspended' && <div className="mb-6"><Notice tone="warn">Esta empresa está suspensa. Você pode consultar e exportar os dados, mas não registrar novas operações. {can('billing.manage') && <Link href="/assinatura">Ver assinatura</Link>}</Notice></div>}
        {active.supportUntil && (
          <div className="mb-6 grid gap-3">
            <Notice tone="warn">Consulta de suporte até {formatDateTime(active.supportUntil)}. Só leitura, e cada consulta fica na auditoria desta empresa.</Notice>
            <Button tone="secondary" className="justify-self-start" onClick={() => void api('POST', `/platform/tenants/${active.tenantId}/support-access/end`).then(() => router.push('/plataforma'))}>Encerrar consulta</Button>
          </div>
        )}
        {feature && !active.features.includes(feature) && <div className="mb-6"><Notice tone="warn">O plano atual não inclui {FEATURE_LABEL[feature]}. O que já existe continua visível, mas não dá para criar nem ativar.</Notice></div>}
        {children}
      </main>
    </div>
  );
}

export default function PanelLayout({ children }: { children: ReactNode }) {
  return <SessionProvider><Shell>{children}</Shell></SessionProvider>;
}
