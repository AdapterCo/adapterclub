import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { OfflineNotice } from '@/lib/shared';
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
        <OfflineNotice />
        <main className="mx-auto w-full max-w-md px-4 pt-6 pb-12">{children}</main>
      </body>
    </html>
  );
}
