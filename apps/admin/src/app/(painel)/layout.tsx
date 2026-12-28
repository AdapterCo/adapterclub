'use client';
import type { StaticImageData } from 'next/image';
import { type Feature, FEATURE_LABEL, type Permission } from '@club/contracts';
import { Button, Notice } from '@club/ui';
import { api, formatDateTime } from '@club/ui/client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import logo from '@/lib/adapter-logo.svg';
import { SessionProvider, useSession } from '@/lib/session';

type Item = { href: string; label: string; permission?: Permission; feature?: Feature };
/** Agrupado pelo que a pessoa vem fazer, do mais ao menos frequente. */
const MENU: { title: string; items: Item[] }[] = [
  { title: 'Dia a dia', items: [
    { href: '/', label: 'Visão geral' },
    { href: '/atendimento', label: 'Atendimento', permission: 'customer.read' },
    { href: '/relatorios', label: 'Relatórios', permission: 'report.read' },
  ] },
  { title: 'Relacionamento', items: [
    { href: '/clientes', label: 'Clientes', permission: 'customer.read' },
    { href: '/segmentos', label: 'Segmentos', permission: 'customer.read', feature: 'segments' },
    { href: '/pendencias', label: 'Pendências', permission: 'customer.manage' },
  ] },
  { title: 'Benefícios', items: [
    { href: '/programas', label: 'Programas de fidelidade', permission: 'campaign.manage' },
    { href: '/recompensas', label: 'Recompensas', permission: 'campaign.manage' },
    { href: '/cupons', label: 'Cupons', permission: 'campaign.manage', feature: 'coupons' },
    { href: '/indicacoes', label: 'Indicações', permission: 'customer.read', feature: 'referrals' },
  ] },
  { title: 'Divulgação', items: [
    { href: '/captacao', label: 'QR Code e NFC' },
    { href: '/campanhas', label: 'Campanhas', permission: 'campaign.manage', feature: 'campaigns' },
    { href: '/automacoes', label: 'Automações', permission: 'campaign.manage', feature: 'automations' },
  ] },
  { title: 'Sua empresa', items: [
    { href: '/servicos', label: 'Serviços e produtos', permission: 'campaign.manage' },
    { href: '/personalizacao', label: 'Personalização', permission: 'tenant.manage' },
    { href: '/unidades', label: 'Unidades', permission: 'unit.manage' },
    { href: '/equipe', label: 'Equipe', permission: 'members.manage' },
    { href: '/integracoes', label: 'Integrações', permission: 'integration.manage', feature: 'integrations' },
    { href: '/auditoria', label: 'Auditoria', permission: 'audit.read' },
    { href: '/configuracoes', label: 'Configurações', permission: 'tenant.manage' },
    { href: '/assinatura', label: 'Assinatura', permission: 'billing.manage' },
  ] },
];
const NAV = MENU.flatMap((g) => g.items);

function Shell({ children }: { children: ReactNode }) {
  const { me, active, can, reload } = useSession();
  const pathname = usePathname();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const nav = useRef<HTMLElement>(null);
  // O menu rola sozinho até a página atual, sem mexer na rolagem do conteúdo.
  useEffect(() => {
    const current = nav.current?.querySelector<HTMLElement>('[aria-current]');
    if (!nav.current || !current) return;
    const [box, item] = [nav.current.getBoundingClientRect(), current.getBoundingClientRect()];
    if (item.bottom > box.bottom) nav.current.scrollTop += item.bottom - box.bottom + 16;
  }, [pathname]);
  /** O Atendimento ocupa a largura toda: a barra de busca e a conta encostam nas bordas. */
  const wide = pathname === '/atendimento';
  const feature = NAV.find((n) => n.href !== '/' && pathname.startsWith(n.href))?.feature;
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[13rem_minmax(0,1fr)]">
      <a href="#conteudo" className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:bg-paper focus:p-3">Ir para o conteúdo</a>
      <div className="border-line bg-paper max-lg:border-b lg:border-r">
        <div className="lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col">
          <div className="flex h-18 items-center justify-between gap-3 px-4 lg:px-5">
            <img src={(logo as StaticImageData).src} alt="Adapter Club" className="h-11 w-auto" />
            <button type="button" aria-expanded={open} aria-controls="menu" onClick={() => setOpen(!open)} className="min-h-11 rounded-lg px-3 font-semibold ring-1 ring-field lg:hidden">Menu</button>
          </div>
          <div id="menu" className={`${open ? 'block' : 'hidden'} min-h-0 flex-1 lg:flex lg:flex-col`}>
            <nav ref={nav} aria-label="Principal" className="grid content-start pt-2 pb-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
              {MENU.map(({ title, items }, n) => {
                const allowed = items.filter((i) => !i.permission || can(i.permission));
                if (!allowed.length) return null;
                return (
                  <div key={title} className="border-line py-2 not-first:border-t">
                    <p id={`${menuId}-${n}`} className="sr-only">{title}</p>
                    <ul aria-labelledby={`${menuId}-${n}`}>
                      {allowed.map(({ href, label }) => {
                        const current = href === '/' ? pathname === '/' : pathname.startsWith(href);
                        return (
                          <li key={href}>
                            <Link href={href} onClick={() => setOpen(false)} aria-current={current ? 'page' : undefined} className={`flex min-h-11 items-center px-5 leading-tight lg:min-h-9 ${current ? 'bg-ink font-semibold text-white' : 'font-medium hover:bg-wash'}`}>{label}</Link>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
            </nav>
            <div className="border-t border-line px-5 py-3 text-sm">
              {me.tenants.length > 1 && (
                <label className="mb-2 grid gap-1">
                  Empresa
                  <select
                    value={active.tenantId} className="min-h-11 rounded-lg border border-field bg-paper px-2 text-ink"
                    onChange={(e) => void api('POST', '/auth/staff/select-tenant', { tenantId: e.target.value }).then(() => { router.push('/'); reload(); })}
                  >
                    {me.tenants.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                  </select>
                </label>
              )}
              <span className="block truncate">{active.tenantName}</span>
              <span className="block truncate font-semibold">{me.name}</span>
              {me.isPlatformAdmin && <Link href="/plataforma" className="flex min-h-11 items-center underline underline-offset-4 lg:min-h-8">Administração da plataforma</Link>}
              <div className="flex flex-wrap justify-between gap-x-4">
                <Link href="/seguranca" className="flex min-h-11 items-center underline underline-offset-4 lg:min-h-8">Segurança da conta</Link>
                <button type="button" className="min-h-11 underline underline-offset-4 lg:min-h-8" onClick={() => void api('POST', '/auth/staff/logout').finally(() => router.replace('/entrar'))}>Sair</button>
              </div>
            </div>
          </div>
        </div>
      </div>
      <main id="conteudo" className={`min-w-0 ${wide ? '[&>.mb-6]:m-4' : 'w-full max-w-6xl px-4 py-6 lg:px-8 lg:py-8'}`}>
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
