'use client';
import { Button, Failure, Notice, TextField } from '@club/ui';
import { api, useAction } from '@club/ui/client';
import Link from 'next/link';
import { useState } from 'react';

export default function ResetPage() {
  const action = useAction();
  const [done, setDone] = useState(false);
  if (done) {
    return (
      <div className="grid gap-4">
        <Notice tone="ok">Senha alterada. As outras sessões foram encerradas.</Notice>
        <Link href="/entrar">Entrar com a nova senha</Link>
      </div>
    );
  }
  return (
    <form
      noValidate className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        const password = new FormData(e.currentTarget).get('password');
        // O token vem no fragmento (#): não chega a servidores nem a logs de acesso.
        void action.run(async () => {
          await api('POST', '/auth/staff/password/reset', { token: window.location.hash.slice(1), password });
          setDone(true);
        });
      }}
    >
      <h1>Criar nova senha</h1>
      <TextField label="Nova senha" name="password" type="password" autoComplete="new-password" required hint="Pelo menos 10 caracteres." error={action.field('password')} />
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy}>Salvar senha</Button>
    </form>
  );
}
