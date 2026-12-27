/**
 * Webhooks: assinatura com instante, entrega com novas tentativas e proteção contra SSRF.
 * A entrega é no mínimo uma vez e sem ordem garantida: quem recebe deduplica pelo id do evento.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { type IntegrationEventType, WEBHOOK_EVENTS } from '@club/contracts';
import type { Db, Prisma, Tx } from '@club/db';
import { entitlementsOf } from './plans.ts';
import { unseal } from './whatsapp.ts';

const SECOND = 1000;
export const SIGNATURE_TOLERANCE = 300;
const RETRY_AFTER = [30, 120, 600, 1800, 7200, 21_600, 43_200];
export const MAX_DELIVERIES = RETRY_AFTER.length + 1;

/** `t=<segundos>,v1=<hmac>`: o HMAC-SHA256 cobre "instante.corpo". Durante a troca de segredo vão dois v1. */
export function signPayload(secrets: string[], raw: string, now = Date.now()): string {
  const t = Math.floor(now / SECOND);
  return [`t=${t}`, ...secrets.map((s) => `v1=${createHmac('sha256', s).update(`${t}.${raw}`).digest('hex')}`)].join(',');
}
export function verifyPayload(secret: string, raw: string, header: string | undefined, now = Date.now()): boolean {
  const parts = (header ?? '').split(',').map((p) => p.split('=') as [string, string | undefined]);
  const t = Number(parts.find(([k]) => k === 't')?.[1]);
  if (!Number.isInteger(t) || Math.abs(now / SECOND - t) > SIGNATURE_TOLERANCE) return false;
  const expected = createHmac('sha256', secret).update(`${t}.${raw}`).digest();
  return parts.some(([k, v]) => {
    const received = Buffer.from(k === 'v1' ? (v ?? '') : '', 'hex');
    return received.length === expected.length && timingSafeEqual(received, expected);
  });
}

// ---------- Destino ----------
const PRIVATE = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) PRIVATE.addSubnet(net, bits, 'ipv4');
// IPv6 público é só 2000::/3; dentro dele saem os blocos que escondem um IPv4 ou são de documentação.
const PUBLIC_V6 = new BlockList();
PUBLIC_V6.addSubnet('2000::', 3, 'ipv6');
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) PRIVATE.addSubnet(net, bits, 'ipv6');
export const isPublicAddress = (ip: string) => (isIP(ip) === 4 ? !PRIVATE.check(ip, 'ipv4') : isIP(ip) === 6 && PUBLIC_V6.check(ip, 'ipv6') && !PRIVATE.check(ip, 'ipv6'));

/** Motivo da recusa, ou nulo. `local` só em desenvolvimento e teste: aceita http e esta máquina. */
export function webhookUrlProblem(value: string, local: boolean): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'Endereço inválido';
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (url.username || url.password) return 'Não coloque usuário ou senha no endereço';
  if (local && ['localhost', '127.0.0.1'].includes(host) && /^https?:$/.test(url.protocol)) return null;
  if (url.protocol !== 'https:') return 'Use um endereço https';
  if (isIP(host) ? !isPublicAddress(host) : !host.includes('.') || /\.(local|internal|localhost|lan|home|arpa)$/i.test(host)) return 'Use um endereço público da internet';
  return null;
}

class Blocked extends Error {}
/** Confere o IP no momento da conexão e conecta nesse mesmo IP: trocar o DNS depois da validação não adianta. */
const publicLookup: LookupFunction = (host, options, done) => {
  dnsLookup(host, { ...options, all: true }, (error, addresses) => {
    if (error) return done(error, '');
    if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address))) return done(new Blocked('blocked_address'), '');
    if (options.all) return (done as unknown as (e: null, a: typeof addresses) => void)(null, addresses);
    done(null, addresses[0]!.address, addresses[0]!.family);
  });
};

export type Attempt = { ok: true; status: number } | { ok: false; status: number | null; error: string };
/** Não segue redirecionamento, não lê a resposta e desiste em 10 segundos. */
export function postWebhook(value: string, raw: string, headers: Record<string, string>, local: boolean): Promise<Attempt> {
  const problem = webhookUrlProblem(value, local);
  if (problem) return Promise.resolve({ ok: false, status: null, error: 'blocked_address' });
  const url = new URL(value);
  const loopback = local && ['localhost', '127.0.0.1'].includes(url.hostname);
  return new Promise((resolve) => {
    const req = (url.protocol === 'https:' ? https : http).request(url, {
      method: 'POST', agent: false, signal: AbortSignal.timeout(10 * SECOND), ...(!loopback && { lookup: publicLookup }),
      headers: { ...headers, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(raw), 'User-Agent': 'AdapterClub-Webhook/1' },
    }, (res) => {
      const status = res.statusCode ?? 0;
      res.destroy();
      resolve(status >= 200 && status < 300 ? { ok: true, status } : { ok: false, status, error: 'http_status' });
    });
    req.on('error', (e: Error & { code?: string }) => resolve({ ok: false, status: null, error: e instanceof Blocked ? 'blocked_address' : e.name === 'AbortError' || e.name === 'TimeoutError' ? 'timeout' : (e.code ?? 'network') }));
    req.end(raw);
  });
}

// ---------- Fila ----------
type OutboxEvent = { id: string; tenant_id: string; type: string; payload: unknown; created_at: Date };
/** Nome público do evento interno. Os demais não saem da plataforma. */
const PUBLIC: Record<string, { type: IntegrationEventType; extra?: Record<string, string> }> = {
  ...Object.fromEntries(WEBHOOK_EVENTS.map((type) => [type, { type }])),
  'reward.exchange_reserved': { type: 'reward.reserved' },
  'reward.reservation_expired': { type: 'reward.cancelled', extra: { reason: 'expired' } },
};
/** Cria as entregas na mesma transação que publica o evento. A chave única por destino impede duplicar. */
export async function fanOut(tx: Tx, e: OutboxEvent) {
  const known = PUBLIC[e.type];
  if (!known) return 0;
  const endpoints = await tx.webhook_endpoints.findMany({ where: { tenant_id: e.tenant_id, status: 'active', events: { has: known.type }, created_at: { lte: e.created_at } }, select: { id: true } });
  if (!endpoints.length || !(await entitlementsOf(tx, e.tenant_id)).features.has('webhooks')) return 0;
  const payload = { ...(e.payload as Prisma.InputJsonObject), ...known.extra };
  const { count } = await tx.webhook_deliveries.createMany({ data: endpoints.map((p) => ({ tenant_id: e.tenant_id, endpoint_id: p.id, event_id: e.id, type: known.type, payload, event_at: e.created_at })), skipDuplicates: true });
  return count;
}

export type WebhookSettings = { credentialsKey: string; local: boolean };
type SealEnv = { APP_ENV: string; CREDENTIALS_KEY?: string | undefined; SESSION_SECRET: string };
/** Fora de desenvolvimento e teste, a configuração exige CREDENTIALS_KEY. */
export const webhookSettings = (env: SealEnv): WebhookSettings => ({ credentialsKey: env.CREDENTIALS_KEY ?? `local:${env.SESSION_SECRET}`, local: env.APP_ENV === 'development' || env.APP_ENV === 'test' });

export const envelope = (d: { event_id: string; type: string; event_at: Date; payload: unknown }) => JSON.stringify({ version: '1', id: d.event_id, type: d.type, occurredAt: d.event_at.toISOString(), data: d.payload });

export async function deliverWebhooks(db: Db, settings: WebhookSettings) {
  // A reserva de 2 minutos é o prazo de quem está enviando: se o processo cair, outro assume depois.
  const claimed = await db.system((tx) => tx.$queryRaw<{ id: string }[]>`
    UPDATE webhook_deliveries SET attempts = attempts + 1, next_attempt_at = now() + interval '2 minutes' WHERE id IN (
      SELECT d.id FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id JOIN tenants t ON t.id = d.tenant_id
      WHERE d.status = 'pending' AND d.next_attempt_at <= now() AND e.status = 'active' AND t.status IN ('trial', 'active') ORDER BY d.next_attempt_at LIMIT 40 FOR UPDATE OF d SKIP LOCKED) RETURNING id`);
  const results = { delivered: 0, retry: 0, failed: 0 };
  const send = async (id: string) => {
    const d = await db.system((tx) => tx.webhook_deliveries.findUniqueOrThrow({ where: { id }, include: { endpoint: true } }));
    const { endpoint: e } = d;
    const secrets = [e.secret, ...(e.previous_secret && e.previous_until && e.previous_until > new Date() ? [e.previous_secret] : [])].map((s) => unseal(settings.credentialsKey, d.tenant_id, s));
    const raw = envelope(d);
    const r = await postWebhook(e.url, raw, { 'Club-Signature': signPayload(secrets, raw), 'Club-Event-Id': d.event_id, 'Club-Event-Type': d.type, 'Club-Delivery-Id': d.id }, settings.local);
    const now = new Date();
    const wait = RETRY_AFTER[d.attempts - 1];
    const over = !r.ok && wait === undefined;
    await db.system(async (tx) => {
      const { count } = await tx.webhook_deliveries.updateMany({
        // Se a reserva venceu e outro processo já tentou de novo, este resultado não vale mais.
        where: { id, status: 'pending', attempts: d.attempts },
        data: r.ok ? { status: 'delivered', delivered_at: now, response_status: r.status, last_error: null }
          : { status: over ? 'failed' : 'pending', response_status: r.status, last_error: r.error, ...(wait !== undefined && { next_attempt_at: new Date(now.getTime() + wait * SECOND) }) },
      });
      if (count) await tx.webhook_endpoints.update({ where: { id: e.id }, data: r.ok ? { last_success_at: now, last_error: null } : { last_error_at: now, last_error: r.status ? `http_${r.status}` : r.error } });
    });
    results[r.ok ? 'delivered' : over ? 'failed' : 'retry']++;
  };
  for (let i = 0; i < claimed.length; i += 10) await Promise.all(claimed.slice(i, i + 10).map((c) => send(c.id)));
  return results;
}
