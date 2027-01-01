'use client';
import { Button, Failure, Notice } from '@club/ui';
import { api, useAction } from '@club/ui/client';
import Link from 'next/link';
import { useState } from 'react';

/** Exige o toque no botão: programas que abrem links de e-mail sozinhos não confirmam a conta de ninguém. */
export default function ConfirmEmailPage() {
  const action = useAction();
  const [done, setDone] = useState(false);
  if (done) return (
    <div className="grid gap-4">
      <h1>Confirmar e-mail</h1>
      <Notice tone="ok">E-mail confirmado. Agora você pode publicar o seu clube.</Notice>
      <Link href="/">Abrir o painel</Link>
    </div>
  );
  return (
    <div className="grid gap-5">
      <div>
        <h1>Confirmar e-mail</h1>
        <p className="mt-1 text-muted">Confirme só se foi você que criou a conta no Adapter Club.</p>
      </div>
      <Failure error={action.error} />
      {/* O token vem no fragmento (#): não chega a servidores nem a logs de acesso. */}
      <Button className="justify-self-start" busy={action.busy} onClick={() => void action.run(async () => {
        await api('POST', '/auth/staff/email/confirm', { token: window.location.hash.slice(1) });
        setDone(true);
      })}>Confirmar e-mail</Button>
      {action.error && <p>Para receber outro link, <Link href="/">abra o painel</Link> e use Reenviar link.</p>}
    </div>
  );
}
