'use client';
import { Button, Failure, TextField } from '@club/ui';
import { api, useAction } from '@club/ui/client';
import Link from 'next/link';
import { useState } from 'react';

export default function ForgotPage() {
  const action = useAction();
  const [sent, setSent] = useState(false);
  if (sent) {
    return (
      <div className="grid gap-4">
        <h1>Confira seu e-mail</h1>
        <p>Se houver uma conta com este endereço, o link para criar uma nova senha chega em instantes e vale por 1 hora.</p>
        <Link href="/entrar">Voltar para entrar</Link>
      </div>
    );
  }
  return (
    <form
      noValidate className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        const form = Object.fromEntries(new FormData(e.currentTarget));
        void action.run(async () => {
          await api('POST', '/auth/staff/password/forgot', form);
          setSent(true);
        });
      }}
    >
      <h1>Recuperar senha</h1>
      <TextField label="E-mail da conta" name="email" type="email" autoComplete="username" required error={action.field('email')} />
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy}>Enviar link</Button>
      <Link href="/entrar">Voltar para entrar</Link>
    </form>
  );
}
