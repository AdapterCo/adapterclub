'use client';
import { Button, Failure, TextField } from '@club/ui';
import { api, type useAction } from '@club/ui/client';
import { type ReactNode, useState } from 'react';

// O passo novo substitui os campos: leva o foco junto. Função fixa, para não roubar o foco a cada digitação.
const focus = (input: HTMLInputElement | null) => input?.focus();

type Props = { action: ReturnType<typeof useAction>; path: string; submit: string; done: () => void; body: (form: FormData) => Record<string, unknown>; children: ReactNode; after?: ReactNode };

/** Entrada com senha e, para quem ligou, o segundo passo com o código. Os campos da senha continuam preenchidos. */
export function SignInForm({ action, path, submit, done, body, children, after }: Props) {
  const [second, setSecond] = useState(false);
  return (
    <form noValidate className="grid gap-5" onSubmit={(e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      const code = (form.get('code') as string | null)?.trim();
      void action.run(async () => {
        try {
          await api('POST', path, { ...body(form), ...(code && { code }) });
        } catch (error) {
          if ((error as { code?: string }).code !== 'MFA_REQUIRED') throw error;
          setSecond(true);
          return;
        }
        done();
      });
    }}>
      <div className={second ? 'hidden' : 'grid gap-5'}>{children}</div>
      {second && <>
        <div>
          <h1>Confirme que é você</h1>
          <p className="mt-1 text-muted">Abra o aplicativo autenticador e digite o código de 6 números. Sem o aparelho, use um código de recuperação.</p>
        </div>
        <TextField label="Código de verificação" name="code" autoComplete="one-time-code" ref={focus} required error={action.field('code')} />
      </>}
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy}>{second ? 'Confirmar código' : submit}</Button>
      {second ? <button type="button" className="min-h-11 justify-self-start font-semibold underline underline-offset-4" onClick={() => { action.clear(); setSecond(false); }}>Voltar</button> : after}
    </form>
  );
}
