'use client';
import type { CardSummary, Establishment } from '@club/contracts';
import { Button, Checkbox, Failure, Loading, Notice, TextField } from '@club/ui';
import { api, useAction, useApi } from '@club/ui/client';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { forgetReferral, rememberReferral, savedReferral } from '@/lib/referral';
import { PhoneLogin, useCustomerSession } from '@/lib/shared';

/** Identificador aleatório por aba, só para medir conversão. Não carrega origem nem dado pessoal. */
function captureSessionId(code: string) {
  const key = `acesso:${code}`;
  const saved = sessionStorage.getItem(key);
  if (saved) return saved;
  const id = crypto.randomUUID();
  sessionStorage.setItem(key, id);
  return id;
}

function Join({ establishment }: { establishment: Establishment }) {
  const router = useRouter();
  const action = useAction();
  const cards = useApi<CardSummary[]>('/me/cards');
  const [accepted, setAccepted] = useState(false);
  const { branding, code, name } = establishment;
  const existing = cards.data?.find((c) => c.establishment.code === code)?.id;
  useEffect(() => { if (existing) router.replace(`/cartoes/${existing}`); }, [existing, router]);
  if (cards.error) return <Failure error={cards.error} retry={cards.reload} />;
  if (!cards.data || existing) return <Loading label="Abrindo seu cartão" />;
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const [email, birthDate] = [f.get('email'), f.get('birthDate')];
      const referral = savedReferral(code);
      void action.run(async () => {
        const { cardId } = await api<{ cardId: string }>('POST', `/public/establishments/${code}/join`, {
          ...(email && { email }), ...(birthDate && { birthDate }), name: f.get('name'), acceptTerms: accepted, marketingOptIn: f.get('marketing') === 'on', captureSessionId: captureSessionId(code), ...(referral && { referral }),
        });
        forgetReferral(code);
        router.replace(`/cartoes/${cardId}`);
      });
    }}>
      <h2>Complete seu cadastro</h2>
      <TextField label="Seu nome" name="name" autoComplete="name" required error={action.field('name')} />
      <TextField label="E-mail (opcional)" name="email" type="email" autoComplete="email" error={action.field('email')} />
      <TextField label="Data de nascimento (opcional)" name="birthDate" type="date" autoComplete="bday" error={action.field('birthDate')} />
      <div>
        <details><summary className="min-h-11 py-2 font-medium">Ler os termos do programa</summary><p className="whitespace-pre-line">{branding.terms}</p></details>
        <details><summary className="min-h-11 py-2 font-medium">Ler o aviso de privacidade</summary><p className="whitespace-pre-line">{branding.privacyNotice}</p></details>
        <Checkbox label="Li e aceito os termos do programa" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} error={accepted ? undefined : action.field('acceptTerms')} />
        <Checkbox label={`Quero receber promoções de ${name}`} name="marketing" hint="Opcional. Seus benefícios não dependem disso e você pode mudar quando quiser." />
      </div>
      <Failure error={action.error} />
      <Button type="submit" busy={action.busy}>Entrar no clube</Button>
    </form>
  );
}

export function Entry({ establishment }: { establishment: Establishment }) {
  const session = useCustomerSession();
  const { code } = establishment;
  const [invited, setInvited] = useState(false);
  useEffect(() => {
    const sessionId = captureSessionId(code);
    const referralCode = new URLSearchParams(location.search).get('ref')?.toUpperCase();
    const valid = referralCode && /^[A-Z0-9]{8}$/.test(referralCode);
    if (valid) rememberReferral(code, { code: referralCode, sessionId });
    setInvited(savedReferral(code) !== null);
    // Medição sem efeito para o cliente: se falhar, nada muda na página.
    api('POST', `/public/establishments/${code}/sessions`, { sessionId, ...(valid && { referralCode }) }).catch(() => {});
  }, [code]);
  if (session.error) return <Failure error={session.error} retry={session.retry} />;
  if (session.signedIn === null) return <Loading />;
  return (
    <section aria-label="Participar" className="rounded-2xl bg-paper p-5 ring-1 ring-line">
      {invited && establishment.referral && <div className="mb-4"><Notice>Você abriu um convite. Se ainda não participa, cadastre-se por aqui para a indicação contar.</Notice></div>}
      {session.signedIn ? <Join establishment={establishment} /> : (
        <>
          <h2 className="mb-4">Entre para participar</h2>
          <PhoneLogin onSignedIn={() => session.setSignedIn(true)} />
        </>
      )}
    </section>
  );
}
