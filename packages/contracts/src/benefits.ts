/** Pontos, cashback, compras, estornos e cupons. Dinheiro em centavos, percentuais em basis points. */
import { z } from 'zod';
import { cents, formatCents, formatPercent, isoDate, text, type UnitScope, unitScope, uuid } from './primitives.ts';

// ---------- Regras dos programas por valor ----------
const optionalDays = z.number().int().min(1).max(3650).nullable();
const optionalAmount = z.number().int().min(1).max(100_000_000).nullable();
const common = {
  minPurchaseCents: cents,
  maxPerPurchase: optionalAmount,
  maxPerDay: optionalAmount,
  rounding: z.enum(['down', 'nearest']),
  /** Prazo de devolução: o crédito aparece como pendente até vencer. */
  holdDays: z.number().int().min(0).max(365),
  validityDays: optionalDays,
  minMembershipDays: z.number().int().min(0).max(3650),
  minRedeem: z.number().int().min(1, 'Mínimo de 1').max(100_000_000),
  allowStacking: z.boolean(),
  requireCustomerCode: z.boolean(),
  accrualUnits: unitScope,
  redemptionUnits: unitScope,
};
export const pointsRules = z.object({
  ...common,
  points: z.number().int().min(1, 'Mínimo de 1 ponto').max(1000),
  perCents: z.number().int().min(1, 'Informe o valor').max(1_000_000),
  bonusWeekdays: z.array(z.number().int().min(0).max(6)).max(7),
  bonusMultiplier: z.number().int().min(1).max(10),
});
export const cashbackRules = z.object({
  ...common,
  mode: z.enum(['percent', 'fixed']),
  /** Basis points no percentual; centavos no valor fixo. */
  value: z.number().int().min(1, 'Informe o valor').max(1_000_000),
  /** Quanto da compra pode ser pago com cashback. */
  maxUseBps: z.number().int().min(1, 'Mínimo de 0,01%').max(10_000, 'O máximo é 100%'),
  /** Emitir também sobre a parte paga com cashback. */
  earnOnCredit: z.boolean(),
}).refine((r) => r.mode === 'fixed' || r.value <= 10_000, { path: ['value'], message: 'O máximo é 100%' });
export type PointsRules = z.output<typeof pointsRules>;
export type CashbackRules = z.output<typeof cashbackRules>;
export type ValueRules = PointsRules | CashbackRules;
export type ValueType = 'points' | 'cashback';

const DEFAULTS = {
  minPurchaseCents: 0, maxPerPurchase: null, maxPerDay: null, rounding: 'down', holdDays: 0, minMembershipDays: 0,
  allowStacking: false, requireCustomerCode: false, accrualUnits: 'all', redemptionUnits: 'all',
} as const;
export const DEFAULT_POINTS_RULES: PointsRules = { ...DEFAULTS, points: 1, perCents: 100, bonusWeekdays: [], bonusMultiplier: 2, validityDays: 365, minRedeem: 1 };
export const DEFAULT_CASHBACK_RULES: CashbackRules = { ...DEFAULTS, mode: 'percent', value: 500, validityDays: 90, minRedeem: 1, maxUseBps: 10_000, earnOnCredit: false };

const divide = (n: number, d: number, rounding: ValueRules['rounding']) => Math.floor(rounding === 'nearest' ? (2 * n + d) / (2 * d) : n / d);

/** Benefício de uma compra. Só inteiros: o maior produto intermediário cabe com folga em 2^53. */
export function calculateEarning(rules: ValueRules, baseCents: number, weekday: number): number {
  if (baseCents <= 0) return 0;
  const raw = 'points' in rules
    ? divide(baseCents * rules.points * (rules.bonusWeekdays.includes(weekday) ? rules.bonusMultiplier : 1), rules.perCents, rules.rounding)
    : rules.mode === 'fixed' ? rules.value : divide(baseCents * rules.value, 10_000, rules.rounding);
  return rules.maxPerPurchase === null ? raw : Math.min(raw, rules.maxPerPurchase);
}

const WEEKDAYS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const days = (n: number) => `${n} ${n === 1 ? 'dia' : 'dias'}`;
const plural = (n: number) => `${n.toLocaleString('pt-BR')} ${n === 1 ? 'ponto' : 'pontos'}`;

export function summarizeValueRules(rules: ValueRules): string[] {
  const points = 'points' in rules;
  const amount = points ? plural : formatCents;
  return [
    points ? `Ganhe ${plural(rules.points)} a cada ${formatCents(rules.perCents)} em compras.`
      : rules.mode === 'fixed' ? `Ganhe ${formatCents(rules.value)} de crédito por compra.` : `Ganhe ${formatPercent(rules.value)} do valor da compra em crédito.`,
    ...(points && rules.bonusWeekdays.length && rules.bonusMultiplier > 1
      ? [`Pontos multiplicados por ${rules.bonusMultiplier}: ${[...rules.bonusWeekdays].sort().map((d) => WEEKDAYS[d]).join(', ')}.`] : []),
    ...(rules.minPurchaseCents ? [`Válido em compras a partir de ${formatCents(rules.minPurchaseCents)}.`] : []),
    ...(rules.maxPerPurchase ? [`Limite de ${amount(rules.maxPerPurchase)} por compra.`] : []),
    ...(rules.maxPerDay ? [`Limite de ${amount(rules.maxPerDay)} por dia.`] : []),
    ...(rules.minMembershipDays ? [`Válido para clientes cadastrados há pelo menos ${days(rules.minMembershipDays)}.`] : []),
    ...(rules.holdDays ? [`Liberado ${days(rules.holdDays)} depois da compra.`] : []),
    rules.validityDays ? `${points ? 'Os pontos vencem' : 'O crédito vence'} ${days(rules.validityDays)} depois de liberado${points ? 's' : ''}.` : points ? 'Os pontos não vencem.' : 'O crédito não vence.',
    ...(rules.minRedeem > 1 ? [`Uso a partir de ${amount(rules.minRedeem)}.`] : []),
    ...(points ? ['Troque por recompensas do catálogo.'] : [
      rules.maxUseBps === 10_000 ? 'O crédito pode pagar até a compra inteira.' : `O crédito pode pagar até ${formatPercent(rules.maxUseBps)} da compra.`,
      'Vale só neste estabelecimento e não pode ser sacado.',
    ]),
    ...(rules.requireCustomerCode ? ['Para usar, mostre o código do seu cartão no atendimento.'] : []),
  ];
}

// ---------- Compras ----------
// ---------- Serviços e produtos ----------
export const catalogItemInput = z.object({ kind: z.enum(['service', 'product']), name: text(80, 2), priceCents: cents, eligible: z.boolean().default(true) });
export const catalogItemStatus = z.object({ status: z.enum(['active', 'inactive']) });
export type CatalogItem = { id: string; kind: 'service' | 'product'; name: string; priceCents: number; eligible: boolean; status: 'active' | 'inactive' };

/** Com `catalogItemId`, o nome e a elegibilidade vêm do cadastro; o preço pode mudar na hora. */
const purchaseItem = z.object({
  catalogItemId: uuid.optional(),
  reference: text(80).optional(), name: text(120, 1), quantity: z.number().int().min(1).max(10_000), unitCents: cents, eligible: z.boolean().default(true),
});
export const purchaseCreate = z.object({
  customerId: uuid,
  unitId: uuid,
  /** Valor total e, se houver, a parte que não gera nem usa benefícios. Dispensados quando há itens. */
  grossCents: cents.optional(),
  ineligibleCents: cents.default(0),
  items: z.array(purchaseItem).min(1).max(200).optional(),
  couponCode: z.string().trim().max(40).optional(),
  cashback: z.object({ programId: uuid, amountCents: cents.min(1, 'Informe o valor') }).optional(),
  registerVisit: z.boolean().default(false),
}).superRefine((p, ctx) => {
  if ((p.grossCents === undefined) === (p.items === undefined)) ctx.addIssue({ code: 'custom', path: ['grossCents'], message: 'Informe o valor da compra' });
  if (p.items && p.items.reduce((n, i) => n + i.quantity * i.unitCents, 0) > 100_000_000) ctx.addIssue({ code: 'custom', path: ['items'], message: 'Valor acima do limite' });
  if (p.items && p.ineligibleCents) ctx.addIssue({ code: 'custom', path: ['ineligibleCents'], message: 'Marque a elegibilidade em cada item' });
  if (p.grossCents !== undefined && p.ineligibleCents > p.grossCents) ctx.addIssue({ code: 'custom', path: ['ineligibleCents'], message: 'Não pode passar do valor da compra' });
  if (p.items?.every((i) => i.unitCents === 0) && !p.couponCode) ctx.addIssue({ code: 'custom', path: ['items'], message: 'O total precisa ser maior que zero' });
  if (p.grossCents === 0 && !p.couponCode) ctx.addIssue({ code: 'custom', path: ['grossCents'], message: 'Informe um valor maior que zero' });
});
export const purchaseConfirm = z.object({ customerCode: z.string().trim().max(40).optional() });
export const refundCreate = z.object({
  /** Sem valor, estorna tudo o que resta. */
  amountCents: cents.min(1, 'Informe o valor').optional(),
  reason: text(300, 3),
  externalId: text(100, 1).optional(),
});
export const purchaseQuery = z.object({
  cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(50).default(20), customerId: uuid.optional(),
});

export const exchangeCreate = z.object({ customerId: uuid, rewardId: uuid, unitId: uuid });

// ---------- Cupons ----------
const couponCode = z.string().trim().toUpperCase().transform((v) => v.replace(/[\s-]/g, '')).pipe(z.string().regex(/^[A-Z0-9]{4,20}$/, 'Use de 4 a 20 letras e números'));
export const normalizeCoupon = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '');
export const couponRules = z.object({
  kind: z.enum(['discount_fixed', 'discount_percent', 'product', 'service', 'benefit']),
  /** Centavos ou basis points nos descontos. */
  value: z.number().int().positive('Informe o valor').max(100_000_000).nullable(),
  /** O que entregar quando não é desconto. */
  item: text(120),
  terms: text(1000),
  maxDiscountCents: optionalAmount,
  minPurchaseCents: cents,
  maxPerCustomer: z.number().int().min(1).max(1000).nullable(),
  units: unitScope,
  allowCashback: z.boolean(),
  earnsBenefits: z.boolean(),
  showInPortal: z.boolean(),
  /** Só clientes que atendem ao segmento na hora do uso. */
  segmentId: uuid.nullable().default(null),
}).superRefine((r, ctx) => {
  const discount = r.kind.startsWith('discount');
  if (discount && !r.value) ctx.addIssue({ code: 'custom', path: ['value'], message: 'Informe o valor do desconto' });
  if (!discount && r.value) ctx.addIssue({ code: 'custom', path: ['value'], message: 'Só descontos têm valor' });
  if (r.kind === 'discount_percent' && (r.value ?? 0) > 10_000) ctx.addIssue({ code: 'custom', path: ['value'], message: 'O máximo é 100%' });
  if (!discount && r.item.length < 2) ctx.addIssue({ code: 'custom', path: ['item'], message: 'Informe o que o cliente recebe' });
});
export type CouponRules = z.output<typeof couponRules>;
export const DEFAULT_COUPON_RULES: CouponRules = {
  kind: 'discount_percent', value: 1000, item: '', terms: '', maxDiscountCents: null, minPurchaseCents: 0, maxPerCustomer: 1, units: 'all',
  allowCashback: false, earnsBenefits: true, showInPortal: true, segmentId: null,
};
const couponFields = {
  name: text(80, 2), rules: couponRules, startsOn: isoDate.nullable(), endsOn: isoDate.nullable(), maxUses: z.number().int().min(1).max(1_000_000).nullable(),
};
const window = (c: { startsOn: string | null; endsOn: string | null }) => !c.startsOn || !c.endsOn || c.startsOn <= c.endsOn;
const windowMessage = { path: ['endsOn'], message: 'O fim deve ser depois do início' };
export const couponCreate = z.object({ ...couponFields, mode: z.enum(['public', 'individual']), code: couponCode.optional() })
  .refine(window, windowMessage)
  .refine((c) => (c.mode === 'public') === Boolean(c.code), { path: ['code'], message: 'Informe o código da campanha pública' });
export const couponUpdate = z.object(couponFields).refine(window, windowMessage);
export const couponStatus = z.object({ status: z.enum(['active', 'paused', 'ended']) });
export const couponIssue = z.object({ quantity: z.number().int().min(1).max(500).default(1), customerId: uuid.optional() })
  .refine((c) => !c.customerId || c.quantity === 1, { path: ['quantity'], message: 'Gere um código por cliente' });

/** Desconto sobre o valor elegível, nunca maior que ele. */
export function calculateDiscount(rules: CouponRules, eligibleCents: number): number {
  if (!rules.value) return 0;
  const raw = rules.kind === 'discount_percent' ? Math.floor((eligibleCents * rules.value) / 10_000) : rules.value;
  return Math.min(raw, rules.maxDiscountCents ?? raw, eligibleCents);
}

export function describeCoupon(r: CouponRules): string {
  if (r.kind === 'discount_percent') return `${formatPercent(r.value ?? 0)} de desconto`;
  return r.kind === 'discount_fixed' ? `${formatCents(r.value ?? 0)} de desconto` : r.item;
}
export function summarizeCoupon(r: CouponRules): string[] {
  return [
    ...(r.maxDiscountCents ? [`Desconto máximo de ${formatCents(r.maxDiscountCents)}.`] : []),
    ...(r.minPurchaseCents ? [`Compra mínima de ${formatCents(r.minPurchaseCents)}.`] : []),
    ...(r.maxPerCustomer ? [r.maxPerCustomer === 1 ? 'Um uso por cliente.' : `Até ${r.maxPerCustomer} usos por cliente.`] : []),
    r.allowCashback ? 'Pode ser usado junto com cashback.' : 'Não pode ser usado junto com cashback.',
    ...(r.segmentId ? ['Exclusivo para um grupo de clientes.'] : []),
    ...(r.earnsBenefits ? [] : ['A compra com este cupom não gera pontos nem cashback.']),
  ];
}

/** Parte acumulada devolvida de `amount` quando `done` de `total` foi estornado. Estorno total devolve tudo. */
export const refundedShare = (amount: number, done: number, total: number) =>
  done >= total ? amount : Number((BigInt(amount) * BigInt(done)) / BigInt(total));

// ---------- Respostas ----------
export type ValueProgram = { id: string; type: ValueType; name: string; summary: string[] };
export type ValueBalance = ValueProgram & {
  live: boolean; available: number; pending: number; reserved: number; debt: number;
  nextExpiry: { amount: number; at: string } | null; minRedeem: number; maxUseBps: number | null; requiresCode: boolean; redemptionUnits: UnitScope;
};
export type CatalogReward = {
  id: string; name: string; description: string; terms: string; imageUrl: string | null; pointsProgramId: string; pointsCost: number;
  soldOut: boolean; limitReached: boolean; availableUntil: string | null; units: UnitScope;
};
export type Earning = { programId: string; type: ValueType; name: string; amount: number; pendingUntil: string | null; skipped: string | null };
export type PurchaseStatus = 'open' | 'confirmed' | 'partially_refunded' | 'refunded' | 'cancelled' | 'expired';
export type PurchaseView = {
  id: string; status: PurchaseStatus; customer: { id: string; name: string }; unit: { id: string; name: string };
  grossCents: number; eligibleCents: number; discountCents: number; creditCents: number; netCents: number; refundedCents: number; refundableCents: number;
  coupon: { name: string; code: string; description: string } | null; registerVisit: boolean; requiresCode: boolean;
  createdAt: string; confirmedAt: string | null; expiresAt: string;
  items: { name: string; quantity: number; unitCents: number; eligible: boolean }[];
  /** Previsão enquanto aberta; valores emitidos depois de confirmada. */
  earnings: Earning[];
  refunds: { id: string; amountCents: number; creditCents: number; cashCents: number; reason: string; at: string }[];
};
export type PurchaseConfirmed = {
  purchase: PurchaseView;
  stamps: { programId: string; name: string; stamps: number; progress: number; target: number; rewardsEarned: number; skipped: string | null }[];
};
export type RefundResult = {
  refundId: string; amountCents: number; cashCents: number; creditCents: number;
  reversed: { programId: string; type: ValueType; name: string; amount: number; debt: number }[];
  /** Carimbos da visita que já completaram um cartão e não foram desfeitos. */
  stampsKept: number; stampsReversed: number; purchase: PurchaseView;
};
export type Coupon = {
  id: string; name: string; mode: 'public' | 'individual'; status: 'draft' | 'active' | 'paused' | 'ended' | 'expired' | 'scheduled'; version: number;
  code: string | null; rules: CouponRules; description: string; summary: string[]; startsOn: string | null; endsOn: string | null;
  maxUses: number | null; uses: number; confirmed: number; discountCents: number; codes: number;
};
export type CouponCode = { id: string; code: string; status: string; used: boolean; customer: { id: string; name: string } | null; createdAt: string };
export type CustomerCoupon = { id: string; name: string; code: string; description: string; terms: string; summary: string[]; endsOn: string | null };
export type BenefitsReport = {
  coupons: { reserved: number; confirmed: number; discountCents: number };
  programs: {
    programId: string; type: ValueType | 'stamp'; name: string;
    issued: number; bonus: number; adjusted: number; redeemed: number; expired: number; reversed: number; restored: number;
    balance: { available: number; pending: number; reserved: number; overdue: number; debt: number };
    /** Conciliação entre extrato, saldo e lotes. */
    accounts: number; divergent: number;
  }[];
};
