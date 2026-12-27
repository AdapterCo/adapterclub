'use client';
import { TextField } from '@club/ui';
import { useAction } from '@club/ui/client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { SignInForm } from '@/lib/sign-in';

export default function LoginPage() {
  const router = useRouter();
  const action = useAction();
  return (
    <SignInForm action={action} path="/auth/staff/login" submit="Entrar" done={() => router.replace('/')} body={(form) => ({ email: form.get('email'), password: form.get('password') })} after={
      <p className="flex flex-wrap justify-between gap-3">
        <Link href="/recuperar-senha">Esqueci a senha</Link>
        <Link href="/cadastro">Criar conta</Link>
      </p>
    }>
      <h1>Entrar no painel</h1>
      <TextField label="E-mail" name="email" type="email" autoComplete="username" required error={action.field('email')} />
      <TextField label="Senha" name="password" type="password" autoComplete="current-password" required error={action.field('password')} />
    </SignInForm>
  );
}
