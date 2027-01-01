/** Regras de negócio compartilhadas por API e worker. */
import { randomInt } from 'node:crypto';
import type { AlertKind } from '@club/contracts';
import type { actor_type, Prisma, Tx } from '@club/db';

export type Actor = { type: actor_type; id: string | null; requestId: string };

/** Regra de negócio impede a operação. A API responde 409. */
export class DomainConflict extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'DomainConflict';
  }
}

export function audit(
  tx: Tx,
  actor: Actor,
  entry: { tenantId?: string; action: string; resource: string; resourceId?: string; data?: Prisma.InputJsonObject },
) {
  return tx.audit_logs.createMany({
    data: {
      tenant_id: entry.tenantId ?? null, actor_type: actor.type, actor_id: actor.id, request_id: actor.requestId,
      action: entry.action, resource: entry.resource, resource_id: entry.resourceId ?? null, data: entry.data ?? {},
    },
  });
}

/** Grava o evento na transação do efeito; o worker entrega depois. */
export const emit = (tx: Tx, tenantId: string, type: string, payload: Prisma.InputJsonObject) =>
  tx.outbox_events.createMany({ data: { tenant_id: tenantId, type, payload } });

/** Sem 0/O/1/I/L: o atendente digita sem ambiguidade. */
export const shortCode = (length: number) => Array.from({ length }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[randomInt(31)]).join('');

/** Abre um alerta para revisão humana, no máximo um por caso e por dia, ou um por `key`. Não bloqueia a operação. */
export const flag = (tx: Tx, tenantId: string, kind: AlertKind, about: { customerId?: string; staffId?: string; key?: string; data?: Prisma.InputJsonObject }) =>
  tx.review_alerts.createMany({
    data: {
      tenant_id: tenantId, kind, tenant_customer_id: about.customerId ?? null, staff_id: about.staffId ?? null, data: about.data ?? {},
      dedupe_key: about.key ? `${kind}:${about.key}` : `${kind}:${about.customerId ?? about.staffId}:${new Date().toISOString().slice(0, 10)}`,
    },
    skipDuplicates: true,
  });

export * from './automations.ts';
export * from './benefits.ts';
export * from './campaigns.ts';
export * from './exports.ts';
export * from './loyalty.ts';
export * from './messages.ts';
export * from './referrals.ts';
export * from './segments.ts';
export * from './pkpass.ts';
export * from './plans.ts';
export * from './value.ts';
export * from './wallets.ts';
export * from './monitoring.ts';
export * from './totp.ts';
export * from './webhooks.ts';
export * from './whatsapp.ts';
