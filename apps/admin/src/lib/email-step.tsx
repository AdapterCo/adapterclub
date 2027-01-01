'use client';
import { Button, Dialog, Failure, TextField } from '@club/ui';
import { api, useAction } from '@club/ui/client';
import { useState } from 'react';
import { useSession } from './session';

/** Ações de quem ainda não confirmou o e-mail da conta. */
export function EmailActions() {
  const { reload } = useSession();
  const resend = useAction();
  const change = useAction();
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  return (
    <div className="grid w-full gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button tone="secondary" busy={resend.busy} onClick={() => { setSent(false); void resend.run(async () => { await api('POST', '/auth/staff/email/resend'); setSent(true); }); }}>Reenviar link</Button>
        <Button tone="secondary" onClick={reload}>Já confirmei</Button>
        <button type="button" className="min-h-11 font-semibold underline underline-offset-4" onClick={() => setOpen(true)}>Corrigir e-mail</button>
      </div>
      <p role="status">{sent ? 'Link enviado. Se não chegar em alguns minutos, olhe o spam.' : ''}</p>
      <Failure error={resend.error} />
      <Dialog title="Corrigir e-mail" open={open} onClose={() => setOpen(false)}>
        <form className="grid gap-4" noValidate onSubmit={(e) => {
          e.preventDefault();
          const body = Object.fromEntries(new FormData(e.currentTarget));
          void change.run(async () => {
            await api('POST', '/auth/staff/email/change', body);
            setOpen(false);
            setSent(true);
            reload();
          });
        }}>
          <p>Você passa a entrar com o novo endereço, e enviamos um link para ele.</p>
          <TextField label="Novo e-mail" name="email" type="email" autoComplete="email" required error={change.field('email')} />
          <TextField label="Sua senha" name="password" type="password" autoComplete="current-password" required error={change.field('password')} />
          <Failure error={change.error} />
          <Button type="submit" busy={change.busy} className="justify-self-start">Salvar e enviar link</Button>
        </form>
      </Dialog>
    </div>
  );
}
