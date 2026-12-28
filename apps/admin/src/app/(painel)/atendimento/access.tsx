'use client';
import type { AttendanceCustomer } from '@club/contracts';
import { Button, Failure, TextField } from '@club/ui';
import { api, useAction } from '@club/ui/client';
import { useState } from 'react';

type Props = { customer: AttendanceCustomer; onDone: (customer: AttendanceCustomer, message: string) => void };

/** O QR lido é de um celular novo que pede um cartão existente. Nada mais aparece até a equipe decidir. */
/** (11) 90000-0001: como a equipe lê em voz alta para conferir. */
export const phone = (value: string) => value.replace(/^\+55(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3');

export function ReleaseDevice({ customer, onDone, onCancel }: Props & { onCancel: () => void }) {
  const action = useAction();
  return (
    <div className="grid gap-4 rounded-xl bg-warn-soft p-4">
      <h3>Liberar o cartão neste celular?</h3>
      <p>Um celular novo pede acesso a este cartão. Antes de liberar, confira com a pessoa o nome completo e o número <strong>{phone(customer.phone)}</strong>. Na dúvida, peça um documento.</p>
      <p>Ao liberar, o celular antigo perde o acesso.</p>
      <Failure error={action.error} />
      <div className="flex flex-wrap gap-3">
        <Button busy={action.busy} onClick={() => void action.run(async () => onDone(await api<AttendanceCustomer>('POST', `/tenant/device-requests/${customer.deviceRequestId}/approve`), 'Cartão liberado no novo celular.'))}>Liberar cartão</Button>
        <Button tone="secondary" onClick={onCancel}>Não liberar</Button>
      </div>
    </div>
  );
}

/** `code` é o que a equipe acabou de ler na tela do cliente. Buscando por telefone, precisa ler o código. */
export function ConfirmCustomer({ customer, code, onDone }: Props & { code: string | null }) {
  const action = useAction();
  const [fixing, setFixing] = useState(false);
  return (
    <form className="grid gap-4 rounded-xl bg-warn-soft p-4" noValidate onSubmit={(e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const phone = f.get('phone');
      void action.run(async () => onDone(await api<AttendanceCustomer>('POST', `/tenant/customers/${customer.id}/confirm`, { customerCode: code ?? f.get('customerCode'), ...(fixing && phone && { phone }) }), 'Cliente confirmado. Ele já pode usar os benefícios.'));
    }}>
      <div>
        <h3>Primeira vez deste cliente</h3>
        <p>Confira com a pessoa se o celular dela é <strong>{phone(customer.phone)}</strong>. Até você confirmar, ela junta benefícios, mas não pode usá-los.</p>
      </div>
      {!code && <TextField label="Código que aparece no cartão do cliente" name="customerCode" autoComplete="off" required error={action.field('customerCode')} />}
      {fixing && <TextField label="Celular correto, com DDD" name="phone" type="tel" inputMode="tel" autoComplete="off" required error={action.field('phone')} />}
      <Failure error={action.error} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" busy={action.busy}>Confirmar cliente</Button>
        {!fixing && <Button tone="secondary" onClick={() => setFixing(true)}>Corrigir o celular</Button>}
      </div>
    </form>
  );
}
