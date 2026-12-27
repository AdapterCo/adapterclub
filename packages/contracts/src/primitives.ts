import { z } from 'zod';

export const text = (max: number, min = 0) =>
  z.string().trim().min(min, min > 1 ? `Use pelo menos ${min} caracteres` : 'Preencha este campo').max(max, `Use até ${max} caracteres`);
export const uuid = z.uuid('Identificador inválido');
export const isoDate = z.iso.date('Data inválida');
/** Centavos inteiros, até R$ 1 milhão por operação. */
export const cents = z.number({ error: 'Informe o valor' }).int('Informe o valor em centavos inteiros').min(0, 'O valor não pode ser negativo').max(100_000_000, 'Valor acima do limite');
export const unitScope = z.union([z.literal('all'), z.array(uuid).min(1, 'Escolha ao menos uma unidade').max(200)]);
export type UnitScope = z.output<typeof unitScope>;
export const inScope = (scope: UnitScope, unitId: string) => scope === 'all' || scope.includes(unitId);

/** Centavos ou centésimos de ponto percentual para "1.234,56", sem ponto flutuante. */
export const formatHundredths = (value: number) => {
  const digits = String(Math.abs(value)).padStart(3, '0');
  return `${value < 0 ? '-' : ''}${digits.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, '.')},${digits.slice(-2)}`;
};
export const formatCents = (value: number) => `R$ ${formatHundredths(value)}`;
export const formatPercent = (bps: number) => `${formatHundredths(bps).replace(/,?0+$/, '')}%`;
/** "12,34" ou "1.234,5" para centésimos inteiros. */
export function parseHundredths(input: string): number | null {
  const match = /^(\d{1,3}(?:\.\d{3})+|\d{1,7})(?:,(\d{1,2}))?$/.exec(input.trim().replace(/^R\$\s*/, '').replace(/^(\d+)\.(\d{1,2})$/, '$1,$2'));
  return match ? Number(match[1]!.replaceAll('.', '')) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : null;
}
