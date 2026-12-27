'use client';
import type { CardSummary } from '@club/contracts';
import { Badge, Failure, Loading, StampCard } from '@club/ui';
import { api, useApi } from '@club/ui/client';
import { formatValue } from '@club/ui/money';
import Link from 'next/link';
import { PhoneLogin, useCustomerSession } from '@/lib/shared';

function Cards({ onSignedOut }: { onSignedOut: () => void }) {
  const { data, error, reload } = useApi<CardSummary[]>('/me/cards');
  return (
    <div className="grid gap-6">
      <Failure error={error} retry={reload} />
      {!data && !error && <Loading />}
      {data?.length === 0 && <p>Você ainda não participa de nenhum clube. Aponte a câmera para o QR Code de um estabelecimento, ou aproxime o celular da tag NFC, para entrar.</p>}
      {data?.map((c) => {
        const { branding, name } = c.establishment;
        const program = c.programs[0];
        return (
          <Link key={c.id} href={`/cartoes/${c.id}`} aria-label={`Abrir cartão de ${name}`} className="block rounded-2xl">
            {program
              ? <StampCard establishment={name} programName={program.name} rewardName={program.reward.name} logoUrl={branding.logoUrl} primaryColor={branding.primaryColor} secondaryColor={branding.secondaryColor} target={program.target} progress={program.progress} />
              : <span className="block rounded-2xl bg-paper p-5 font-display text-xl font-semibold">{name}</span>}
            {c.balances.length > 0 && <span className="mt-2 block font-medium">{c.balances.map((b) => `${b.name}: ${formatValue(b.type, b.available)}`).join(', ')}</span>}
            {c.availableRewards > 0 && <span className="mt-2 block"><Badge tone="ok">{c.availableRewards === 1 ? '1 recompensa para usar' : `${c.availableRewards} recompensas para usar`}</Badge></span>}
          </Link>
        );
      })}
      <button type="button" className="min-h-11 justify-self-start underline underline-offset-4" onClick={() => void api('POST', '/auth/customer/logout').finally(onSignedOut)}>Sair</button>
    </div>
  );
}

export default function MyCardsPage() {
  const session = useCustomerSession();
  return (
    <>
      <h1 className="mb-5">Meus cartões</h1>
      <Failure error={session.error} retry={session.retry} />
      {session.signedIn === null && !session.error && <Loading />}
      {session.signedIn === false && <PhoneLogin onSignedIn={() => session.setSignedIn(true)} />}
      {session.signedIn && <Cards onSignedOut={() => session.setSignedIn(false)} />}
    </>
  );
}
