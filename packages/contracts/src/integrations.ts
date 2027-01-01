/** Integrações: contrato de eventos v1, chaves, webhooks de saída. */
import { z } from 'zod';
import { cents, text, uuid } from './primitives.ts';

export const INTEGRATION_TYPES = ['api', 'pos', 'ecommerce'] as const;
export type IntegrationType = (typeof INTEGRATION_TYPES)[number];
export const INTEGRATION_LABEL: Record<IntegrationType, string> = { api: 'API própria', pos: 'PDV', ecommerce: 'Loja virtual' };

export const INTEGRATION_SCOPES = ['customers.read', 'purchases.write', 'visits.write', 'rewards.write'] as const;
export type IntegrationScope = (typeof INTEGRATION_SCOPES)[number];
export const SCOPE_LABEL: Record<IntegrationScope, string> = {
  'customers.read': 'Consultar cliente e saldos', 'purchases.write': 'Enviar vendas, cancelamentos e estornos', 'visits.write': 'Enviar visitas', 'rewards.write': 'Reservar e entregar recompensas',
};

// ---------- Contrato de eventos ----------
const reference = z.string().trim().min(1, 'Informe o identificador').max(100).regex(/^[\w.:/#-]+$/, 'Use letras, números e . : / # - _');
const instant = z.iso.datetime({ offset: true, message: 'Use data e hora ISO 8601 com fuso, como 2026-12-27T14:30:00-03:00' });
/** Quem é o cliente. Um destes: id interno, código do cartão ou telefone. */
const customer = z.union([z.strictObject({ id: uuid }), z.strictObject({ code: text(40, 1) }), z.strictObject({ phone: text(40, 8) })], 'Informe id, code ou phone');
const amount = cents.min(1, 'Informe um valor maior que zero');
/** strictObject: campo desconhecido é recusado, então dado de cartão ou pagamento não entra por engano. */
const item = z.strictObject({ reference: text(80).optional(), name: text(120, 1), quantity: z.number().int().min(1).max(10_000), unitCents: cents, eligible: z.boolean().default(true) });
const base = { version: z.literal('1', 'Versão do contrato não suportada. Use "1".'), id: reference, occurredAt: instant, unitId: uuid.optional() };

export const integrationEvent = z.discriminatedUnion('type', [
  z.strictObject({
    ...base, type: z.literal('purchase.confirmed'), customer: customer.optional(),
    data: z.strictObject({
      externalId: reference, currency: z.literal('BRL', 'Só BRL é aceito'), amountCents: amount, ineligibleCents: cents.default(0), items: z.array(item).min(1).max(200).optional(), registerVisit: z.boolean().default(false),
    }).superRefine((d, ctx) => {
      if (d.items && d.items.reduce((n, i) => n + i.quantity * i.unitCents, 0) !== d.amountCents) ctx.addIssue({ code: 'custom', path: ['items'], message: 'A soma dos itens precisa ser igual a amountCents' });
      if (d.items && d.ineligibleCents) ctx.addIssue({ code: 'custom', path: ['ineligibleCents'], message: 'Com itens, marque eligible em cada um' });
      if (d.ineligibleCents > d.amountCents) ctx.addIssue({ code: 'custom', path: ['ineligibleCents'], message: 'Não pode passar de amountCents' });
    }),
  }),
  z.strictObject({ ...base, type: z.literal('purchase.cancelled'), data: z.strictObject({ externalId: reference, reason: text(300, 3).default('Venda cancelada na origem') }) }),
  z.strictObject({ ...base, type: z.literal('purchase.refunded'), data: z.strictObject({ externalId: reference, refundId: reference, amountCents: amount, reason: text(300, 3).default('Estorno informado pela origem') }) }),
  z.strictObject({ ...base, type: z.literal('visit.confirmed'), customer: customer.optional(), data: z.strictObject({ externalId: reference }) }),
  z.strictObject({ ...base, type: z.literal('reward.reserved'), data: z.strictObject({ grantId: uuid }) }),
  z.strictObject({ ...base, type: z.literal('reward.redeemed'), data: z.strictObject({ redemptionId: uuid, customerCode: text(40).optional() }) }),
  z.strictObject({ ...base, type: z.literal('reward.cancelled'), data: z.strictObject({ redemptionId: uuid }) }),
], 'Tipo de evento desconhecido');
export type IntegrationEventInput = z.output<typeof integrationEvent>;
export type IntegrationEventType = IntegrationEventInput['type'];
export const EVENT_LABEL: Record<IntegrationEventType | 'visit.cancelled', string> = {
  'purchase.confirmed': 'Compra confirmada', 'purchase.cancelled': 'Compra cancelada', 'purchase.refunded': 'Compra estornada', 'visit.confirmed': 'Visita confirmada', 'visit.cancelled': 'Visita cancelada',
  'reward.reserved': 'Recompensa reservada', 'reward.redeemed': 'Recompensa entregue', 'reward.cancelled': 'Reserva cancelada',
};
export const EVENT_SCOPE: Record<IntegrationEventType, IntegrationScope> = {
  'purchase.confirmed': 'purchases.write', 'purchase.cancelled': 'purchases.write', 'purchase.refunded': 'purchases.write', 'visit.confirmed': 'visits.write',
  'reward.reserved': 'rewards.write', 'reward.redeemed': 'rewards.write', 'reward.cancelled': 'rewards.write',
};

export const EVENT_STATUS = ['processed', 'pending', 'rejected', 'dismissed'] as const;
export type EventStatus = (typeof EVENT_STATUS)[number];
export type EventResult = {
  purchaseId?: string; visitId?: string; refundId?: string; redemptionId?: string;
  earned?: { program: string; type: 'stamp' | 'points' | 'cashback'; amount: number }[];
  /** A mesma venda já tinha chegado em outro evento. */
  duplicateOf?: string;
};
/** Resposta da recepção. O HTTP é 200 sempre que o evento foi guardado: o resultado está em `status`. */
export type EventReceipt = { eventId: string; type: IntegrationEventType; status: EventStatus; test: boolean; code: string | null; reason: string | null; result: EventResult | null };

export const integrationLookup = z.strictObject({ customer });
export type IntegrationCustomer = {
  id: string; firstName: string; status: 'active' | 'inactive';
  balances: { program: string; type: 'points' | 'cashback'; available: number }[];
  stamps: { program: string; progress: number; target: number }[];
  rewards: { grantId: string; name: string; expiresAt: string | null; reserved: boolean }[];
};

// ---------- Gestão ----------
export const integrationInput = z.object({ type: z.enum(INTEGRATION_TYPES), name: text(80, 2), allUnits: z.boolean().default(true), unitIds: z.array(uuid).max(200).default([]) })
  .refine((v) => v.allUnits || v.unitIds.length > 0, { path: ['unitIds'], message: 'Escolha ao menos uma unidade' });
export const integrationUpdate = z.object({
  name: text(80, 2).optional(), status: z.enum(['active', 'paused', 'archived']).optional(), units: z.object({ allUnits: z.boolean(), unitIds: z.array(uuid).max(200) }).refine((v) => v.allUnits || v.unitIds.length > 0, 'Escolha ao menos uma unidade').optional(),
});
export const credentialInput = z.object({
  test: z.boolean(), scopes: z.array(z.enum(INTEGRATION_SCOPES)).min(1, 'Escolha ao menos uma permissão'), expiresInDays: z.number().int().min(1).max(730).nullable().default(null),
  /** Troca: a chave indicada continua valendo por algumas horas, para atualizar a origem sem parar. */
  replaces: uuid.optional(), overlapHours: z.number().int().min(0).max(168).default(24),
});
export type Credential = { id: string; test: boolean; prefix: string; scopes: IntegrationScope[]; status: 'active' | 'expired' | 'revoked'; expiresAt: string | null; lastUsedAt: string | null; createdAt: string };
export type NewCredential = Credential & { /** Mostrada uma única vez. */ key: string };
export type Integration = {
  id: string; type: IntegrationType; name: string; status: 'active' | 'paused' | 'archived'; allUnits: boolean; unitIds: string[]; lastEventAt: string | null;
  /** disconnected: sem chave ativa. test: só recebeu testes ou nada. live: já processou evento real. error: último evento real recusado. */
  health: 'disconnected' | 'test' | 'live' | 'error';
  /** Homologação com o sistema de origem. Nenhum adaptador foi homologado ainda. */
  homologated: boolean; contractNote: string | null; credentials: Credential[]; counts: { processed: number; pending: number; rejected: number };
};
export const eventQuery = z.object({
  cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(25), integrationId: uuid.optional(), status: z.enum(EVENT_STATUS).optional(),
  test: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
});
export type IntegrationEventView = {
  id: string; integration: { id: string; name: string }; eventId: string; type: IntegrationEventType; reference: string | null; test: boolean; status: EventStatus; code: string | null; reason: string | null;
  amountCents: number | null; customer: { id: string; name: string } | null; customerHint: string | null; occurredAt: string; receivedAt: string; attempts: number; result: EventResult | null;
  /** O que a equipe pode fazer agora. */
  actions: ('link' | 'reprocess' | 'dismiss')[];
};
export const eventReprocess = z.object({ customerId: uuid.optional() });
export const eventDismiss = z.object({ reason: text(300, 3) });

// ---------- Webhooks de saída ----------
/** O cancelamento de visita só sai do Club: integrações não cancelam visitas. */
export const WEBHOOK_EVENTS = ['purchase.confirmed', 'purchase.cancelled', 'purchase.refunded', 'visit.confirmed', 'visit.cancelled', 'reward.reserved', 'reward.redeemed', 'reward.cancelled'] as const;
export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number];
export const webhookInput = z.object({ url: z.url('Endereço inválido').max(500), events: z.array(z.enum(WEBHOOK_EVENTS)).min(1, 'Escolha ao menos um evento') });
export const webhookUpdate = z.object({ url: z.url('Endereço inválido').max(500).optional(), events: z.array(z.enum(WEBHOOK_EVENTS)).min(1, 'Escolha ao menos um evento').optional(), status: z.enum(['active', 'paused', 'archived']).optional() });
export type WebhookEndpoint = {
  id: string; url: string; events: WebhookEventType[]; status: 'active' | 'paused' | 'archived'; previousSecretUntil: string | null; lastSuccessAt: string | null; lastErrorAt: string | null; lastError: string | null;
  counts: { pending: number; failed: number };
};
export type NewWebhookSecret = { id: string; secret: string };
export const DELIVERY_STATUS = ['pending', 'delivered', 'failed', 'cancelled'] as const;
export const deliveryQuery = z.object({ cursor: z.string().max(200).optional(), limit: z.coerce.number().int().min(1).max(100).default(25), endpointId: uuid.optional(), status: z.enum(DELIVERY_STATUS).optional() });
export type WebhookDelivery = {
  id: string; endpointId: string; eventId: string; type: string; status: (typeof DELIVERY_STATUS)[number]; attempts: number; responseStatus: number | null; error: string | null; createdAt: string; deliveredAt: string | null; nextAttemptAt: string | null;
};
