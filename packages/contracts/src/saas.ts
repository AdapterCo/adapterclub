/** Planos, assinatura e administração da plataforma. Nenhum preço ou limite comercial fica no código. */
import { z } from 'zod';
import { text, uuid } from './primitives.ts';

export const FEATURES = ['points', 'cashback', 'coupons', 'referrals', 'segments', 'campaigns', 'automations', 'whatsapp', 'wallets', 'exports', 'integrations', 'webhooks'] as const;
export type Feature = (typeof FEATURES)[number];
export const FEATURE_LABEL: Record<Feature, string> = {
  points: 'Programa de pontos', cashback: 'Cashback', coupons: 'Cupons', referrals: 'Indicações', segments: 'Segmentos', campaigns: 'Campanhas', automations: 'Automações', whatsapp: 'WhatsApp',
  wallets: 'Apple e Google Wallet', exports: 'Exportação de relatórios', integrations: 'Integrações por API', webhooks: 'Webhooks',
};
export const LIMITS = ['units', 'members', 'customers', 'messagesPerMonth', 'automations', 'integrations'] as const;
export type Limit = (typeof LIMITS)[number];
export const LIMIT_LABEL: Record<Limit, string> = {
  units: 'Unidades ativas', members: 'Pessoas na equipe', customers: 'Clientes no clube', messagesPerMonth: 'Mensagens por mês', automations: 'Automações ativas', integrations: 'Integrações ativas',
};
const limit = z.number().int().min(0).max(100_000_000).nullable();
const limits = z.object({ units: limit, members: limit, customers: limit, messagesPerMonth: limit, automations: limit, integrations: limit } satisfies Record<Limit, typeof limit>).partial();
export type PlanLimits = z.output<typeof limits>;
const features = z.array(z.enum(FEATURES)).transform((v) => [...new Set(v)]);

export const planInput = z.object({
  name: text(60, 2), description: text(300), priceCents: z.number().int().min(0).max(100_000_000).nullable(), features, limits, trialDays: z.number().int().min(0).max(365), graceDays: z.number().int().min(0).max(90),
});
export const planUpdate = planInput.partial().extend({ status: z.enum(['active', 'archived']).optional(), isDefault: z.literal(true).optional() });
export type Plan = {
  id: string; name: string; description: string; priceCents: number | null; status: 'active' | 'archived'; isDefault: boolean; features: Feature[]; limits: PlanLimits; trialDays: number; graceDays: number; tenants?: number;
};

export const SUBSCRIPTION_STATUS = ['trial', 'active', 'pending', 'overdue', 'cancelled', 'suspended'] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUS)[number];
export const SUBSCRIPTION_LABEL: Record<SubscriptionStatus, string> = { trial: 'Em avaliação', active: 'Ativa', pending: 'Aguardando pagamento', overdue: 'Vencida', cancelled: 'Cancelada', suspended: 'Suspensa' };
/** Mudanças que a plataforma ou a cobrança podem fazer. O que não está aqui é recusado. */
export const SUBSCRIPTION_TRANSITIONS: Record<SubscriptionStatus, readonly SubscriptionStatus[]> = {
  trial: ['active', 'pending', 'overdue', 'cancelled', 'suspended'], pending: ['active', 'overdue', 'cancelled', 'suspended'], active: ['pending', 'overdue', 'cancelled', 'suspended'],
  overdue: ['active', 'pending', 'cancelled', 'suspended'], cancelled: ['active', 'pending', 'suspended'], suspended: ['active', 'pending', 'cancelled'],
};

export type Usage = { limit: Limit; used: number; max: number | null };
export type Billing = {
  plan: Plan; status: SubscriptionStatus; periodStart: string; periodEnd: string | null; graceUntil: string | null; features: Feature[]; usage: Usage[];
  /** off: contratação combinada com a plataforma. sandbox: simulação, nada é cobrado. */
  provider: 'off' | 'sandbox'; pendingPlan: { id: string; name: string } | null; plans: Plan[];
};
export const billingCheckout = z.object({ planId: uuid });

// ---------- Plataforma ----------
export const subscriptionUpdate = z.object({
  planId: uuid.optional(), status: z.enum(SUBSCRIPTION_STATUS).optional(), periodEnd: z.iso.date('Data inválida').nullable().optional(),
  overrides: z.object({ features: z.partialRecord(z.enum(FEATURES), z.boolean()), limits }).optional(), reason: text(300, 3),
});
export const supportAccess = z.object({ reason: text(300, 10), minutes: z.number().int().min(5).max(120).default(30) });
export const platformTenantQuery = z.object({
  cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(25), q: z.string().trim().max(80).optional(), status: z.enum(['trial', 'active', 'suspended', 'closed']).optional(), subscription: z.enum(SUBSCRIPTION_STATUS).optional(),
});
export type PlatformTenant = {
  id: string; name: string; status: string; suspendedBy: 'billing' | 'platform' | null; publicationStatus: string; createdAt: string; counts: { units: number; customers: number; memberships: number };
  plan: { id: string; name: string }; subscription: SubscriptionStatus; periodEnd: string | null;
};
export type ChannelState = 'disconnected' | 'test' | 'live' | 'error';
export type PlatformTenantDetail = PlatformTenant & {
  segment: string; timezone: string; graceUntil: string | null; overrides: { features: Partial<Record<Feature, boolean>>; limits: PlanLimits }; features: Feature[]; usage: Usage[];
  activity: { visits30: number; purchases30: number; lastActivityAt: string | null };
  /** Situação de cada recurso externo. Nenhum está homologado ainda. */
  channels: { name: string; state: ChannelState; homologated: boolean }[];
  support: { id: string; reason: string; expiresAt: string } | null;
};
export type PlatformSummary = {
  tenants: Record<string, number>; subscriptions: Partial<Record<SubscriptionStatus, number>>; customers: number; visits30: number; purchases30: number;
};
export const QUEUES = ['outbox', 'webhooks', 'messages', 'integrationEvents', 'wallets', 'exports'] as const;
export type QueueName = (typeof QUEUES)[number];
export type PlatformOperations = { queues: { name: QueueName; pending: number; failed: number; oldestPending: string | null; retryable: boolean }[]; jobs: { name: string; lastSuccessAt: string | null; lastFailureAt: string | null; error: string | null }[]; simulatedMessages: boolean; providers: { name: string; mode: string; homologated: boolean }[] };
export const queueRetry = z.object({ queue: z.enum(['outbox', 'webhooks', 'exports']) });
export type TenantAuditEntry = { id: string; at: string; actorType: string; actorId: string | null; actorName: string | null; action: string; resource: string; resourceId: string | null; data: unknown };
export type AuditEntry = { id: string; at: string; actorType: string; action: string; resource: string; resourceId: string | null; data: unknown; tenant: { id: string; name: string } | null };
export const platformAuditQuery = z.object({ cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(25), tenantId: uuid.optional() });
