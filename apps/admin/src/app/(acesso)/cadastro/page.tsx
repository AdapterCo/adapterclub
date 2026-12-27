'use client';
import { Button, Failure, TextField } from '@club/ui';
import { api, useAction } from '@club/ui/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

export default function RegisterPage() {
  const router = useRouter();
  const action = useAction();
  return (
    <form
      noValidate className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        const form = Object.fromEntries(new FormData(e.currentTarget));
        void action.run(async () => {
          await api('POST', '/auth/staff/register', form);
          router.replace('/nova-empresa');
        });
      }}
    >
      <h1>Criar conta</h1>
      <TextField label="Seu nome" name="name" autoComplete="name" required error={action.field('name')} />
      <TextField label="E-mail" name="email" type="email" autoComplete="username" required error={action.field('email')} />
      <TextField label="Senha" name="password" type="password" autoComplete="new-password" required hint="Pelo menos 10 caracteres." error={action.field('password')} />
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy}>Criar conta</Button>
      <p>Já tem conta? <Link href="/entrar">Entrar</Link></p>
    </form>
  );
}
