'use client';
import type { MfaStatus } from '@club/contracts';
import { Button, Failure, Loading, Notice, QrImage, TextField } from '@club/ui';
import { api, useAction, useApi } from '@club/ui/client';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';

type Setup = { secret: string; svg: string };

function Step({ fields, submit, danger, run }: { fields: { name: 'password' | 'code'; label: string }[]; submit: string; danger?: boolean; run: (body: Record<string, FormDataEntryValue>) => Promise<void> }): ReactNode {
  const action = useAction();
  return (
    <form noValidate className="grid gap-4" onSubmit={(e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.currentTarget));
      void action.run(() => run(body));
    }}>
      {fields.map((f) => <TextField key={f.name} label={f.label} name={f.name} required type={f.name === 'password' ? 'password' : 'text'} autoComplete={f.name === 'password' ? 'current-password' : 'one-time-code'} error={action.field(f.name)} />)}
      <Failure error={action.error} />
      <Button type="submit" tone={danger ? 'danger' : 'primary'} busy={action.busy} className="justify-self-start">{submit}</Button>
    </form>
  );
}

function ChangePassword() {
  const action = useAction();
  const [done, setDone] = useState(false);
  return (
    <section className="grid gap-3 border-t border-line pt-6">
      <h2>Trocar a senha</h2>
      <p className="text-muted">Você continua conectado aqui. Os outros aparelhos precisam entrar de novo.</p>
      <form noValidate className="grid gap-4" onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        setDone(false);
        void action.run(async () => {
          await api('POST', '/auth/staff/password/change', Object.fromEntries(new FormData(form)));
          form.reset();
          setDone(true);
        });
      }}>
        <TextField label="Senha atual" name="currentPassword" type="password" autoComplete="current-password" required error={action.field('currentPassword')} />
        <TextField label="Nova senha" name="password" type="password" autoComplete="new-password" required hint="Pelo menos 10 caracteres." error={action.field('password')} />
        <Failure error={action.error} />
        {done && <Notice tone="ok">Senha trocada.</Notice>}
        <Button type="submit" tone="secondary" busy={action.busy} className="justify-self-start">Trocar senha</Button>
      </form>
    </section>
  );
}

export default function SecurityPage() {
  const { data, error, reload } = useApi<MfaStatus>('/auth/staff/mfa');
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  if (error?.status === 401) return <p>Sua sessão terminou. <Link href="/entrar">Entrar de novo</Link></p>;
  if (error) return <Failure error={error} retry={reload} />;
  if (!data) return <Loading />;
  const back = <p><Link href="/">Voltar ao painel</Link></p>;
  if (codes) return (
    <div className="grid gap-5">
      <h1>Guarde os códigos de recuperação</h1>
      <p>Cada um entra uma vez no lugar do aplicativo, se você perder o aparelho. Eles não aparecem de novo.</p>
      <ul className="grid grid-cols-2 gap-2 rounded-lg border border-line p-4 font-mono">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
      <Button className="justify-self-start" onClick={() => { setCodes(null); setSetup(null); reload(); }}>Já guardei</Button>
    </div>
  );
  if (data.enabled) return (
    <div className="grid gap-6">
      <h1>Segurança da conta</h1>
      <h2>Verificação em duas etapas</h2>
      <Notice tone="ok">Ligada. Restam {data.recoveryLeft} códigos de recuperação.</Notice>
      <section className="grid gap-3">
        <h3>Trocar os códigos de recuperação</h3>
        <p className="text-muted">Os anteriores deixam de valer.</p>
        <Step fields={[{ name: 'code', label: 'Código do aplicativo' }]} submit="Gerar novos códigos" run={async (body) => setCodes((await api<{ recoveryCodes: string[] }>('POST', '/auth/staff/mfa/recovery-codes', body)).recoveryCodes)} />
      </section>
      <details>
        <summary className="min-h-11 cursor-pointer font-semibold">Desligar a verificação</summary>
        <div className="mt-3"><Step danger fields={[{ name: 'password', label: 'Senha' }, { name: 'code', label: 'Código atual ou de recuperação' }]} submit="Desligar" run={async (body) => { await api('POST', '/auth/staff/mfa/disable', body); reload(); }} /></div>
      </details>
      <ChangePassword />
      {back}
    </div>
  );
  if (setup) return (
    <div className="grid gap-5">
      <h1>Ligue o aplicativo</h1>
      <p>Leia o QR com um aplicativo autenticador, como Google Authenticator, Microsoft Authenticator ou 1Password.</p>
      <div className="max-w-56"><QrImage svg={setup.svg} label="QR para o aplicativo autenticador" /></div>
      <p className="text-sm">Sem câmera? Digite esta chave no aplicativo: <span className="font-mono break-all">{setup.secret.match(/.{4}/g)!.join(' ')}</span></p>
      <Step fields={[{ name: 'code', label: 'Código que apareceu no aplicativo' }]} submit="Ligar verificação" run={async (body) => setCodes((await api<{ recoveryCodes: string[] }>('POST', '/auth/staff/mfa/enable', body)).recoveryCodes)} />
    </div>
  );
  return (
    <div className="grid gap-5">
      <h1>Segurança da conta</h1>
      <div>
        <h2>Verificação em duas etapas</h2>
        <p className="mt-1 text-muted">Desligada. Com ela, entrar exige a senha e um código do seu celular. Protege a conta mesmo que alguém descubra a senha.</p>
      </div>
      <Step fields={[{ name: 'password', label: 'Confirme sua senha' }]} submit="Começar" run={async (body) => setSetup(await api<Setup>('POST', '/auth/staff/mfa/setup', body))} />
      <ChangePassword />
      {back}
    </div>
  );
}
