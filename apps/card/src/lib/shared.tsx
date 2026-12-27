'use client';
import { Button, Failure, Notice, TextField } from '@club/ui';
import { api, ApiFailure, useAction } from '@club/ui/client';
import { useEffect, useState, useSyncExternalStore } from 'react';

const subscribe = (update: () => void) => {
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  return () => {
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
  };
};
export function OfflineNotice() {
  const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
  return online ? null : <Notice tone="warn">Você está sem internet. O saldo na tela pode estar desatualizado.</Notice>;
}

/** null enquanto confere. Sessão ativa também é renovada. */
export function useCustomerSession() {
  const [state, setState] = useState<{ signedIn: boolean | null; error: ApiFailure | null }>({ signedIn: null, error: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    api('GET', '/auth/customer/me').then(
      () => { if (live) setState({ signedIn: true, error: null }); },
      (e: unknown) => {
        if (!live) return;
        const failure = e instanceof ApiFailure ? e : null;
        setState(failure && failure.status !== 401 ? { signedIn: null, error: failure } : { signedIn: false, error: null });
      },
    );
    return () => { live = false; };
  }, [attempt]);
  return { ...state, retry: () => setAttempt((n) => n + 1), setSignedIn: (signedIn: boolean) => setState({ signedIn, error: null }) };
}

export function PhoneLogin({ onSignedIn }: { onSignedIn: () => void }) {
  const [phone, setPhone] = useState('');
  const [sent, setSent] = useState(false);
  const [resent, setResent] = useState(false);
  const action = useAction();
  if (!sent) {
    return (
      <form className="grid gap-4" noValidate onSubmit={(e) => { e.preventDefault(); void action.run(async () => { await api('POST', '/auth/customer/otp/request', { phone }); setSent(true); }); }}>
        <TextField label="Seu celular com DDD" type="tel" inputMode="tel" autoComplete="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="(11) 90000-0000" hint="Enviaremos um código de 6 números para confirmar que o número é seu." error={action.field('phone')} />
        <Failure error={action.error} />
        <Button type="submit" busy={action.busy}>Receber código</Button>
      </form>
    );
  }
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const code = new FormData(e.currentTarget).get('code');
      void action.run(async () => { await api('POST', '/auth/customer/otp/verify', { phone, code }); onSignedIn(); });
    }}>
      <TextField label="Código recebido" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required className="text-center font-display text-2xl tracking-[0.3em]" hint={`Enviado para ${phone}.`} error={action.field('code')} />
      <Failure error={action.error} />
      {resent && <Notice>Pedimos um novo código. Use o mais recente.</Notice>}
      <Button type="submit" busy={action.busy}>Confirmar código</Button>
      <div className="flex flex-wrap justify-between gap-2">
        <button type="button" className="min-h-11 underline underline-offset-4" onClick={() => { setSent(false); setResent(false); action.clear(); }}>Trocar número</button>
        <button type="button" className="min-h-11 underline underline-offset-4" disabled={action.busy} onClick={() => void action.run(async () => { await api('POST', '/auth/customer/otp/request', { phone }); setResent(true); })}>Enviar outro código</button>
      </div>
    </form>
  );
}
