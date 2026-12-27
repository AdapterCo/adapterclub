'use client';
import { type CardWallet, WALLET_NAME, type WalletIssued, type WalletProvider } from '@club/contracts';
import { Button, Failure, Notice } from '@club/ui';
import { api, useAction, useApi } from '@club/ui/client';
import { useState } from 'react';

/** iPadOS se apresenta como Mac: a tela sensível ao toque diferencia. Mac com Safari também abre o passe. */
function fits(provider: WalletProvider) {
  const { userAgent: ua, maxTouchPoints } = navigator;
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1);
  const safariOnMac = /Macintosh/.test(ua) && /Version\/[\d.]+ Safari/.test(ua);
  return provider === 'apple' ? ios || safariOnMac : !ios;
}
const SIMULATED: Record<WalletProvider, string> = {
  apple: 'Ambiente de teste: o arquivo baixado não tem certificado da Apple, e o iPhone não vai aceitá-lo.',
  google: 'Ambiente de teste: o cartão foi criado só no simulador, nada foi para o Google.',
};

/** Atalho opcional. Sem carteira configurada ou compatível, nada aparece e o cartão web segue igual. */
export function Wallets({ cardId }: { cardId: string }) {
  const { data, reload, setData } = useApi<CardWallet[]>(`/me/cards/${cardId}/wallet`);
  const [notice, setNotice] = useState<string | null>(null);
  const action = useAction();
  const shown = data?.filter((w) => w.active || fits(w.provider)) ?? [];
  if (!shown.length) return null;
  const add = (w: CardWallet) => action.run(async () => {
    setNotice(null);
    const { url, simulated } = await api<WalletIssued>('POST', `/me/cards/${cardId}/wallet/${w.provider}`);
    if (simulated) setNotice(SIMULATED[w.provider]);
    // Antes do download: no Safari, abrir o arquivo cancela as buscas em andamento.
    await api<CardWallet[]>('GET', `/me/cards/${cardId}/wallet`).then(setData, () => undefined);
    if (url) window.location.assign(url);
  });
  const remove = (w: CardWallet) => action.run(async () => {
    setNotice(null);
    await api('DELETE', `/me/cards/${cardId}/wallet/${w.provider}`);
    setNotice(`O cartão da ${WALLET_NAME[w.provider]} foi desativado. Se ele ainda aparecer no celular, pode apagar.`);
    reload();
  });
  return (
    <section>
      <h2 className="mb-1">Cartão na carteira do celular</h2>
      <p className="mb-3 text-muted">Mostra seu saldo e um código para a equipe achar seu cadastro. O saldo pode demorar alguns minutos para atualizar.</p>
      <ul className="grid gap-3">
        {shown.map((w) => (
          <li key={w.provider} className="flex flex-wrap gap-3">
            {fits(w.provider) && <Button tone="secondary" busy={action.busy} onClick={() => void add(w)}>{w.active ? 'Abrir de novo na' : 'Adicionar à'} {WALLET_NAME[w.provider]}</Button>}
            {w.active && <Button tone="secondary" busy={action.busy} onClick={() => void remove(w)}>Desativar cartão da {WALLET_NAME[w.provider]}</Button>}
          </li>
        ))}
      </ul>
      <div className="mt-3 grid gap-3"><Failure error={action.error} />{notice && <Notice>{notice}</Notice>}</div>
    </section>
  );
}
