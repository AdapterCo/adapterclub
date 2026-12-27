'use client';
import { WALLET_NAME, WALLET_PROBLEM, type WalletStatus } from '@club/contracts';
import { Badge, Failure, Loading, Notice, Panel } from '@club/ui';
import { useApi } from '@club/ui/client';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function WalletsPanel() {
  const { data, error, reload } = useApi<WalletStatus[]>('/tenant/wallets');
  return (
    <Panel title="Cartão na carteira do celular">
      <Failure error={error} retry={reload} />
      {!data && !error && <Loading />}
      {data && (
        <div className="grid gap-4">
          <p>O cliente pode guardar o cartão na carteira do celular. É opcional: o cartão web funciona sempre.</p>
          {data.some((w) => w.mode === 'dev') && <Notice tone="warn">Simulador: nenhum cartão chega à Apple nem ao Google. As integrações oficiais ainda não foram homologadas.</Notice>}
          {data.some((w) => w.mode === 'on') && <Notice tone="warn">A integração com as carteiras ainda não foi homologada. Teste em um aparelho seu antes de divulgar.</Notice>}
          <ul>
            {data.map((w) => (
              <li key={w.provider} className="grid gap-1 border-b border-line py-3">
                <span className="flex flex-wrap items-center gap-2"><strong>{WALLET_NAME[w.provider]}</strong>
                  <Badge tone={w.problem ? 'danger' : w.mode === 'off' ? 'neutral' : w.mode === 'dev' ? 'warn' : 'ok'}>{w.problem ? 'Com problema' : w.mode === 'off' ? 'Não configurada' : w.mode === 'dev' ? 'Simulador' : 'Ligada'}</Badge></span>
                {w.problem ? <span>{WALLET_PROBLEM[w.problem]} O botão não aparece para os clientes até o responsável pelo sistema corrigir.</span>
                  : w.mode === 'off' ? <span className="text-muted">O botão não aparece para os clientes.</span>
                    : <span className="text-muted">{count(w.active, 'cartão emitido', 'cartões emitidos')}{w.mode === 'on' && `, ${w.saved} no celular do cliente`}</span>}
                {w.pending > 0 && <span className="text-muted">{count(w.pending, 'cartão esperando atualização', 'cartões esperando atualização')}</span>}
                {w.failing > 0 && <span>{count(w.failing, 'cartão não atualizou', 'cartões não atualizaram')} na última tentativa. O sistema tenta de novo sozinho.</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Panel>
  );
}
