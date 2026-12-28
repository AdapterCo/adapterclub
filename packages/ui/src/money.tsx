'use client';
import { formatCents, formatHundredths, type HistoryItem, parseHundredths, type ValueBalance, type ValueType } from '@club/contracts';
import { type ReactNode, useState } from 'react';
import { formatDate } from './client.ts';
import { TextField } from './index.tsx';

export const formatPoints = (n: number) => `${n.toLocaleString('pt-BR')} ${Math.abs(n) === 1 ? 'ponto' : 'pontos'}`;
export const formatValue = (type: ValueType, n: number) => (type === 'points' ? formatPoints(n) : formatCents(n));

/** "+100 pontos", "-R$ 5,00". Compra e estorno saem sem sinal: são valor pago, não crédito. Nulo quando não há quantidade. */
export function formatMovement({ kind, quantity: n, measure }: HistoryItem): string | null {
  if (n === null) return null;
  const abs = Math.abs(n);
  const text = measure === 'money' ? formatCents(abs) : measure === 'points' ? formatPoints(abs) : `${abs} ${abs === 1 ? 'carimbo' : 'carimbos'}`;
  if (kind === 'purchase' || kind === 'refund') return text;
  return `${n > 0 ? '+' : n < 0 ? '-' : ''}${text}`;
}

/**
 * Valor em reais ou percentual, sempre em centésimos inteiros. Vazio informa nulo e texto inválido informa NaN,
 * para o formulário nunca confundir erro de digitação com "sem limite".
 */
export function HundredthsField({ label, value, onChange, hint, error, placeholder = '0,00', disabled }: {
  label: string; value: number | null; onChange: (value: number | null) => void; hint?: ReactNode; error?: string | undefined; placeholder?: string; disabled?: boolean;
}) {
  const [text, setText] = useState(value === null ? '' : formatHundredths(value));
  const [known, setKnown] = useState(value);
  // Valor trocado por fora (por exemplo, "Usar o máximo").
  if (!Object.is(known, value)) {
    setKnown(value);
    if (!Number.isNaN(value)) setText(value === null ? '' : formatHundredths(value));
  }
  return (
    <TextField
      label={label} hint={hint} placeholder={placeholder} inputMode="decimal" autoComplete="off" value={text} disabled={disabled}
      error={error ?? (Number.isNaN(value) ? 'Use o formato 10,00' : undefined)}
      onChange={(e) => {
        const next = e.target.value.trim() === '' ? null : (parseHundredths(e.target.value) ?? Number.NaN);
        setText(e.target.value);
        setKnown(next);
        onChange(next);
      }}
    />
  );
}

/** O que falta saber sobre um saldo: pendente, reservado, a vencer ou em débito. */
export function BalanceNotes({ balance: b, timezone, className }: { balance: ValueBalance; timezone?: string | undefined; className?: string }) {
  const value = (n: number) => formatValue(b.type, n);
  return (
    <ul className={className}>
      {!b.live && <li>Programa pausado. O saldo continua seu.</li>}
      {b.pending > 0 && <li>{value(b.pending)} a liberar</li>}
      {b.reserved > 0 && <li>{value(b.reserved)} em uso em um atendimento</li>}
      {b.nextExpiry && <li>{value(b.nextExpiry.amount)} {b.type === 'points' && b.nextExpiry.amount !== 1 ? 'vencem' : 'vence'} em {formatDate(b.nextExpiry.at, timezone)}</li>}
      {b.debt > 0 && <li className="font-medium">{value(b.debt)} a compensar por uma compra devolvida. Os próximos créditos cobrem este valor; nada é cobrado em dinheiro.</li>}
    </ul>
  );
}

export function BalanceCard({ balance: b, timezone }: { balance: ValueBalance; timezone?: string }) {
  return (
    <div className="border-b border-line pb-3">
      <p className="font-display text-4xl tabular-nums">{formatValue(b.type, b.available)}</p>
      <p className="mt-1 font-semibold">{b.name}</p>
      <BalanceNotes balance={b} timezone={timezone} className="mt-1 grid gap-0.5 text-sm text-muted" />
    </div>
  );
}
