'use client';
import type { CardSummary, DeviceRequest, Establishment, JoinResult } from '@club/contracts';
import { Button, Checkbox, Failure, Loading, Notice, QrImage, TextField } from '@club/ui';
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

/** O celular informado já tem cartão. A equipe lê este código e libera; a tela confere sozinha. */
function Release({ establishment, phone, onBack }: { establishment: Establishment; phone: string; onBack: () => void }) {
  const router = useRouter();
  const action = useAction();
  const [request, setRequest] = useState<DeviceRequest | null>(null);
  const [expired, setExpired] = useState(false);
  const { code, name } = establishment;
  const ask = () => action.run(async () => { setRequest(await api<DeviceRequest>('POST', '/me/device-requests', { code, phone })); setExpired(false); });
  useEffect(() => {
    if (!request) return;
    const timer = setInterval(() => {
      if (Date.parse(request.expiresAt) <= Date.now()) setExpired(true);
      // Sem rede agora, tenta de novo na próxima volta.
      api<CardSummary[]>('GET', '/me/cards').then((cards) => {
        const card = cards.find((c) => c.establishment.code === code);
        if (card) router.replace(`/cartoes/${card.id}`);
      }, () => {});
    }, 4000);
    return () => clearInterval(timer);
  }, [request, code, router]);
  return (
    <div className="grid gap-4">
      <h2>Este número já tem cartão</h2>
      <p>O número {phone} já participa do clube de {name}. Para proteger seus benefícios, a equipe precisa liberar o cartão neste aparelho.</p>
      {request && !expired ? (
        <div className="grid gap-4 text-center" aria-live="polite">
          <QrImage svg={request.svg} label="QR Code para a equipe liberar seu cartão" />
          <p data-testid="device-code" className="font-display text-3xl font-bold tracking-wide">{request.code}</p>
          <p className="text-muted">Mostre à equipe. O código vale por 10 minutos e seu cartão abre aqui assim que for liberado.</p>
        </div>
      ) : (
        <>
          {expired && <Notice tone="warn">Este código venceu.</Notice>}
          <Button busy={action.busy} onClick={() => void ask()}>{expired ? 'Gerar outro código' : 'Estou na loja, mostrar código'}</Button>
        </>
      )}
      <Failure error={action.error} />
      <button type="button" className="min-h-11 justify-self-start underline underline-offset-4" onClick={onBack}>Digitei o número errado</button>
    </div>
  );
}

function Join({ establishment, signedIn, phoneCode }: { establishment: Establishment; signedIn: boolean; phoneCode: boolean }) {
  const router = useRouter();
  const action = useAction();
  const cards = useApi<CardSummary[]>(signedIn ? '/me/cards' : null);
  const [taken, setTaken] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const { branding, code, name } = establishment;
  const existing = cards.data?.find((c) => c.establishment.code === code)?.id;
  useEffect(() => { if (existing) router.replace(`/cartoes/${existing}`); }, [existing, router]);
  if (cards.error) return <Failure error={cards.error} retry={cards.reload} />;
  if ((signedIn && !cards.data) || existing) return <Loading label="Abrindo seu cartão" />;
  if (taken) return <Release establishment={establishment} phone={taken} onBack={() => setTaken(null)} />;
  return (
    <form className="grid gap-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const [email, birthDate, phone] = ['email', 'birthDate', 'phone'].map((k) => f.get(k) as string | null);
      const referral = savedReferral(code);
      void action.run(async () => {
        const { cardId } = await api<JoinResult>('POST', `/public/establishments/${code}/join`, {
          ...(phone !== null && { phone }), ...(email && { email }), ...(birthDate && { birthDate }), name: f.get('name'), acceptTerms: accepted, marketingOptIn: f.get('marketing') === 'on', captureSessionId: captureSessionId(code), ...(referral && { referral }),
        });
        if (!cardId) return setTaken(phone ?? null);
        forgetReferral(code);
        router.replace(`/cartoes/${cardId}`);
      });
    }}>
      <h2>{phoneCode ? 'Complete seu cadastro' : 'Entre para participar'}</h2>
      <TextField label="Seu nome" name="name" autoComplete="name" required error={action.field('name')} />
      {!phoneCode && <TextField label="Seu celular com DDD" name="phone" type="tel" inputMode="tel" autoComplete="tel" required placeholder="(11) 90000-0000" hint="Confira o número: ele identifica você na loja." error={action.field('phone')} />}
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
      {session.signedIn || !session.phoneCode ? <Join establishment={establishment} signedIn={session.signedIn} phoneCode={session.phoneCode} /> : (
        <>
          <h2 className="mb-4">Entre para participar</h2>
          <PhoneLogin onSignedIn={() => session.setSignedIn(true)} />
        </>
      )}
    </section>
  );
}
