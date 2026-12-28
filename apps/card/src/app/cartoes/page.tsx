'use client';
import type { CardSummary } from '@club/contracts';
import { Button, Dialog, Failure, Loading, Notice, StampRow, StoreCard } from '@club/ui';
import { api, useApi } from '@club/ui/client';
import { formatValue } from '@club/ui/money';
import Link from 'next/link';
import { useState } from 'react';
import { PhoneLogin, useCustomerSession } from '@/lib/shared';

function Cards({ phoneCode, onSignedOut }: { phoneCode: boolean; onSignedOut: () => void }) {
  const [leaving, setLeaving] = useState(false);
  const { data, error, reload } = useApi<CardSummary[]>('/me/cards');
  return (
    <div className="grid gap-6">
      <Failure error={error} retry={reload} />
      {!data && !error && <Loading />}
      {data?.length === 0 && <p>Você ainda não participa de nenhum clube. Aponte a câmera para o QR Code de um estabelecimento, ou aproxime o celular da tag NFC, para entrar.</p>}
      {data?.map((c) => {
        const { branding, name } = c.establishment;
        return (
          <Link key={c.id} href={`/cartoes/${c.id}`} className="block rounded-lg">
            <StoreCard name={name} logoUrl={branding.logoUrl} primaryColor={branding.primaryColor}>
              {c.availableRewards > 0 && <p className="justify-self-start rounded-lg bg-gold px-3 py-1 font-semibold text-ink">{c.availableRewards === 1 ? '1 recompensa para usar' : `${c.availableRewards} recompensas para usar`}</p>}
              {c.programs.slice(0, 1).map((p) => (
                <div key={p.id} className="grid gap-3">
                  <StampRow target={p.target} progress={p.progress} primaryColor={branding.primaryColor} secondaryColor={branding.secondaryColor} />
                  <p>{p.progress} de {p.target} carimbos para {p.reward.name}</p>
                </div>
              ))}
              {c.balances.length > 0 && <p className="font-semibold">{c.balances.map((b) => `${b.name}: ${formatValue(b.type, b.available)}`).join(', ')}</p>}
            </StoreCard>
          </Link>
        );
      })}
      <button type="button" className="min-h-11 justify-self-start underline underline-offset-4" onClick={() => setLeaving(true)}>Sair deste celular</button>
      <Dialog title="Sair deste celular?" open={leaving} onClose={() => setLeaving(false)}>
        <div className="grid gap-4">
          <p>{phoneCode ? 'Para voltar, você vai confirmar seu celular de novo.' : 'Seus cartões somem deste celular. Para abri-los de novo, você vai precisar ir a cada loja e pedir a liberação.'}</p>
          <Button onClick={() => void api('POST', '/auth/customer/logout').finally(onSignedOut)}>Sair</Button>
        </div>
      </Dialog>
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
      {session.signedIn === false && (session.phoneCode
        ? <PhoneLogin onSignedIn={() => session.setSignedIn(true)} />
        : <Notice>Não há cartões neste celular. Aponte a câmera para o QR Code de um estabelecimento, ou aproxime o celular da tag NFC, para entrar ou recuperar seu cartão.</Notice>)}
      {session.signedIn && <Cards phoneCode={session.phoneCode} onSignedOut={() => session.setSignedIn(false)} />}
    </>
  );
}
