/** CRM, segmentos, indicações, exportações e relatórios operacionais. */
import { z } from 'zod';
import { cents, formatCents, isoDate, text, unitScope, uuid } from './primitives.ts';

// ---------- Segmentos ----------
const compare = z.enum(['gte', 'lte']);
const count = z.number({ error: 'Informe um número' }).int('Use um número inteiro').min(0, 'Não pode ser negativo').max(100_000, 'Valor acima do limite');
/** Nulo: desde o início. */
const withinDays = z.number().int().min(1, 'Mínimo de 1 dia').max(3650).nullable();

/**
 * Condições permitidas. Campo, operador e tipo são fechados: o servidor compila cada uma em SQL parametrizado
 * e nada do que o usuário envia vira texto de consulta.
 */
export const segmentCondition = z.discriminatedUnion('field', [
  z.object({ field: z.literal('daysSinceActivity'), op: compare, value: count }),
  z.object({ field: z.literal('frequency'), op: compare, value: count, withinDays }),
  z.object({ field: z.literal('spentCents'), op: compare, value: cents, withinDays }),
  z.object({ field: z.literal('averageTicketCents'), op: compare, value: cents, withinDays }),
  z.object({ field: z.literal('membershipDays'), op: compare, value: count }),
  z.object({ field: z.literal('birthdayInDays'), op: z.literal('lte'), value: count.max(365, 'Use até 365 dias') }),
  z.object({ field: z.literal('stampsToReward'), op: z.literal('lte'), value: count.max(50, 'Use até 50 carimbos'), programId: uuid }),
  z.object({ field: z.literal('balance'), op: compare, value: count.max(100_000_000), programId: uuid }),
  z.object({ field: z.literal('unit'), op: z.enum(['in', 'notIn']), value: z.array(uuid).min(1, 'Escolha ao menos uma unidade').max(50) }),
  z.object({ field: z.literal('tag'), op: z.enum(['in', 'notIn']), value: z.array(uuid).min(1, 'Escolha ao menos uma etiqueta').max(50) }),
  z.object({ field: z.literal('status'), op: z.literal('is'), value: z.enum(['active', 'inactive']) }),
  z.object({ field: z.literal('marketing'), op: z.literal('is'), value: z.boolean() }),
]);
export type SegmentCondition = z.output<typeof segmentCondition>;

const match = z.enum(['all', 'any']);
export const segmentFilter = z.object({
  match,
  groups: z.array(z.object({ match, conditions: z.array(segmentCondition).min(1, 'Inclua ao menos uma condição').max(10) })).min(1, 'Inclua ao menos uma condição').max(5),
});
export type SegmentFilter = z.output<typeof segmentFilter>;
export const segmentInput = z.object({ name: text(60, 2), description: text(200).default(''), filter: segmentFilter });
export const segmentStatus = z.object({ status: z.enum(['active', 'inactive']) });
export const segmentDraft = z.object({ filter: segmentFilter });

const all = (...conditions: SegmentCondition[]): SegmentFilter => ({ match: 'all', groups: [{ match: 'all', conditions }] });
/** Pontos de partida. O comerciante ajusta os números ao seu negócio antes de salvar. */
export const SEGMENT_TEMPLATES: { name: string; description: string; filter: SegmentFilter }[] = [
  { name: 'Novos', description: 'Entraram há pouco tempo.', filter: all({ field: 'membershipDays', op: 'lte', value: 30 }) },
  { name: 'Recorrentes', description: 'Voltaram no período recente.', filter: all({ field: 'frequency', op: 'gte', value: 2, withinDays: 60 }) },
  { name: 'Em risco', description: 'Já eram frequentes e pararam de vir.', filter: all({ field: 'frequency', op: 'gte', value: 2, withinDays: null }, { field: 'daysSinceActivity', op: 'gte', value: 45 }, { field: 'daysSinceActivity', op: 'lte', value: 89 }) },
  { name: 'Inativos', description: 'Sem visita nem compra há muito tempo.', filter: all({ field: 'daysSinceActivity', op: 'gte', value: 90 }) },
  { name: 'VIP', description: 'Os que mais gastam.', filter: all({ field: 'spentCents', op: 'gte', value: 50_000, withinDays: 365 }) },
];

export type SegmentSample = { id: string; name: string; phone: string; lastActivityAt: string | null };
export type SegmentPreview = { count: number; total: number; sample: SegmentSample[] };
export type Segment = z.output<typeof segmentInput> & { id: string; status: string; updatedAt: string };

// ---------- Etiquetas, notas e revisão ----------
/** Regra de etiqueta não pode citar outra etiqueta: evita dependência circular. */
export const tagInput = z.object({ name: text(40, 2), rule: segmentFilter.nullable().default(null) }).refine(
  (t) => !t.rule?.groups.some((g) => g.conditions.some((c) => c.field === 'tag')), { path: ['rule'], message: 'Uma etiqueta automática não pode depender de outra etiqueta' });
export const tagStatus = z.object({ status: z.enum(['active', 'inactive']) });
export const tagAssign = z.object({ tagId: uuid, assigned: z.boolean() });
export const noteCreate = z.object({ body: text(1000, 1) });
export type Tag = { id: string; name: string; rule: SegmentFilter | null; status: string; customers: number };
export type TagRef = { id: string; name: string; automatic: boolean };
export type CustomerNote = { id: string; body: string; author: string; createdAt: string };

export const PRIVACY_REMOVED = 'Cliente removido';
export const anonymizeCustomer = z.object({ confirm: z.literal('EXCLUIR', 'Digite EXCLUIR para confirmar'), reason: text(300, 3) });
export const privacyQuery = z.object({ status: z.enum(['open', 'done', 'rejected']).default('open') });
export const privacyAnswer = z.object({ status: z.enum(['done', 'rejected']), response: text(1000, 3) });
export type PrivacyRequestItem = {
  id: string; type: 'access' | 'correction' | 'deletion'; details: string; status: string; response: string; customer: { id: string; name: string };
  createdAt: string; closedAt: string | null;
};
export type OwnPrivacyRequest = Pick<PrivacyRequestItem, 'id' | 'type' | 'status' | 'response' | 'createdAt'>;

export const ALERT_KINDS = ['frequent_visits', 'manual_accrual', 'bulk_adjustments', 'repeated_redemptions', 'self_referral', 'referral_burst', 'device_change'] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];
export const alertQuery = z.object({ status: z.enum(['open', 'confirmed', 'dismissed']).default('open') });
export const alertResolve = z.object({ status: z.enum(['confirmed', 'dismissed']), note: text(300, 3) });
export type ReviewAlert = {
  id: string; kind: AlertKind; status: string; customer: { id: string; name: string } | null; staff: string | null; data: Record<string, unknown>; note: string;
  createdAt: string; resolvedAt: string | null;
};

// ---------- Indicações ----------
const quantity = z.number({ error: 'Informe a quantidade' }).int('Use um número inteiro').min(1, 'Mínimo de 1').max(100_000_000);
export const referralBenefit = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('stamps'), programId: uuid, amount: quantity.max(50, 'Até 50 carimbos') }),
  z.object({ kind: z.literal('points'), programId: uuid, amount: quantity }),
  z.object({ kind: z.literal('cashback'), programId: uuid, amount: quantity }),
  z.object({ kind: z.literal('coupon'), campaignId: uuid }),
  z.object({ kind: z.literal('reward'), rewardId: uuid, validityDays: z.number().int().min(1).max(3650).nullable() }),
]);
export type ReferralBenefit = z.output<typeof referralBenefit>;
export const referralRules = z.object({
  /** O que confirma a indicação. Abrir o link ou se cadastrar nunca basta. */
  event: z.enum(['any', 'purchase', 'visit']),
  minPurchaseCents: cents,
  units: unitScope,
  /** Prazo entre abrir o link e se cadastrar. */
  windowDays: z.number().int().min(1, 'Mínimo de 1 dia').max(365),
  /** Prazo entre o cadastro e a primeira compra ou visita. */
  qualifyDays: z.number().int().min(1, 'Mínimo de 1 dia').max(365).nullable(),
  /** Espera depois da compra ou visita, para cobrir devoluções. */
  holdDays: z.number().int().min(0).max(90),
  maxPerMonth: z.number().int().min(1).max(1000).nullable(),
  referrer: referralBenefit,
  referred: referralBenefit,
  terms: text(1000),
}).superRefine((r, ctx) => {
  if (r.referrer.kind === 'none' && r.referred.kind === 'none') ctx.addIssue({ code: 'custom', path: ['referrer'], message: 'Escolha um benefício para quem indica ou para quem é indicado' });
  if (r.event !== 'purchase' && r.minPurchaseCents) ctx.addIssue({ code: 'custom', path: ['minPurchaseCents'], message: 'O valor mínimo só vale quando a indicação exige compra' });
});
export type ReferralRules = z.output<typeof referralRules>;
export const referralActive = z.object({ active: z.boolean() });
export type ReferralLabels = { referrer: string | null; referred: string | null };
export const DEFAULT_REFERRAL_RULES: ReferralRules = {
  event: 'any', minPurchaseCents: 0, units: 'all', windowDays: 30, qualifyDays: 60, holdDays: 0, maxPerMonth: 10, referrer: { kind: 'none' }, referred: { kind: 'none' }, terms: '',
};

const days = (n: number) => `${n} ${n === 1 ? 'dia' : 'dias'}`;
/** Mesmo texto no painel e no cartão. */
export function summarizeReferral(r: ReferralRules, labels: ReferralLabels): string[] {
  const event = r.event === 'visit' ? 'visita confirmada' : r.event === 'purchase' ? `compra${r.minPurchaseCents ? ` a partir de ${formatCents(r.minPurchaseCents)}` : ''}` : 'visita ou compra confirmada';
  return [
    ...(labels.referrer ? [`Quem indica ganha: ${labels.referrer}.`] : []),
    ...(labels.referred ? [`Quem é indicado ganha: ${labels.referred}.`] : []),
    `Vale na primeira ${event} de quem foi indicado${r.units === 'all' ? '' : ', nas unidades participantes'}.`,
    `O cadastro deve ser feito em até ${days(r.windowDays)} depois de abrir o link.`,
    ...(r.qualifyDays ? [`A primeira ${r.event === 'purchase' ? 'compra' : r.event === 'visit' ? 'visita' : 'visita ou compra'} deve acontecer em até ${days(r.qualifyDays)} depois do cadastro.`] : []),
    ...(r.holdDays ? [`O benefício é liberado ${days(r.holdDays)} depois.`] : []),
    ...(r.maxPerMonth && labels.referrer ? [`Quem indica recebe por até ${r.maxPerMonth} ${r.maxPerMonth === 1 ? 'indicação' : 'indicações'} por mês.`] : []),
    'Vale só para quem ainda não participa do clube.',
  ];
}

export type ReferralStatus = 'captured' | 'associated' | 'pending' | 'qualified' | 'rewarded' | 'rejected' | 'reversed';
export const referralQuery = z.object({
  cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(25),
  status: z.enum(['captured', 'associated', 'pending', 'qualified', 'rewarded', 'rejected', 'reversed']).optional(), customerId: uuid.optional(),
});
/** Motivos gravados pelo sistema. Rejeição e reversão manuais guardam o texto da equipe. */
export const REFERRAL_REASON: Record<string, string> = {
  window_expired: 'Cadastro fora do prazo do link', qualification_expired: 'Sem visita ou compra dentro do prazo', self_referral: 'Os dados indicam a mesma pessoa', repeated_account: 'A pessoa já participou do clube',
  referrer_inactive: 'Quem indicou está inativo', refunded: 'A compra que qualificou foi estornada', visit_cancelled: 'A visita que qualificou foi cancelada', customer_removed: 'Cadastro removido', monthly_limit: 'Limite mensal de quem indica', customer_inactive: 'Cliente inativo',
  program_unavailable: 'Programa pausado', program_completed: 'O cartão já foi completado e não se repete', coupon_unavailable: 'Campanha de cupom fora do ar', reward_unavailable: 'Recompensa inativa ou sem estoque', already_used: 'O benefício já tinha sido usado',
};
export const referralReason = z.object({ reason: text(300, 3) });
export const referralRelink = z.object({ referrerId: uuid, reason: text(300, 3) });
export type ReferralRewardView = { beneficiary: 'referrer' | 'referred'; label: string; status: 'issued' | 'skipped' | 'reversed' | 'kept'; reason: string | null };
export type ReferralItem = {
  id: string; status: ReferralStatus; reason: string | null; referrer: { id: string; name: string }; referred: { id: string; name: string } | null;
  createdAt: string; associatedAt: string | null; pendingUntil: string | null; qualifiedAt: string | null; qualifyingType: string | null; rewards: ReferralRewardView[];
};
export type ReferralProgram = { version: number; active: boolean; rules: ReferralRules; labels: ReferralLabels; summary: string[] };
/** Seção de indicação no cartão. */
export type CardReferral = { url: string; summary: string[]; terms: string; joined: number; rewarded: number };
export type PublicReferral = { summary: string[]; terms: string };

// ---------- Exportações e relatórios ----------
export const EXPORT_LIMIT = 10_000;
export const exportCreate = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('customers'), segmentId: uuid.nullable().default(null) }),
  z.object({ kind: z.literal('purchases'), from: isoDate, to: isoDate }),
  z.object({ kind: z.literal('referrals'), from: isoDate, to: isoDate }),
]).refine((e) => e.kind === 'customers' || (e.from <= e.to && Date.parse(e.to) - Date.parse(e.from) <= 366 * 86_400_000), { path: ['to'], message: 'Escolha um período de até 366 dias' });
export type ExportParams = z.output<typeof exportCreate>;
export type ExportJob = { id: string; kind: ExportParams['kind']; status: 'pending' | 'running' | 'ready' | 'failed' | 'expired'; rows: number | null; error: string | null; createdAt: string; expiresAt: string | null };

export const retentionQuery = z.object({ months: z.coerce.number().int().min(2).max(12).default(6), unitId: uuid.optional() });
export type RetentionReport = {
  /** Coorte: clientes pelo mês da primeira visita ou compra. `active[n]`: quantos voltaram no n-ésimo mês seguinte. Nulo: mês futuro. */
  cohorts: { month: string; size: number; active: (number | null)[] }[];
  /** Mês corrente, ainda incompleto. */
  currentMonth: string;
};
export type PerformanceNumbers = {
  activeCustomers: number; activities: number; recurringCustomers: number; purchases: number; salesCents: number; refundsCents: number;
  /** Direitos concedidos no período e quantos deles já foram resgatados. Nulos por unidade: a conquista não pertence a uma. */
  grants: number | null; grantsRedeemed: number | null;
  /** Mediana de dias desde a última atividade, entre os clientes ativos do período. */
  medianRecencyDays: number | null;
};
export type PerformanceReport = {
  current: PerformanceNumbers; previous: PerformanceNumbers;
  units: { id: string; name: string; activeCustomers: number; visits: number; purchases: number; salesCents: number; refundsCents: number; redemptions: number }[];
  /** De onde veio cada venda: equipe no balcão ou uma integração. */
  origins: { name: string | null; purchases: number; salesCents: number; refundsCents: number }[];
};
/** Valores de tabela dos itens, antes de cupom e cashback. Compras estornadas por inteiro ficam fora. */
export type ItemsReport = {
  items: { name: string; kind: 'service' | 'product' | null; quantity: number; purchases: number; customers: number; grossCents: number }[];
  /** Compras em que só o valor foi informado. */
  unitemized: { purchases: number; grossCents: number };
  /** Compras com itens e devolução parcial: o estorno não diz qual item voltou. */
  partialRefunds: number;
};
export type ReferralReport = {
  /** Links abertos no período e o que aconteceu com eles até agora. */
  opened: number; associated: number; qualified: number; rewarded: number; rejected: number; reversed: number;
  /** Custo dos benefícios concedidos no período, já sem os revertidos. Cada medida é separada. */
  cost: { stamps: number; points: number; cashbackCents: number; couponDiscountCents: number; coupons: number; rewards: number };
  top: { id: string; name: string; rewarded: number }[];
};

/** Recência, frequência e valor. Compras estornadas por inteiro não contam. */
export type CustomerMetrics = {
  daysSinceActivity: number | null; activities: number; activitiesLastYear: number; visits: number; purchases: number; spentCents: number; spentLastYearCents: number; averageTicketCents: number | null;
};
