'use client';
import { type AttendanceCustomer, inScope, type RedemptionResult } from '@club/contracts';
import { Button, Dialog, Failure, TextField } from '@club/ui';
import { api, useAction, useIdempotencyKey } from '@club/ui/client';
import { formatPoints } from '@club/ui/money';
import { useState } from 'react';

type Props = {
  action: string; name: string; terms: string; detail?: string; requiresCode: boolean;
  request: { path: string; body: Record<string, string> }; onDone: (message: string | null) => void;
};

/** Entrega em duas etapas, para recompensa conquistada ou troca por pontos: reserva e depois confirma. */
export function Redemption({ action: label, name, terms, detail, requiresCode, request, onDone }: Props) {
  const [reservation, setReservation] = useState<RedemptionResult | null>(null);
  const [code, setCode] = useState('');
  const action = useAction();
  const keys = useIdempotencyKey();
  const send = <T,>(path: string, body: unknown) => api<T>('POST', path, body, keys.keyFor(path + JSON.stringify(body)));

  const reserve = () => action.run(async () => {
    setReservation(await send<RedemptionResult>(request.path, request.body));
    keys.done();
  });
  const confirm = () => action.run(async () => {
    await send(`/tenant/redemptions/${reservation!.id}/confirm`, code ? { customerCode: code } : {});
    keys.done();
    setReservation(null);
    onDone(`Resgate confirmado: ${name}.`);
  });
  const cancel = () => action.run(async () => {
    try {
      if (reservation) await send(`/tenant/redemptions/${reservation.id}/cancel`, {});
    } finally {
      // Mesmo se falhar, a reserva vence sozinha: fecha e recarrega o estado real.
      keys.done();
      setReservation(null);
      setCode('');
      onDone(null);
    }
  });

  return (
    <>
      <Button tone="secondary" busy={action.busy && !reservation} onClick={() => void reserve()}>{label}</Button>
      {!reservation && <Failure error={action.error} />}
      <Dialog title="Confirmar entrega da recompensa" open={Boolean(reservation)} onClose={() => { if (reservation) void cancel(); }}>
        <div className="grid gap-4">
          <p className="font-display text-xl font-semibold">{name}</p>
          {detail && <p>{detail}</p>}
          {terms && <p className="text-muted">{terms}</p>}
          <p>Confirme só depois de entregar. Esta ação não pode ser desfeita. A reserva fica válida por 10 minutos.</p>
          {requiresCode && <TextField label="Código do cartão do cliente" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="off" autoCapitalize="characters" error={action.field('customerCode')} hint="O cliente toca em “Mostrar código” no cartão." />}
          <Failure error={action.error} />
          <div className="flex flex-wrap justify-end gap-3">
            <Button tone="secondary" disabled={action.busy} onClick={() => void cancel()}>Cancelar resgate</Button>
            <Button busy={action.busy} onClick={() => void confirm()}>Confirmar entrega</Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}

export function Catalog({ customer, unitId, onDone }: { customer: AttendanceCustomer; unitId: string; onDone: (message: string | null) => void }) {
  if (!customer.catalog.length) return null;
  return (
    <div>
      <h3 className="mb-2">Trocar pontos</h3>
      <ul className="divide-y divide-line border-y border-line">
        {customer.catalog.map((r) => {
          const balance = customer.balances.find((b) => b.id === r.pointsProgramId);
          const missing = Math.max(r.pointsCost, balance?.minRedeem ?? 0) - (balance?.available ?? 0);
          const blocked = r.soldOut ? 'Sem estoque'
            : r.limitReached ? 'Limite por cliente atingido'
              : !inScope(r.units, unitId) || !inScope(balance?.redemptionUnits ?? 'all', unitId) ? 'Não disponível nesta unidade'
                : missing > 0 ? `Faltam ${formatPoints(missing)}` : null;
          return (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <span><strong className="block">{r.name}</strong><span className="text-sm text-muted">{formatPoints(r.pointsCost)}</span></span>
              {blocked ? <span className="text-sm text-muted">{blocked}</span> : (
                <Redemption action="Trocar" name={r.name} terms={r.terms} detail={`Serão usados ${formatPoints(r.pointsCost)}.`} requiresCode={Boolean(balance?.requiresCode)}
                  request={{ path: '/tenant/redemptions/exchange', body: { customerId: customer.id, rewardId: r.id, unitId } }} onDone={onDone} />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
