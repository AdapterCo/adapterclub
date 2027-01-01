/**
 * Compila filtros tipados em SQL parametrizado sobre `tenant_customers c`.
 * O texto da consulta vem só deste arquivo: do filtro saem apenas parâmetros, já validados pelo schema.
 */
import type { CustomerMetrics, SegmentCondition, SegmentFilter, TagRef } from '@club/contracts';
import { Prisma, type Tx } from '@club/db';

type Compare = 'gte' | 'lte';
const OP: Record<Compare, Prisma.Sql> = { gte: Prisma.sql`>=`, lte: Prisma.sql`<=` };

/** Visitas sem compra e compras não estornadas por inteiro. Compra que registrou visita conta uma vez. */
export const ACTIVITY = Prisma.sql`(
  SELECT v.occurred_at AS at, v.unit_id FROM visits v WHERE v.tenant_id = c.tenant_id AND v.tenant_customer_id = c.id AND v.purchase_id IS NULL AND v.cancelled_at IS NULL
  UNION ALL
  SELECT p.confirmed_at, p.unit_id FROM purchases p WHERE p.tenant_id = c.tenant_id AND p.tenant_customer_id = c.id AND p.confirmed_at IS NOT NULL AND p.status <> 'refunded')`;
const SALES = Prisma.sql`(
  SELECT p.confirmed_at AS at, p.net_cents - coalesce((SELECT sum(r.cash_cents) FROM refunds r WHERE r.tenant_id = p.tenant_id AND r.purchase_id = p.id), 0) AS cents
  FROM purchases p WHERE p.tenant_id = c.tenant_id AND p.tenant_customer_id = c.id AND p.confirmed_at IS NOT NULL AND p.status <> 'refunded')`;
const since = (days: number | null) => (days === null ? Prisma.sql`TRUE` : Prisma.sql`s.at >= now() - make_interval(days => ${days}::int)`);
export const LAST_ACTIVITY = Prisma.sql`(SELECT max(s.at) FROM ${ACTIVITY} s)`;
const daysSince = (at: Prisma.Sql) => Prisma.sql`floor(extract(epoch FROM now() - ${at}) / 86400)`;

/** `d.day` é o aniversário do cliente? Quem nasceu em 29/02 é lembrado em 28 nos anos comuns. */
export const BIRTHDAY_ON_DAY = Prisma.sql`(to_char(d.day, 'MM-DD') = to_char(c.birth_date, 'MM-DD')
  OR (to_char(c.birth_date, 'MM-DD') = '02-29' AND to_char(d.day, 'MM-DD') = '02-28' AND to_char(d.day + 1, 'MM-DD') = '03-01'))`;

export type FilterContext = { timezone: string; tags: Map<string, SegmentFilter | null> };

export async function filterContext(tx: Tx, timezone: string): Promise<FilterContext> {
  const tags = await tx.customer_tags.findMany({ where: { status: 'active' } });
  return { timezone, tags: new Map(tags.map((t) => [t.id, t.rule as SegmentFilter | null])) };
}

function compileCondition(c: SegmentCondition, ctx: FilterContext): Prisma.Sql {
  switch (c.field) {
    // Quem nunca veio conta a partir do cadastro.
    case 'daysSinceActivity': return Prisma.sql`${daysSince(Prisma.sql`coalesce(${LAST_ACTIVITY}, c.joined_at)`)} ${OP[c.op]} ${c.value}::int`;
    case 'membershipDays': return Prisma.sql`${daysSince(Prisma.sql`c.joined_at`)} ${OP[c.op]} ${c.value}::int`;
    case 'frequency': return Prisma.sql`(SELECT count(*) FROM ${ACTIVITY} s WHERE ${since(c.withinDays)}) ${OP[c.op]} ${c.value}::int`;
    case 'spentCents': return Prisma.sql`(SELECT coalesce(sum(s.cents), 0) FROM ${SALES} s WHERE ${since(c.withinDays)}) ${OP[c.op]} ${c.value}::int`;
    // Sem compra não há ticket: a comparação fica nula e o cliente não entra.
    case 'averageTicketCents': return Prisma.sql`(SELECT sum(s.cents) / nullif(count(*), 0) FROM ${SALES} s WHERE ${since(c.withinDays)}) ${OP[c.op]} ${c.value}::int`;
    case 'birthdayInDays': return Prisma.sql`EXISTS (
      SELECT 1 FROM generate_series(0, ${c.value}::int) n, LATERAL (SELECT (now() AT TIME ZONE ${ctx.timezone})::date + n AS day) d WHERE ${BIRTHDAY_ON_DAY})`;
    case 'stampsToReward': return Prisma.sql`EXISTS (
      SELECT 1 FROM stamp_cycles y JOIN loyalty_accounts a ON a.id = y.account_id
      WHERE a.tenant_id = c.tenant_id AND a.tenant_customer_id = c.id AND a.program_id = ${c.programId}::uuid AND y.status = 'open'
        AND (y.expires_at IS NULL OR y.expires_at > now()) AND y.target - y.progress <= ${c.value}::int)`;
    case 'balance': return Prisma.sql`(
      SELECT coalesce(sum(l.remaining - l.reserved), 0) FROM benefit_lots l JOIN loyalty_accounts a ON a.id = l.account_id
      WHERE a.tenant_id = c.tenant_id AND a.tenant_customer_id = c.id AND a.program_id = ${c.programId}::uuid
        AND l.available_at <= now() AND (l.expires_at IS NULL OR l.expires_at > now())) ${OP[c.op]} ${c.value}::int`;
    case 'unit': {
      const visited = Prisma.sql`EXISTS (SELECT 1 FROM ${ACTIVITY} s WHERE s.unit_id = ANY(${c.value}::uuid[]))`;
      return c.op === 'in' ? visited : Prisma.sql`NOT ${visited}`;
    }
    case 'tag': {
      const manual = c.value.filter((id) => ctx.tags.get(id) === null);
      const rules = c.value.flatMap((id) => ctx.tags.get(id) ?? []);
      const has = Prisma.sql`(${Prisma.join([
        Prisma.sql`EXISTS (SELECT 1 FROM tag_assignments t WHERE t.tenant_id = c.tenant_id AND t.tenant_customer_id = c.id AND t.tag_id = ANY(${manual}::uuid[]))`,
        ...rules.map((r) => compileFilter(r, ctx)),
      ], ' OR ')})`;
      return c.op === 'in' ? has : Prisma.sql`NOT ${has}`;
    }
    case 'status': return Prisma.sql`c.status = ${c.value}::active_status`;
    case 'marketing': {
      const granted = Prisma.sql`EXISTS (SELECT 1 FROM consents k WHERE k.tenant_id = c.tenant_id AND k.tenant_customer_id = c.id AND k.purpose = 'marketing' AND k.revoked_at IS NULL)`;
      return c.value ? granted : Prisma.sql`NOT ${granted}`;
    }
  }
}

const combine = (parts: Prisma.Sql[], match: 'all' | 'any') => Prisma.sql`(${Prisma.join(parts, match === 'all' ? ' AND ' : ' OR ')})`;
export const compileFilter = (filter: SegmentFilter, ctx: FilterContext): Prisma.Sql =>
  combine(filter.groups.map((g) => combine(g.conditions.map((c) => Prisma.sql`coalesce(${compileCondition(c, ctx)}, FALSE)`), g.match)), filter.match);

export async function countCustomers(tx: Tx, where: Prisma.Sql): Promise<number> {
  const [row] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM tenant_customers c WHERE c.anonymized_at IS NULL AND ${where}`;
  return row!.n;
}

/** O cliente atende ao segmento agora? Segmento arquivado não aceita ninguém. */
export async function inSegment(tx: Tx, segmentId: string, customerId: string, timezone: string): Promise<boolean> {
  const segment = await tx.segments.findUnique({ where: { id: segmentId } });
  if (segment?.status !== 'active') return false;
  const where = compileFilter(segment.filter as SegmentFilter, await filterContext(tx, timezone));
  return (await countCustomers(tx, Prisma.sql`c.id = ${customerId}::uuid AND ${where}`)) === 1;
}

/** Etiquetas manuais e automáticas de cada cliente, calculadas na hora. */
export async function tagsOf(tx: Tx, customerIds: string[], timezone: string): Promise<Map<string, TagRef[]>> {
  const result = new Map(customerIds.map((id): [string, TagRef[]] => [id, []]));
  if (!customerIds.length) return result;
  const manual = await tx.tag_assignments.findMany({ where: { tenant_customer_id: { in: customerIds }, tag: { status: 'active', rule: { equals: Prisma.AnyNull } } }, include: { tag: true }, orderBy: { tag: { name: 'asc' } } });
  for (const a of manual) result.get(a.tenant_customer_id)!.push({ id: a.tag_id, name: a.tag.name, automatic: false });
  const automatic = await tx.customer_tags.findMany({ where: { status: 'active', NOT: { rule: { equals: Prisma.AnyNull } } }, orderBy: { name: 'asc' } });
  const ctx = { timezone, tags: new Map<string, SegmentFilter | null>() };
  for (const tag of automatic) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT c.id FROM tenant_customers c WHERE c.id = ANY(${customerIds}::uuid[]) AND c.anonymized_at IS NULL AND ${compileFilter(tag.rule as SegmentFilter, ctx)}`;
    for (const { id } of rows) result.get(id)!.push({ id: tag.id, name: tag.name, automatic: true });
  }
  return result;
}

export async function metricsOf(tx: Tx, customerIds: string[]): Promise<Map<string, CustomerMetrics>> {
  const rows = await tx.$queryRaw<(CustomerMetrics & { id: string })[]>`
    SELECT c.id, ${daysSince(LAST_ACTIVITY)}::int AS "daysSinceActivity",
      (SELECT count(*) FROM ${ACTIVITY} s)::int AS activities,
      (SELECT count(*) FROM ${ACTIVITY} s WHERE ${since(365)})::int AS "activitiesLastYear",
      (SELECT count(*) FROM visits v WHERE v.tenant_id = c.tenant_id AND v.tenant_customer_id = c.id AND v.cancelled_at IS NULL)::int AS visits,
      (SELECT count(*) FROM ${SALES} s)::int AS purchases,
      (SELECT coalesce(sum(s.cents), 0) FROM ${SALES} s)::float8 AS "spentCents",
      (SELECT coalesce(sum(s.cents), 0) FROM ${SALES} s WHERE ${since(365)})::float8 AS "spentLastYearCents",
      (SELECT floor(sum(s.cents) / nullif(count(*), 0)) FROM ${SALES} s)::float8 AS "averageTicketCents"
    FROM tenant_customers c WHERE c.id = ANY(${customerIds}::uuid[])`;
  return new Map(rows.map(({ id, ...metrics }) => [id, metrics]));
}
