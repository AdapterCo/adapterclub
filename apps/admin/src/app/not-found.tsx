import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Página não encontrada' };

export default function NotFound() {
  return (
    <main className="mx-auto max-w-md px-6 py-16">
      <h1>Página não encontrada</h1>
      <p className="mt-3">O endereço pode estar incorreto ou a página mudou de lugar. Se você procura o cartão de uma loja, abra de novo o link ou o QR Code dela.</p>
      <p className="mt-5"><Link href="/">Ir para o painel</Link></p>
    </main>
  );
}
