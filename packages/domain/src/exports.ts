/** Exportações CSV. A API dispara a geração ao criar; o worker retoma o que ficou para trás. */
import { EXPORT_LIMIT, type ExportParams, formatHundredths, type SegmentFilter } from '@club/contracts';
import { type Db, Prisma, type Tx } from '@club/db';
import { compileFilter, filterContext, metricsOf, tagsOf } from './segments.ts';

export const EXPORT_HOURS = 24;
const STUCK_MINUTES = 10;
const CHUNK = 500;
const EXPORT_TIMEOUT = 120_000;
/** `units`: escopo do operador que pediu, congelado no pedido. Nulo: todas as unidades. */
export type StoredExport = ExportParams & { units: string[] | null };
type Cell = string | number | null;

/** Planilhas executam células iniciadas por estes sinais como fórmula. O apóstrofo força texto. */
export const csvCell = (value: Cell) => {
  if (value === null) return '';
  const s = typeof value === 'number' ? String(value) : /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[";\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
};
/** BOM e ponto e vírgula: abre direto no Excel em português. */
export type Sheet = { header: string[]; rows: Cell[][] };
export const toCsv = ({ header, rows }: Sheet) => `\uFEFF${[header, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n')}\r\n`;

const money = (cents: number | null) => (cents === null ? null : formatHundredths(cents));
const localTime = (at: Date | null, timezone: string) => at && new Intl.DateTimeFormat('pt-BR', { timeZone: timezone, dateStyle: 'short', timeStyle: 'short' }).format(at).replace(',', '');
class TooManyRows extends Error {}
const guard = <T>(rows: T[]) => {
  if (rows.length > EXPORT_LIMIT) throw new TooManyRows();
  return rows;
};

async function customers(tx: Tx, p: Extract<StoredExport, { kind: 'customers' }>, timezone: string): Promise<Sheet> {
  const segment = p.segmentId ? await tx.segments.findUniqueOrThrow({ where: { id: p.segmentId } }) : null;
  const where = segment ? compileFilter(segment.filter as SegmentFilter, await filterContext(tx, timezone)) : Prisma.sql`TRUE`;
  const ids = guard(await tx.$queryRaw<{ id: string }[]>`SELECT c.id FROM tenant_customers c WHERE c.anonymized_at IS NULL AND ${where} ORDER BY c.id LIMIT ${EXPORT_LIMIT + 1}`).map((r) => r.id);
  const rows: Cell[][] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const people = await tx.tenant_customers.findMany({ where: { id: { in: chunk } }, include: { consents: { where: { purpose: 'marketing', revoked_at: null } } }, orderBy: { id: 'asc' } });
    const tags = await tagsOf(tx, chunk, timezone);
    const metrics = await metricsOf(tx, chunk);
    for (const c of people) {
      const m = metrics.get(c.id)!;
      rows.push([
        c.name, c.phone, c.email, c.status === 'active' ? 'Ativo' : 'Inativo', localTime(c.joined_at, timezone), m.daysSinceActivity, m.activities, m.purchases,
        money(m.spentCents), money(m.averageTicketCents), c.consents.length ? 'Sim' : 'Não', tags.get(c.id)!.map((t) => t.name).join(', '),
      ]);
    }
  }
  return { header: ['Nome', 'Telefone', 'E-mail', 'Situação', 'Entrou em', 'Dias sem atividade', 'Visitas e compras', 'Compras', 'Total gasto (R$)', 'Ticket médio (R$)', 'Aceita promoções', 'Etiquetas'], rows };
}

const PURCHASE_STATUS: Record<string, string> = { confirmed: 'Confirmada', partially_refunded: 'Estornada em parte', refunded: 'Estornada' };
const REFERRAL_STATUS: Record<string, string> = {
  captured: 'Link aberto', associated: 'Cadastro feito', pending: 'Aguardando prazo', qualified: 'Qualificada', rewarded: 'Recompensada', rejected: 'Rejeitada', reversed: 'Revertida',
};
const period = (p: { from: string; to: string }, timezone: string, column: Prisma.Sql) =>
  Prisma.sql`${column} >= ${p.from}::date::timestamp AT TIME ZONE ${timezone} AND ${column} < (${p.to}::date + 1)::timestamp AT TIME ZONE ${timezone}`;

async function purchases(tx: Tx, p: Extract<StoredExport, { kind: 'purchases' }>, timezone: string): Promise<Sheet> {
  const units = p.units ? Prisma.sql`p.unit_id = ANY(${p.units}::uuid[])` : Prisma.sql`TRUE`;
  const rows = guard(await tx.$queryRaw<{ at: Date; unit: string; id: string; customer: string; gross: number; discount: number; credit: number; net: number; refunded: number; status: string; items: string | null }[]>`
    SELECT p.confirmed_at AS at, u.name AS unit, p.id, p.tenant_customer_id AS customer, p.gross_cents::float8 AS gross, p.discount_cents::float8 AS discount, p.credit_cents::float8 AS credit,
      p.net_cents::float8 AS net, coalesce((SELECT sum(r.cash_cents) FROM refunds r WHERE r.purchase_id = p.id), 0)::float8 AS refunded, p.status::text AS status,
      (SELECT string_agg(i.quantity || ' x ' || i.name, '; ' ORDER BY i.id) FROM purchase_items i WHERE i.purchase_id = p.id) AS items
    FROM purchases p JOIN units u ON u.id = p.unit_id WHERE ${period(p, timezone, Prisma.sql`p.confirmed_at`)} AND ${units} ORDER BY p.confirmed_at LIMIT ${EXPORT_LIMIT + 1}`);
  return {
    header: ['Confirmada em', 'Unidade', 'Compra', 'Cliente', 'Valor bruto (R$)', 'Desconto (R$)', 'Cashback usado (R$)', 'Valor cobrado (R$)', 'Devolvido (R$)', 'Situação', 'Itens'],
    rows: rows.map((r) => [localTime(r.at, timezone), r.unit, r.id, r.customer, money(r.gross), money(r.discount), money(r.credit), money(r.net), money(r.refunded), PURCHASE_STATUS[r.status] ?? r.status, r.items ?? '']),
  };
}

async function referralRows(tx: Tx, p: Extract<StoredExport, { kind: 'referrals' }>, timezone: string): Promise<Sheet> {
  const ids = guard(await tx.$queryRaw<{ id: string }[]>`SELECT f.id FROM referrals f WHERE ${period(p, timezone, Prisma.sql`f.created_at`)} ORDER BY f.created_at LIMIT ${EXPORT_LIMIT + 1}`).map((r) => r.id);
  const rows: Cell[][] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const found = await tx.referrals.findMany({ where: { id: { in: ids.slice(i, i + CHUNK) } }, include: { rewards: true, unit: true }, orderBy: { created_at: 'asc' } });
    for (const f of found) {
      const label = (who: string) => f.rewards.filter((r) => r.beneficiary === who && (r.status === 'issued' || r.status === 'kept')).map((r) => r.label).join(', ');
      rows.push([
        localTime(f.created_at, timezone), REFERRAL_STATUS[f.status]!, f.referrer_id, f.referred_id, localTime(f.associated_at, timezone), localTime(f.qualified_at, timezone),
        f.unit?.name ?? null, label('referrer'), label('referred'),
      ]);
    }
  }
  return { header: ['Link aberto em', 'Situação', 'Quem indicou', 'Quem foi indicado', 'Cadastro em', 'Qualificada em', 'Unidade', 'Benefício de quem indicou', 'Benefício de quem foi indicado'], rows };
}

/** Gera um arquivo. Só quem conseguir marcar o pedido como "running" processa: API e worker podem disputar. */
export async function runExport(db: Db, tenantId: string, id: string): Promise<boolean> {
  const stuck = new Date(Date.now() - STUCK_MINUTES * 60_000);
  const claimed = await db.tenant(tenantId, async (tx) => {
    const { count } = await tx.export_jobs.updateMany({
      where: { id, OR: [{ status: 'pending' }, { status: 'running', started_at: { lt: stuck } }] }, data: { status: 'running', started_at: new Date() },
    });
    return count ? tx.export_jobs.findUniqueOrThrow({ where: { id } }) : null;
  });
  if (!claimed) return false;
  try {
    await db.tenant(tenantId, async (tx) => {
      const { timezone } = await tx.tenants.findUniqueOrThrow({ where: { id: tenantId } });
      const p = claimed.params as StoredExport;
      const sheet = p.kind === 'customers' ? await customers(tx, p, timezone) : p.kind === 'purchases' ? await purchases(tx, p, timezone) : await referralRows(tx, p, timezone);
      await tx.export_jobs.update({
        where: { id }, data: { status: 'ready', content: Buffer.from(toCsv(sheet)), rows: sheet.rows.length, expires_at: new Date(Date.now() + EXPORT_HOURS * 3_600_000) },
      });
    }, EXPORT_TIMEOUT);
  } catch (e) {
    await db.tenant(tenantId, (tx) => tx.export_jobs.update({
      where: { id }, data: { status: 'failed', error: e instanceof TooManyRows ? 'too_many_rows' : 'internal' },
    }));
  }
  return true;
}

export async function runPendingExports(db: Db) {
  const stuck = new Date(Date.now() - STUCK_MINUTES * 60_000);
  const jobs = await db.system((tx) => tx.export_jobs.findMany({
    where: { OR: [{ status: 'pending' }, { status: 'running', started_at: { lt: stuck } }] }, orderBy: { created_at: 'asc' }, take: 20, select: { id: true, tenant_id: true },
  }));
  let done = 0;
  for (const j of jobs) if (await runExport(db, j.tenant_id, j.id)) done++;
  return done;
}
