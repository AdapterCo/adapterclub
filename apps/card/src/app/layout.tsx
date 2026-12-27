import type { Metadata, Viewport } from 'next';
import { OfflineNotice } from '@club/ui';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Meus cartões', template: '%s' },
  description: 'Seus cartões fidelidade no Adapter Club.',
};
export const viewport: Viewport = { themeColor: '#3b2a8c' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR">
      <body>
        <main className="mx-auto w-full max-w-md px-4 pt-6 pb-12">{children}</main>
        <OfflineNotice message="Você está sem internet. O saldo na tela pode estar desatualizado." />
      </body>
    </html>
  );
}
