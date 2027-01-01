import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Página não encontrada' };

export default function NotFound() {
  return (
    <div className="py-10">
      <h1>Página não encontrada</h1>
      <p className="mt-3">O endereço pode estar incorreto. Abra de novo o link ou o QR Code da loja.</p>
      <p className="mt-5"><Link href="/cartoes">Ver meus cartões</Link></p>
    </div>
  );
}
