'use client';
import { formatCents, type Page, type PurchaseStatus, type PurchaseView, type RefundResult } from '@club/contracts';
import { Badge, Button, Dialog, Failure, Loading, Notice, TextField } from '@club/ui';
import { api, formatDateTime, useAction, useApi, useIdempotencyKey } from '@club/ui/client';
import { formatValue, HundredthsField } from '@club/ui/money';
import { useState } from 'react';
import { useSession } from '@/lib/session';

const STATUS: Record<PurchaseStatus, { label: string; tone: 'neutral' | 'ok' | 'warn' }> = {
  open: { label: 'Em atendimento', tone: 'warn' }, confirmed: { label: 'Confirmada', tone: 'ok' }, partially_refunded: { label: 'Estorno parcial', tone: 'warn' },
  refunded: { label: 'Estornada', tone: 'neutral' }, cancelled: { label: 'Cancelada', tone: 'neutral' }, expired: { label: 'Não concluída', tone: 'neutral' },
};

function Refund({ purchase: p, onDone }: { purchase: PurchaseView; onDone: (r: RefundResult) => void }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState<number | null>(p.refundableCents);
  const [reason, setReason] = useState('');
  const action = useAction();
  const keys = useIdempotencyKey();
  return (
    <>
      <Button tone="danger" onClick={() => { setAmount(p.refundableCents); setOpen(true); }}>Estornar</Button>
      <Dialog title="Estornar compra" open={open} onClose={() => setOpen(false)}>
        <form className="grid gap-4" noValidate onSubmit={(e) => {
          e.preventDefault();
          const body = { reason, ...(amount !== p.refundableCents && { amountCents: amount }) };
          void action.run(async () => {
            const result = await api<RefundResult>('POST', `/tenant/purchases/${p.id}/refunds`, body, keys.keyFor(JSON.stringify(body)));
            keys.done();
            setOpen(false);
            onDone(result);
          });
        }}>
          <p>Os pontos e o cashback desta compra são revertidos na mesma proporção. O que o cliente já usou fica a compensar com créditos futuros.</p>
          {p.refundableCents > 0 && <HundredthsField label="Valor a estornar, em reais" value={amount} onChange={setAmount} error={action.field('amountCents')} hint={`Até ${formatCents(p.refundableCents)}${p.creditCents ? ', incluindo a parte paga com cashback' : ''}`} />}
          <TextField label="Motivo" value={reason} onChange={(e) => setReason(e.target.value)} error={action.field('reason')} />
          <Notice tone="warn">Devolva o dinheiro pelo seu meio de pagamento. O Adapter Club só registra o estorno, e ele não pode ser desfeito.</Notice>
          <Failure error={action.error} />
          <div className="flex flex-wrap justify-end gap-3">
            <Button tone="secondary" disabled={action.busy} onClick={() => setOpen(false)}>Voltar</Button>
            <Button type="submit" busy={action.busy} disabled={amount === null || Number.isNaN(amount)}>Confirmar estorno</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

function Result({ r }: { r: RefundResult }) {
  return (
    <Notice tone="ok">
      Estorno registrado. Devolva {formatCents(r.cashCents)} ao cliente.{r.creditCents > 0 && ` ${formatCents(r.creditCents)} voltaram como cashback.`}
      {r.reversed.map((x) => <span key={x.programId} className="block">{x.name}: {formatValue(x.type, x.amount)} revertidos{x.debt > 0 && `, sendo ${formatValue(x.type, x.debt)} a compensar`}</span>)}
      {r.stampsReversed > 0 && <span className="block">Carimbos retirados: {r.stampsReversed}</span>}
      {r.stampsKept > 0 && <span className="block">A visita completou um cartão. O carimbo e a recompensa foram mantidos.</span>}
    </Notice>
  );
}

export function Purchases({ customerId, onChange }: { customerId: string; onChange: () => void }) {
  const { active, can } = useSession();
  const { data, error, reload } = useApi<Page<PurchaseView>>(`/tenant/purchases?customerId=${customerId}`);
  const [more, setMore] = useState<{ items: PurchaseView[]; next: string | null } | null>(null);
  const [result, setResult] = useState<RefundResult | null>(null);
  const action = useAction();
  if (error) return <Failure error={error} retry={reload} />;
  if (!data) return <Loading />;
  const items = [...data.items, ...(more?.items ?? [])];
  const cursor = more ? more.next : data.nextCursor;
  return (
    <div className="grid gap-3">
      <div aria-live="polite">{result && <Result r={result} />}</div>
      {!items.length && <p className="text-muted">Nenhuma compra registrada.</p>}
      <ul>
        {items.map((p) => (
          <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-3">
            <div>
              <strong>{formatCents(p.netCents)}</strong> <Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge>
              <span className="block text-sm text-muted">{p.unit.name}, {formatDateTime(p.confirmedAt ?? p.createdAt, active.timezone)}</span>
              {p.items.length > 0 && <span className="block">{p.items.map((i) => `${i.quantity > 1 ? `${i.quantity} x ` : ''}${i.name}`).join(', ')}</span>}
              {(p.discountCents > 0 || p.creditCents > 0) && <span className="block text-sm text-muted">De {formatCents(p.grossCents)}{p.discountCents > 0 && `, cupom ${formatCents(p.discountCents)}`}{p.creditCents > 0 && `, cashback ${formatCents(p.creditCents)}`}</span>}
              {p.refundedCents > 0 && <span className="block text-sm text-muted">Estornado: {formatCents(p.refundedCents)}</span>}
            </div>
            {can('loyalty.adjust') && (p.status === 'confirmed' || p.status === 'partially_refunded') && (
              <Refund key={p.refundableCents} purchase={p} onDone={(r) => { setResult(r); setMore(null); reload(); onChange(); }} />
            )}
          </li>
        ))}
      </ul>
      <Failure error={action.error} />
      {cursor && <Button tone="secondary" className="justify-self-start" busy={action.busy} onClick={() => void action.run(async () => {
        const page = await api<Page<PurchaseView>>('GET', `/tenant/purchases?customerId=${customerId}&cursor=${cursor}`);
        setMore({ items: [...(more?.items ?? []), ...page.items], next: page.nextCursor });
      })}>Mostrar mais</Button>}
    </div>
  );
}
