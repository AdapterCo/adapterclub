// Primeiro: vale para os schemas criados a seguir.
import './browser.ts';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { z } from 'zod';
import {
  type CashbackRules, cashbackRules, type CatalogReward, type CustomerCoupon, type PointsRules, pointsRules, type ValueBalance, type ValueProgram,
} from './benefits.ts';
import type { Feature } from './saas.ts';
import type { CustomerMetrics, PublicReferral, TagRef } from './crm.ts';
import { isoDate, text, unitScope, uuid } from './primitives.ts';

export * from './benefits.ts';
export * from './crm.ts';
export * from './integrations.ts';
export * from './retention.ts';
export * from './saas.ts';
export * from './wallets.ts';
export { formatCents, formatHundredths, formatPercent, inScope, parseHundredths, type UnitScope } from './primitives.ts';

// ---------- Permissões ----------
export const PERMISSIONS = [
  'tenant.manage', 'unit.manage', 'members.manage', 'customer.read', 'customer.manage', 'loyalty.issue',
  'loyalty.adjust', 'reward.redeem', 'campaign.manage', 'report.read', 'billing.manage', 'integration.manage', 'audit.read',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLES = ['owner', 'manager', 'attendant', 'marketing', 'analyst'] as const;
export type Role = (typeof ROLES)[number];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  manager: ['customer.read', 'customer.manage', 'loyalty.issue', 'reward.redeem', 'campaign.manage', 'report.read'],
  attendant: ['customer.read', 'loyalty.issue', 'reward.redeem'],
  marketing: ['customer.read', 'campaign.manage', 'report.read'],
  analyst: ['report.read'],
};

export function effectivePermissions(role: Role, overrides: { permission: string; granted: boolean }[]): Permission[] {
  const set = new Set<string>(ROLE_PERMISSIONS[role]);
  if (role !== 'owner') for (const o of overrides) if (o.granted) set.add(o.permission); else set.delete(o.permission);
  return PERMISSIONS.filter((p) => set.has(p));
}

// ---------- Primitivos ----------
const email = z.string().trim().toLowerCase().max(200).pipe(z.email('E-mail inválido'));
const password = z.string().min(10, 'Use pelo menos 10 caracteres').max(200);

/** Normaliza para E.164. Sem DDI, assume Brasil. */
export function normalizePhone(value: string): string | null {
  const parsed = parsePhoneNumberFromString(value, 'BR');
  return parsed?.isValid() ? parsed.number : null;
}
export const phone = z.string().max(40).transform((value, ctx) => {
  const normalized = normalizePhone(value);
  if (normalized) return normalized;
  ctx.addIssue({ code: 'custom', message: 'Telefone inválido. Informe DDD e número.' });
  return z.NEVER;
});

const timezone = z.string().max(60).refine((tz) => {
  try {
    new Intl.DateTimeFormat('pt-BR', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, 'Fuso horário inválido');

const birthDate = isoDate.refine((d) => d >= '1900-01-01' && new Date(d) < new Date(), 'Data de nascimento inválida');

export const pageQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type Page<T> = { items: T[]; nextCursor: string | null };
export type ApiError = { code: string; message: string; requestId: string; fieldErrors?: Record<string, string> };

// ---------- Autenticação ----------
export const staffRegister = z.object({ name: text(120, 2), email, password });
const currentPassword = z.string().min(1, 'Informe a senha').max(200);
/** Seis dígitos do aplicativo ou um código de recuperação. */
const mfaCode = z.string().trim().min(6, 'Informe o código').max(20);
export const staffLogin = z.object({ email, password: currentPassword, code: mfaCode.optional() });
export const mfaSetup = z.object({ password: currentPassword });
export const mfaConfirm = z.object({ code: mfaCode });
export const mfaDisable = z.object({ password: currentPassword, code: mfaCode });
export type MfaStatus = { enabled: boolean; recoveryLeft: number };
export const simulatedMessage = z.object({ to: z.union([phone, email]) });
export type SimulatedMessage = { message: null | { purpose: string; code?: string; link?: string } };
export const selectTenant = z.object({ tenantId: uuid });
export const passwordForgot = z.object({ email });
export const passwordReset = z.object({ token: z.string().min(20).max(100), password });
export const passwordChange = z.object({ currentPassword, password });
export const emailConfirm = z.object({ token: z.string().min(20).max(100) });
export const emailChange = z.object({ email, password: currentPassword });
export const otpRequest = z.object({ phone });
export const otpVerify = z.object({ phone, code: z.string().trim().regex(/^\d{6}$/, 'O código tem 6 números') });

// ---------- Estabelecimento ----------
export const tenantCreate = z.object({
  name: text(80, 2),
  segment: text(60, 2),
  timezone: timezone.default('America/Sao_Paulo'),
  contactEmail: email.optional(),
  contactPhone: phone.optional(),
  unitName: text(80, 2),
  unitAddress: text(200).optional(),
});
export const tenantUpdate = tenantCreate.pick({ name: true, segment: true, contactEmail: true, contactPhone: true }).partial()
  .extend({ timezone: timezone.optional() });
export const publicationUpdate = z.object({ status: z.enum(['published', 'paused']) });

export const unitCreate = z.object({
  name: text(80, 2),
  address: text(200).optional(),
  phone: phone.optional(),
});
export const unitUpdate = unitCreate.partial().extend({ status: z.enum(['active', 'inactive']).optional() });

const memberScope = {
  role: z.enum(ROLES),
  allUnits: z.boolean(),
  unitIds: z.array(uuid).max(200).default([]),
  permissions: z.array(z.object({ permission: z.enum(PERMISSIONS), granted: z.boolean() })).max(PERMISSIONS.length).default([]),
};
const hasUnits = (v: { allUnits: boolean; unitIds: string[] }) => v.allUnits || v.unitIds.length > 0;
const unitsMessage = { message: 'Escolha ao menos uma unidade', path: ['unitIds'] };
export const memberCreate = z.object({ name: text(120, 2), email, password, ...memberScope }).refine(hasUnits, unitsMessage);
export const memberUpdate = z.object({ ...memberScope, status: z.enum(['active', 'disabled']) }).refine(hasUnits, unitsMessage);

const hex = z.string().toLowerCase().regex(/^#[0-9a-f]{6}$/, 'Cor inválida');
export const brandingUpdate = z.object({
  primaryColor: hex,
  secondaryColor: hex,
  headline: text(80, 2),
  description: text(280),
  terms: text(4000, 20),
  privacyNotice: text(4000, 20),
});

function luminance(color: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(color.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string) {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** Cor de texto legível sobre a cor da marca. Preto ou branco sempre atinge 4.5:1. */
export const readableOn = (color: string) => (contrast(color, '#ffffff') >= contrast(color, '#000000') ? '#ffffff' : '#000000');

// ---------- Recompensas e programas ----------
export const rewardInput = z.object({
  kind: z.enum(['product', 'service', 'discount_fixed', 'discount_percent', 'benefit']),
  name: text(80, 2),
  description: text(280).default(''),
  terms: text(1000).default(''),
  value: z.number().int().positive().max(100_000_000).nullish(),
  /** Troca por pontos. Sem programa, a recompensa só vale em programas de carimbos. */
  pointsProgramId: uuid.nullable().default(null),
  pointsCost: z.number().int().min(1, 'Informe o custo em pontos').max(100_000_000).nullable().default(null),
  /** Omitido: mantém o estoque atual. Nulo: sem controle de estoque. */
  stock: z.number().int().min(0).max(1_000_000).nullable().optional(),
  perCustomerLimit: z.number().int().min(1).max(1000).nullable().default(null),
  availableUntil: isoDate.nullable().default(null),
  units: unitScope.default('all'),
}).superRefine((r, ctx) => {
  if (Boolean(r.pointsProgramId) !== Boolean(r.pointsCost)) {
    ctx.addIssue({ code: 'custom', path: [r.pointsProgramId ? 'pointsCost' : 'pointsProgramId'], message: 'Informe o programa e o custo em pontos' });
  }
  if (r.kind.startsWith('discount') && !r.value) ctx.addIssue({ code: 'custom', path: ['value'], message: 'Informe o valor do desconto' });
  if (r.kind === 'discount_percent' && (r.value ?? 0) > 10_000) ctx.addIssue({ code: 'custom', path: ['value'], message: 'O máximo é 100%' });
});
export const rewardStatus = z.object({ status: z.enum(['active', 'inactive']) });

const optionalDays = z.number().int().min(1).max(3650).nullable();
export const stampRules = z.object({
  target: z.number().int().min(2, 'Mínimo de 2 carimbos').max(50, 'Máximo de 50 carimbos'),
  stampsPerVisit: z.number().int().min(1).max(10),
  minIntervalMinutes: z.number().int().min(0).max(60 * 24 * 60),
  maxStampsPerDay: z.number().int().min(1).max(50).nullable(),
  repeatable: z.boolean(),
  excess: z.enum(['carry', 'discard']),
  cycleValidityDays: optionalDays,
  rewardValidityDays: optionalDays,
  minMembershipDays: z.number().int().min(0).max(3650),
  allowStacking: z.boolean(),
  requireCustomerCode: z.boolean(),
  accrualUnits: unitScope,
  redemptionUnits: unitScope,
}).refine((r) => r.stampsPerVisit <= r.target, { path: ['stampsPerVisit'], message: 'Não pode passar da meta do cartão' });
export type StampRules = z.output<typeof stampRules>;

export const DEFAULT_STAMP_RULES: StampRules = {
  target: 10, stampsPerVisit: 1, minIntervalMinutes: 60, maxStampsPerDay: null, repeatable: true, excess: 'carry',
  cycleValidityDays: null, rewardValidityDays: 90, minMembershipDays: 0, allowStacking: false,
  requireCustomerCode: false, accrualUnits: 'all', redemptionUnits: 'all',
};

const programName = text(80, 2);
export const programInput = z.discriminatedUnion('type', [
  z.object({ type: z.literal('stamp'), name: programName, rewardId: uuid, rules: stampRules }),
  z.object({ type: z.literal('points'), name: programName, rules: pointsRules }),
  z.object({ type: z.literal('cashback'), name: programName, rules: cashbackRules }),
]);
export type ProgramType = z.output<typeof programInput>['type'];
export const programPause = z.object({ status: z.enum(['published', 'paused']) });

export function describeInterval(minutes: number) {
  const unit = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  if (minutes % 1440 === 0) return unit(minutes / 1440, 'dia', 'dias');
  if (minutes % 60 === 0) return unit(minutes / 60, 'hora', 'horas');
  return unit(minutes, 'minuto', 'minutos');
}

/** Resumo em linguagem simples, igual no painel e no cartão do cliente. */
export function summarizeStampRules(r: StampRules, rewardName: string): string[] {
  const days = (n: number) => `${n} ${n === 1 ? 'dia' : 'dias'}`;
  return [
    `Junte ${r.target} carimbos e ganhe: ${rewardName}.`,
    `Cada visita confirmada pela equipe vale ${r.stampsPerVisit} ${r.stampsPerVisit === 1 ? 'carimbo' : 'carimbos'}.`,
    ...(r.minIntervalMinutes ? [`Intervalo mínimo de ${describeInterval(r.minIntervalMinutes)} entre visitas que valem carimbo.`] : []),
    ...(r.maxStampsPerDay ? [`Limite de ${r.maxStampsPerDay} ${r.maxStampsPerDay === 1 ? 'carimbo' : 'carimbos'} por dia.`] : []),
    ...(r.minMembershipDays ? [`Válido para clientes cadastrados há pelo menos ${days(r.minMembershipDays)}.`] : []),
    r.cycleValidityDays ? `O cartão vence ${days(r.cycleValidityDays)} depois do primeiro carimbo.` : 'O cartão não vence.',
    r.rewardValidityDays ? `A recompensa vale por ${days(r.rewardValidityDays)} depois de conquistada.` : 'A recompensa não vence.',
    r.repeatable ? 'Ao completar, um novo cartão começa.' : 'Pode ser completado uma única vez.',
    ...(r.repeatable && r.stampsPerVisit > 1 ? [r.excess === 'carry' ? 'Carimbos que sobrarem passam para o próximo cartão.' : 'Carimbos que passarem da meta não são aproveitados.'] : []),
    ...(r.requireCustomerCode ? ['Para resgatar, mostre o código do seu cartão no atendimento.'] : []),
  ];
}

// ---------- Atendimento ----------
export const identify = z.union([
  z.object({ code: z.string().trim().max(40) }).strict(),
  z.object({ phone }).strict(),
]);
export const visitCreate = z.object({ customerId: uuid, unitId: uuid });
export const visitCancel = z.object({ reason: text(300, 3) });
export type VisitCancelResult = { visitId: string; stampsReversed: number; stampsKept: number };
export const adjustmentCreate = z.object({
  customerId: uuid,
  programId: uuid,
  unitId: uuid,
  /** Carimbos, pontos ou centavos de cashback, conforme o programa. */
  quantity: z.number().int().min(-100_000_000).max(100_000_000).refine((n) => n !== 0, 'Informe uma quantidade diferente de zero'),
  reason: text(300, 3),
});
/** Confirma que o celular é da pessoa. Exige o código que está na tela dela. `phone` corrige um número digitado errado. */
export const customerConfirm = z.object({ customerCode: z.string().trim().min(1, 'Leia o código do cartão').max(40), phone: phone.optional() });
export const redemptionReserve = z.object({ grantId: uuid, unitId: uuid });
export const redemptionConfirm = z.object({ customerCode: z.string().trim().max(40).optional() });
export const customerUpdate = z.object({
  name: text(120, 2).optional(),
  email: email.nullable().optional(),
  status: z.enum(['active', 'inactive']).optional(),
  preferences: text(500).optional(),
});
export const customerQuery = pageQuery.extend({
  q: z.string().trim().max(80).optional(),
  status: z.enum(['active', 'inactive']).optional(),
  unitId: uuid.optional(),
  tagId: uuid.optional(),
  segmentId: uuid.optional(),
  marketing: z.enum(['yes', 'no']).optional(),
  /** Última visita ou compra: dentro dos últimos N dias, ou há pelo menos N dias. */
  activeWithin: z.coerce.number().int().min(1).max(3650).optional(),
  inactiveFor: z.coerce.number().int().min(1).max(3650).optional(),
  balanceProgramId: uuid.optional(),
  /** Pontos ou centavos. */
  minBalance: z.coerce.number().int().min(1).max(100_000_000).default(1),
});

// ---------- Cliente ----------
const referralCode = z.string().trim().toUpperCase().regex(/^[A-Z0-9]{8}$/);
export const captureSession = z.object({ sessionId: uuid, referralCode: referralCode.optional() });
/** Pedido para abrir em outro aparelho um cartão que já existe. O código tem tamanho próprio e não serve para atendimento. */
export const DEVICE_CODE_LENGTH = 10;
export const deviceRequest = z.object({ code: z.string().trim().min(1).max(40), phone });
export type DeviceRequest = { code: string; expiresAt: string; svg: string };
/** `cardId` nulo: o celular já tem cartão neste clube, e a loja precisa liberar o novo aparelho. */
export type JoinResult = { cardId: string | null; created: boolean; referred: boolean };
export const joinTenant = z.object({
  name: text(120, 2),
  /** Dispensado quando o celular já foi confirmado por código. */
  phone: phone.optional(),
  email: email.optional(),
  birthDate: birthDate.optional(),
  acceptTerms: z.literal(true, 'Aceite os termos do programa para participar'),
  marketingOptIn: z.boolean().default(false),
  captureSessionId: uuid.optional(),
  /** Código do link e a sessão em que ele foi aberto. Código que não vale não impede o cadastro. */
  referral: z.object({ code: referralCode, sessionId: uuid.optional() }).optional().catch(undefined),
});
/** `marketing`: ofertas. `operational`: avisos de resgate e estorno. Independentes entre si. */
export const preferencesUpdate = z.object({ cardId: uuid, marketing: z.boolean().optional(), operational: z.boolean().optional() });
export const preferencesQuery = z.object({ cardId: uuid });
export const privacyRequest = z.object({
  cardId: uuid,
  type: z.enum(['access', 'correction', 'deletion']),
  details: text(1000).default(''),
});

// ---------- Relatórios e plataforma ----------
export const overviewQuery = z.object({ from: isoDate, to: isoDate, unitId: uuid.optional() })
  .refine((q) => q.from <= q.to, { path: ['to'], message: 'A data final deve ser depois da inicial' })
  .refine((q) => Date.parse(q.to) - Date.parse(q.from) <= 366 * 86_400_000, { path: ['to'], message: 'Escolha até 366 dias' });
/** `active` devolve a empresa ao que a assinatura permitir. */
export const platformStatus = z.object({ status: z.enum(['active', 'suspended', 'closed']), reason: text(300, 3) });

// ---------- Respostas ----------
export type StaffMe = {
  id: string; name: string; email: string; isPlatformAdmin: boolean; expiresAt: string;
  /** A administração da plataforma exige segundo fator e esta pessoa ainda não ligou. */
  platformNeedsMfa: boolean;
  /** É proprietário da empresa ativa, este ambiente exige segundo fator e falta ligar. O painel só abre depois. */
  ownerNeedsMfa: boolean;
  emailConfirmed: boolean;
  tenants: { id: string; name: string; role: Role }[];
  active: null | {
    tenantId: string; tenantName: string; timezone: string; status: string; publicationStatus: string; role: Role;
    permissions: Permission[]; units: { id: string; name: string }[]; allUnits: boolean; features: Feature[];
    /** Preenchido quando a plataforma está consultando esta empresa por suporte. */
    supportUntil: string | null;
  };
};
export type Branding = {
  version: number; logoUrl: string | null; primaryColor: string; secondaryColor: string; headline: string;
  description: string; terms: string; privacyNotice: string;
};
export type StampProgram = {
  id: string; name: string; target: number; summary: string[]; reward: { name: string; description: string; terms: string };
};
export type Establishment = { code: string; name: string; segment: string; branding: Branding; programs: StampProgram[]; benefits: ValueProgram[]; referral: PublicReferral | null };
export type Grant = {
  id: string; rewardName: string; terms: string; status: 'available' | 'reserved' | 'redeemed' | 'expired' | 'cancelled';
  grantedAt: string; expiresAt: string | null; requiresCode: boolean;
};
export type CardProgram = StampProgram & { status: string; progress: number; cycleNumber: number; cycleExpiresAt: string | null };
export type CardSummary = {
  id: string; establishment: { code: string; name: string; branding: Branding }; programs: CardProgram[]; balances: ValueBalance[]; availableRewards: number;
};
export type CardDetail = Omit<CardSummary, 'availableRewards'> & { name: string; confirmed: boolean; grants: Grant[]; catalog: CatalogReward[]; coupons: CustomerCoupon[] };
export type HistoryItem = { id: string; at: string; kind: string; quantity: number | null; measure: 'stamps' | 'points' | 'money' | null; label: string; unit: string | null;
  /** Visita avulsa ainda válida: dá para cancelar se foi engano. A de uma compra sai com o estorno. */
  cancellable?: true };
export type CustomerListItem = { id: string; name: string; phone: string; status: string; confirmed: boolean; joinedAt: string; lastActivityAt: string | null; tags: TagRef[] };
export type AttendanceCustomer = {
  confirmed: boolean;
  /** O código lido é de um aparelho que pede acesso a este cartão, e não do cartão. */
  deviceRequestId?: string;
  id: string; name: string; phone: string; status: string; programs: CardProgram[]; grants: Grant[];
  balances: ValueBalance[]; catalog: CatalogReward[]; coupons: CustomerCoupon[];
};
export type CustomerDetail = AttendanceCustomer & {
  email: string | null; birthDate: string | null; joinedAt: string; lastActivityAt: string | null; visits: number; marketing: boolean;
  preferences: string; tags: TagRef[]; metrics: CustomerMetrics; anonymized: boolean;
  /** Como entrou no clube e o resultado das indicações que fez. */
  referral: { referredBy: { id: string; name: string } | null; made: number; rewarded: number };
  consents: { purpose: string; channel: string; source: string; grantedAt: string; revokedAt: string | null }[];
};
export type VisitResult = {
  visitId: string;
  programs: { programId: string; name: string; stamps: number; progress: number; target: number; rewardsEarned: number; skipped: string | null }[];
};
export type RedemptionResult = { id: string; status: string; rewardName: string; expiresAt: string };
export type CaptureLink = { url: string; publicationStatus: string; svg: string; png: string };
export type Reward = z.output<typeof rewardInput> & { id: string; status: string; version: number; stock: number | null; imageUrl: string | null };
type VersionOf<T, R, W> = { type: T; published: null | ProgramVersion<R, W>; draft: null | ProgramVersion<R, W> };
type ProgramVersion<R, W> = { version: number; rules: R; rewardId: W; rewardName: W; summary: string[] };
export type Program = { id: string; name: string; status: string; currentVersion: number | null } & (
  VersionOf<'stamp', StampRules, string> | VersionOf<'points', PointsRules, null> | VersionOf<'cashback', CashbackRules, null>
);
export type Unit = { id: string; name: string; address: string | null; phone: string | null; status: string };
export type Member = {
  id: string; name: string; email: string; role: Role; status: string; allUnits: boolean; unitIds: string[];
  permissions: { permission: string; granted: boolean }[];
};
export type Overview = {
  period: { from: string; to: string; timezone: string };
  current: OverviewNumbers;
  previous: OverviewNumbers;
  daily: { day: string; visits: number }[];
};
export type OverviewNumbers = {
  newCustomers: number; activeCustomers: number; recurringCustomers: number; visits: number; stampsIssued: number;
  rewardsEarned: number; rewardsRedeemed: number;
  /** Compras confirmadas no período, valor cobrado e devoluções em dinheiro, em centavos. */
  purchases: number; salesCents: number; refundsCents: number; captureSessions: number; captureConversions: number;
};
