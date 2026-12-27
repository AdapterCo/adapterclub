import type { Metadata } from 'next';
import { OfflineNotice } from '@club/ui';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Adapter Club', template: '%s | Adapter Club' },
  description: 'Painel do estabelecimento no Adapter Club.',
  robots: { index: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="pt-BR">
      <body>{children}<OfflineNotice /></body>
    </html>
  );
}
