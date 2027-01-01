/** Erros, validação, hashing, idempotência, auditoria e outbox. */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { applyDecorators, HttpException, type PipeTransform } from '@nestjs/common';
import { ApiBody, ApiHeader, ApiOperation, ApiQuery } from '@nestjs/swagger';
import type { Env } from '@club/config';
import type { UnitScope } from '@club/contracts';
import type { Db, Prisma, Tx } from '@club/db';
import type { Actor } from '@club/domain';
import { z } from 'zod';

export const ENV = Symbol('ENV');
export type { Env };
export { type Actor, audit, emit, flag, shortCode } from '@club/domain';

export class ApiException extends HttpException {
  constructor(status: number, readonly code: string, message: string, readonly fieldErrors?: Record<string, string>) {
    super(message, status);
  }
}
export const notFound = (what = 'Registro') => new ApiException(404, 'NOT_FOUND', `${what} não encontrado.`);
export const conflict = (code: string, message: string) => new ApiException(409, code, message);
export const forbidden = (message = 'Você não tem permissão para esta ação.') => new ApiException(403, 'FORBIDDEN', message);
export const invalid = (field: string, message: string) =>
  new ApiException(422, 'VALIDATION', 'Revise os campos destacados.', { [field]: message });

export class Zod<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  constructor(private readonly schema: S) {}
  transform(value: unknown) {
    const parsed = this.schema.safeParse(value ?? {});
    if (parsed.success) return parsed.data;
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) fieldErrors[issue.path.join('.') || '_'] ??= issue.message;
    throw new ApiException(422, 'VALIDATION', 'Revise os campos destacados.', fieldErrors);
  }
}
export const Id = new Zod(z.uuid('Identificador inválido'));

const openApi = (schema: z.ZodType) => {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', target: 'openapi-3.0' });
  return rest as object;
};
/** Documentação OpenAPI derivada do mesmo schema que valida a requisição. */
export function Doc(summary: string, opts: { body?: z.ZodType; query?: z.ZodType; idempotent?: boolean } = {}) {
  const query = opts.query ? (openApi(opts.query) as { properties?: Record<string, object>; required?: string[] }) : {};
  return applyDecorators(
    ApiOperation({ summary }),
    ...(opts.body ? [ApiBody({ schema: openApi(opts.body) })] : []),
    ...Object.entries(query.properties ?? {}).map(([name, schema]) =>
      ApiQuery({ name, schema, required: query.required?.includes(name) ?? false })),
    ...(opts.idempotent ? [ApiHeader({ name: 'Idempotency-Key', required: true })] : []),
  );
}

// ---------- Tokens ----------
export const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
/** Códigos curtos precisam de HMAC: um hash simples de 6 dígitos é reversível por força bruta. */
export const hmac = (secret: string, value: string) => createHmac('sha256', secret).update(value).digest('hex');
export const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Executa `fn` no máximo uma vez por chave, na mesma transação dos efeitos.
 * Requisições paralelas com a mesma chave esperam a primeira terminar (conflito na PK).
 */
export async function idempotent<T>(
  tx: Tx, tenantId: string, actor: Actor, operation: string, key: string, payload: unknown, fn: () => Promise<T>,
): Promise<T> {
  const namespace = `${operation}:${actor.type}:${actor.id}`;
  const hash = sha256(JSON.stringify(payload));
  const created = await tx.$executeRaw`
    INSERT INTO idempotency_records (tenant_id, namespace, key, request_hash)
    VALUES (${tenantId}::uuid, ${namespace}, ${key}, ${hash}) ON CONFLICT DO NOTHING`;
  const where = { tenant_id_namespace_key: { tenant_id: tenantId, namespace, key } };
  if (!created) {
    const previous = await tx.idempotency_records.findUniqueOrThrow({ where });
    if (previous.request_hash !== hash) {
      throw conflict('IDEMPOTENCY_CONFLICT', 'Esta chave de operação já foi usada com outros dados.');
    }
    return previous.response as T;
  }
  const result = await fn();
  await tx.idempotency_records.update({ where, data: { response: result as Prisma.InputJsonValue } });
  return result;
}

/** Janela fixa no PostgreSQL: vale para todas as instâncias da API e sobrevive a reinício. */
export async function rateLimit(db: Db, bucket: string, subject: string, limit: number, seconds: number) {
  const key = sha256(`${bucket}:${subject}`);
  const [row] = await db.client.$queryRaw<{ count: number }[]>`
    INSERT INTO rate_limits (key, count, expires_at) VALUES (${key}, 1, now() + make_interval(secs => ${seconds}))
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN rate_limits.expires_at <= now() THEN 1 ELSE rate_limits.count + 1 END,
      expires_at = CASE WHEN rate_limits.expires_at <= now() THEN EXCLUDED.expires_at ELSE rate_limits.expires_at END
    RETURNING count`;
  if (row!.count > limit) {
    throw new ApiException(429, 'RATE_LIMITED', 'Muitas tentativas. Aguarde alguns minutos e tente de novo.');
  }
}

/**
 * Toda conferência de senha por e-mail. O limite curto é por conta e rede: quem erra de propósito não tranca o dono, que está em outra rede.
 * O limite largo por conta freia tentativas espalhadas por muitas redes.
 */
export async function loginLimit(db: Db, email: string, ip: string) {
  await rateLimit(db, 'login-account-ip', `${email}:${ip}`, 10, 900);
  await rateLimit(db, 'login-account', email, 100, 900);
}

export const page = <T extends { id: string }, R>(rows: T[], limit: number, map: (row: T) => R) => ({
  items: rows.slice(0, limit).map(map),
  nextCursor: rows.length > limit ? rows[limit - 1]!.id : null,
});
export const cursorFilter = (cursor?: string) => {
  if (!cursor) return {};
  return { id: { lt: Id.transform(cursor) } };
};
export const iso = (d: Date | null) => d?.toISOString() ?? null;

// ---------- Datas e unidades ----------
/** Dia local "AAAA-MM-DD" de um instante. */
export const localDay = (at: Date, timezone: string) => new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(at);
/** Início do primeiro dia e fim do último, no fuso da empresa. */
export async function dayWindow(tx: Tx, from: string | null, to: string | null, timezone: string) {
  const [row] = await tx.$queryRaw<{ start: Date | null; end: Date | null }[]>`
    SELECT ${from}::date::timestamp AT TIME ZONE ${timezone} AS start, (${to}::date + 1)::timestamp AT TIME ZONE ${timezone} AS end`;
  return row!;
}
export async function validateUnits(tx: Tx, field: string, scope: UnitScope) {
  if (scope === 'all') return;
  const unique = [...new Set(scope)];
  if ((await tx.units.count({ where: { id: { in: unique } } })) !== unique.length) throw invalid(field, 'Unidade não encontrada');
}
