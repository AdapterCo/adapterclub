'use client';
import { TextField } from '@club/ui';
import { useAction } from '@club/ui/client';
import { useRouter } from 'next/navigation';
import { SignInForm } from '@/lib/sign-in';

export default function InvitePage() {
  const router = useRouter();
  const action = useAction();
  return (
    <SignInForm action={action} path="/auth/staff/invite/accept" submit="Entrar na equipe" done={() => router.replace('/')} body={(form) => {
      const name = (form.get('name') as string).trim();
      return { token: window.location.hash.slice(1), password: form.get('password'), ...(name && { name }) };
    }}>
      <div>
        <h1>Entrar na equipe</h1>
        <p className="mt-1 text-muted">Primeiro acesso? Informe seu nome e crie uma senha. Se já usa o Adapter Club com este e-mail, basta a senha atual.</p>
      </div>
      <TextField label="Seu nome" name="name" autoComplete="name" error={action.field('name')} />
      <TextField label="Senha" name="password" type="password" autoComplete="new-password" required hint="Pelo menos 10 caracteres." error={action.field('password')} />
    </SignInForm>
  );
}
