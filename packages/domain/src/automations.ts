/**
 * Motor de automações. O estado durável é o próprio banco: cada varredura pergunta "quem está na condição agora e ainda não tem execução".
 * Assim reinício, atraso da fila ou dois workers não perdem nem repetem nada.
 */
import { type AutomationDefinition, type DryRun, formatCents, type ReferralBenefit, type Variable } from '@club/contracts';
import { type automation_rules, type Db, Prisma, type tenants, type Tx } from '@club/db';
import { grantBenefit } from './benefits.ts';
import { audit, emit } from './index.ts';
import { firstName, formatDay, messageText, queueMessage, WORKER } from './messages.ts';
import { hasFeature } from './plans.ts';
import { ACTIVITY, BIRTHDAY_ON_DAY, compileFilter, filterContext, LAST_ACTIVITY } from './segments.ts';
import { lockCustomer } from './value.ts';

const DAY = 86_400_000;
const MAX_ATTEMPTS = 5;
const BATCH = 200;
export const definitionOf = (r: { definition: unknown }) => r.definition as AutomationDefinition;
type Candidate = { customer_id: string; key: string; context: Record<string, unknown> };
type Scan = { tenantId: string; ruleId: string; definition: AutomationDefinition; timezone: string; since: Date; now: Date };
const ACTIVE = Prisma.sql`c.status = 'active' AND c.anonymized_at IS NULL`;

/** Uma linha por acontecimento: cliente, chave única de execução e valores para o texto. O alias `c` é o cliente. */
function events({ ruleId, definition: { trigger: t, benefit }, timezone, since, now }: Scan): Prisma.Sql {
  const key = (id: Prisma.Sql) => Prisma.sql`${`${ruleId}:`}::text || ${id}`;
  const within = (at: Prisma.Sql) => Prisma.sql`${at} >= ${since} AND ${at} <= ${now}`;
  const none = Prisma.sql`'{}'::jsonb`;
  switch (t.type) {
    case 'customer_joined': return Prisma.sql`SELECT c.id AS customer_id, ${key(Prisma.sql`c.id`)} AS key, ${none} AS context FROM tenant_customers c WHERE ${ACTIVE} AND ${within(Prisma.sql`c.joined_at`)}`;
    case 'activity': case 'returned': {
      const type = t.type === 'activity' ? t.event : 'any';
      // Compra que também registrou visita é um acontecimento só, exceto quando o gatilho pede visitas.
      const visits = Prisma.sql`SELECT v.id, v.tenant_customer_id, v.unit_id, v.occurred_at AS at FROM visits v WHERE v.cancelled_at IS NULL AND ${within(Prisma.sql`v.occurred_at`)} ${type === 'any' ? Prisma.sql`AND v.purchase_id IS NULL` : Prisma.empty}`;
      const purchases = Prisma.sql`SELECT p.id, p.tenant_customer_id, p.unit_id, p.confirmed_at FROM purchases p WHERE ${within(Prisma.sql`p.confirmed_at`)} AND p.status <> 'refunded'`;
      const source = type === 'visit' ? visits : type === 'purchase' ? Prisma.sql`SELECT id, tenant_customer_id, unit_id, confirmed_at AS at FROM (${purchases}) z` : Prisma.sql`${visits} UNION ALL ${purchases}`;
      const gap = t.type === 'returned' ? Prisma.sql`AND (SELECT max(s.at) FROM ${ACTIVITY} s WHERE s.at < e.at) <= e.at - make_interval(days => ${t.days}::int)` : Prisma.empty;
      return Prisma.sql`SELECT c.id AS customer_id, ${key(Prisma.sql`e.id`)} AS key, jsonb_build_object('unidade', u.name) AS context
        FROM (${source}) e JOIN tenant_customers c ON c.id = e.tenant_customer_id JOIN units u ON u.id = e.unit_id WHERE ${ACTIVE} ${gap}`;
    }
    // A chave carrega a última atividade: uma execução por período parado. Só voltar e parar de novo rearma. Quem nunca veio conta do cadastro.
    case 'inactive': return Prisma.sql`SELECT c.id AS customer_id, ${key(Prisma.sql`c.id || ':' || floor(extract(epoch FROM l.at))::bigint`)} AS key, ${none} AS context
      FROM tenant_customers c, LATERAL (SELECT coalesce(${LAST_ACTIVITY}, c.joined_at) AS at) l WHERE ${ACTIVE} AND l.at <= ${now}::timestamptz - make_interval(days => ${t.days}::int)`;
    case 'near_reward': return Prisma.sql`SELECT c.id AS customer_id, ${key(Prisma.sql`y.id`)} AS key, jsonb_build_object('missing', y.target - y.progress, 'beneficio', w.reward_snapshot->>'name') AS context
      FROM stamp_cycles y JOIN loyalty_accounts a ON a.id = y.account_id JOIN tenant_customers c ON c.id = a.tenant_customer_id JOIN program_versions w ON w.id = y.program_version_id
      WHERE ${ACTIVE} AND a.program_id = ${t.programId}::uuid AND y.status = 'open' AND y.progress > 0 AND (y.expires_at IS NULL OR y.expires_at > ${now}) AND y.target - y.progress <= ${t.missing}::int`;
    // Cartão que recebeu carimbo de automação não dispara outra automação com benefício: impede uma regra de alimentar a outra.
    case 'reward_earned': return Prisma.sql`SELECT c.id AS customer_id, ${key(Prisma.sql`g.id`)} AS key, jsonb_build_object('beneficio', g.reward_snapshot->>'name', 'expires', g.expires_at) AS context
      FROM reward_grants g JOIN tenant_customers c ON c.id = g.tenant_customer_id WHERE ${ACTIVE} AND g.cycle_id IS NOT NULL AND ${within(Prisma.sql`g.granted_at`)}
        ${benefit.kind === 'none' ? Prisma.empty : Prisma.sql`AND NOT EXISTS (SELECT 1 FROM benefit_ledger b WHERE b.cycle_id = g.cycle_id AND b.automation_run_id IS NOT NULL)`}`;
    // Tudo que vence no mesmo dia vira um aviso só.
    case 'benefit_expiring': return Prisma.sql`SELECT c.id AS customer_id, ${key(Prisma.sql`c.id || ':' || x.day`)} AS key, jsonb_build_object('items', jsonb_agg(jsonb_build_object('kind', x.kind, 'name', x.name, 'amount', x.amount) ORDER BY x.kind, x.name), 'expires', min(x.at)) AS context
      FROM (
        SELECT g.tenant_customer_id, 'reward' AS kind, g.reward_snapshot->>'name' AS name, 1::float8 AS amount, g.expires_at AS at, (g.expires_at AT TIME ZONE ${timezone})::date AS day
        FROM reward_grants g WHERE g.status = 'available' AND g.expires_at > ${now} AND g.expires_at <= ${now}::timestamptz + make_interval(days => ${t.days}::int)
        UNION ALL
        SELECT a.tenant_customer_id, p.type::text, p.name, sum(l.remaining - l.reserved)::float8, min(l.expires_at), (l.expires_at AT TIME ZONE ${timezone})::date
        FROM benefit_lots l JOIN loyalty_accounts a ON a.id = l.account_id JOIN programs p ON p.id = a.program_id
        WHERE l.remaining > l.reserved AND l.expires_at > ${now} AND l.expires_at <= ${now}::timestamptz + make_interval(days => ${t.days}::int) GROUP BY 1, 2, 3, 6
      ) x JOIN tenant_customers c ON c.id = x.tenant_customer_id WHERE ${ACTIVE} GROUP BY c.id, x.day`;
    case 'referral_qualified': return Prisma.sql`SELECT c.id AS customer_id, ${key(Prisma.sql`f.id`)} AS key, ${none} AS context
      FROM referrals f JOIN tenant_customers c ON c.id = f.referrer_id WHERE ${ACTIVE} AND f.status IN ('qualified', 'rewarded') AND ${within(Prisma.sql`f.qualified_at`)}`;
    // Chave por empresa, cliente e ano: trocar a regra ou corrigir a data de nascimento não repete no mesmo ano.
    case 'birthday': return Prisma.sql`SELECT c.id AS customer_id, 'birthday:' || c.id || ':' || to_char(d.day, 'YYYY') AS key, ${none} AS context
      FROM tenant_customers c, LATERAL (SELECT (${now}::timestamptz AT TIME ZONE ${timezone})::date + ${t.daysBefore}::int AS day) d WHERE ${ACTIVE} AND c.birth_date IS NOT NULL AND ${BIRTHDAY_ON_DAY}`;
  }
}

/** Acontecimentos que atendem às condições. `fresh`: só os que ainda não foram executados. */
async function matching(tx: Tx, scan: Scan, fresh: boolean): Promise<Prisma.Sql> {
  const { conditions } = scan.definition;
  const filter = conditions ? compileFilter(conditions, await filterContext(tx, scan.timezone)) : null;
  const pending = Prisma.sql`NOT EXISTS (SELECT 1 FROM automation_runs r WHERE r.tenant_id = ${scan.tenantId}::uuid AND r.execution_key = q.key AND (r.status <> 'failed' OR r.attempts >= ${MAX_ATTEMPTS} OR r.next_attempt_at > ${scan.now}))`;
  return Prisma.sql`SELECT q.customer_id, q.key, q.context FROM (${events(scan)}) q WHERE ${fresh ? pending : Prisma.sql`TRUE`} ${filter ? Prisma.sql`AND EXISTS (SELECT 1 FROM tenant_customers c WHERE c.id = q.customer_id AND ${filter})` : Prisma.empty}`;
}

/** Textos das variáveis a partir do acontecimento. */
function valuesOf(context: Record<string, unknown>, timezone: string): Partial<Record<Variable, string>> {
  const values: Partial<Record<Variable, string>> = {};
  if (typeof context.unidade === 'string') values.unidade = context.unidade;
  if (typeof context.beneficio === 'string') values.beneficio = context.beneficio;
  if (typeof context.missing === 'number') values.faltam = `${context.missing} ${context.missing === 1 ? 'carimbo' : 'carimbos'}`;
  if (Array.isArray(context.items)) {
    values.beneficio = (context.items as { kind: string; name: string; amount: number }[]).slice(0, 5)
      .map((i) => (i.kind === 'reward' ? i.name : i.kind === 'points' ? `${i.amount.toLocaleString('pt-BR')} ${i.amount === 1 ? 'ponto' : 'pontos'}` : `${formatCents(i.amount)} de cashback`)).join(', ');
  }
  if ('expires' in context) values.data = typeof context.expires === 'string' ? formatDay(new Date(context.expires), timezone) : 'prazo indeterminado';
  return values;
}

/** Executa um acontecimento inteiro em uma transação: registro, benefício, etiqueta e mensagem na fila. */
async function execute(tx: Tx, rule: automation_rules, candidate: Candidate, timezone: string, now: Date): Promise<'done' | 'skipped' | null> {
  const customer = await lockCustomer(tx, candidate.customer_id);
  if (customer?.status !== 'active') return null;
  const definition = definitionOf(rule);
  // Regra depois do cliente: a pausa espera a execução em curso, e o limite mensal não é ultrapassado em paralelo.
  await tx.$queryRaw`SELECT id FROM automation_rules WHERE id = ${rule.id}::uuid FOR UPDATE`;
  const current = await tx.automation_rules.findUniqueOrThrow({ where: { id: rule.id } });
  if (current.status !== 'active' || current.version !== rule.version) return null;
  const where = { tenant_id_execution_key: { tenant_id: rule.tenant_id, execution_key: candidate.key } };
  const previous = await tx.automation_runs.findUnique({ where });
  if (previous && previous.status !== 'failed') return null;

  const finish = { status: 'done' as const, reason: null, finished_at: now, next_attempt_at: null };
  const run = previous
    ? await tx.automation_runs.update({ where, data: { ...finish, rule_version: rule.version, attempts: { increment: 1 } } })
    : await tx.automation_runs.create({
      data: { ...finish, tenant_id: rule.tenant_id, rule_id: rule.id, rule_version: rule.version, tenant_customer_id: customer.id, trigger_event: definition.trigger.type, execution_key: candidate.key, context: candidate.context as Prisma.InputJsonObject, created_at: now },
    });
  const skip = async (reason: string) => {
    await tx.automation_runs.update({ where: { id: run.id }, data: { status: 'skipped', reason } });
    return 'skipped' as const;
  };
  const limit = await overLimit(tx, definition, rule.id, customer.id, run.id, timezone, now);
  if (limit) return skip(limit);

  const values = valuesOf(candidate.context, timezone);
  const result: Record<string, string | boolean> = {};
  if (definition.benefit.kind !== 'none') {
    const reason = await grantBenefit(tx, definition.benefit, {
      tenantId: rule.tenant_id, customerId: customer.id, unitId: null, actor: WORKER, reason: `Automação: ${rule.name}`, key: `automation:${run.id}`, origin: { automationRunId: run.id },
    });
    // Sem o benefício prometido, a mensagem que fala dele também não sai.
    if (reason) return skip(reason);
    const { label, code } = await describeGrant(tx, definition.benefit, run.id);
    result.benefit = label;
    values.beneficio ??= label;
    if (code) values.cupom = code;
  }
  if (definition.tagId) {
    const tag = await tx.customer_tags.findUnique({ where: { id: definition.tagId } });
    result.tag = tag?.status === 'active' && tag.rule === null;
    if (result.tag) await tx.tag_assignments.createMany({ data: { tenant_id: rule.tenant_id, tag_id: definition.tagId, tenant_customer_id: customer.id }, skipDuplicates: true });
  }
  if (definition.templateId) {
    const template = await tx.message_templates.findUniqueOrThrow({ where: { id: definition.templateId } });
    await queueMessage(tx, {
      tenantId: rule.tenant_id, customerId: customer.id, templateId: template.id, purpose: template.category, key: `automation:${run.id}`, runId: run.id, variables: values, now,
      expiresAt: new Date(now.getTime() + (definition.trigger.type === 'birthday' ? 1 : 3) * DAY),
    });
  }
  await tx.automation_runs.update({ where: { id: run.id }, data: { result } });
  await audit(tx, WORKER, { tenantId: rule.tenant_id, action: 'automation.executed', resource: 'automation_runs', resourceId: run.id, data: { ruleId: rule.id, version: rule.version, benefit: definition.benefit.kind } });
  await emit(tx, rule.tenant_id, 'automation.executed', { runId: run.id, ruleId: rule.id, customerId: customer.id });
  return 'done';
}

async function overLimit(tx: Tx, d: AutomationDefinition, ruleId: string, customerId: string, runId: string, timezone: string, now: Date) {
  const mine = { rule_id: ruleId, tenant_customer_id: customerId, status: 'done' as const, id: { not: runId } };
  if (d.cooldownDays && (await tx.automation_runs.count({ where: { ...mine, created_at: { gt: new Date(now.getTime() - d.cooldownDays * DAY) } } }))) return 'cooldown';
  if (d.maxPerCustomer && (await tx.automation_runs.count({ where: mine })) >= d.maxPerCustomer) return 'customer_limit';
  if (d.maxPerMonth) {
    const [row] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM automation_runs WHERE rule_id = ${ruleId}::uuid AND status = 'done' AND id <> ${runId}::uuid
      AND created_at >= date_trunc('month', ${now}::timestamptz AT TIME ZONE ${timezone}) AT TIME ZONE ${timezone}`;
    if (row!.n >= d.maxPerMonth) return 'monthly_limit';
  }
  return null;
}

async function describeGrant(tx: Tx, b: ReferralBenefit, runId: string): Promise<{ label: string; code?: string }> {
  switch (b.kind) {
    case 'stamps': return { label: `${b.amount} ${b.amount === 1 ? 'carimbo' : 'carimbos'}` };
    case 'points': return { label: `${b.amount.toLocaleString('pt-BR')} ${b.amount === 1 ? 'ponto' : 'pontos'}` };
    case 'cashback': return { label: `${formatCents(b.amount)} de cashback` };
    case 'reward': return { label: (await tx.rewards.findUniqueOrThrow({ where: { id: b.rewardId } })).name };
    case 'coupon': { const coupon = await tx.coupons.findFirstOrThrow({ where: { automation_run_id: runId }, include: { campaign: true } }); return { label: coupon.campaign.name, code: coupon.code }; }
    case 'none': return { label: '' };
  }
}

const scanOf = (rule: automation_rules, tenant: Pick<tenants, 'timezone'>, since: Date, now: Date): Scan => ({ tenantId: rule.tenant_id, ruleId: rule.id, definition: definitionOf(rule), timezone: tenant.timezone, since, now });

/** Varre as regras ativas. Falha em um cliente não para os demais e é tentada de novo com espera crescente. */
export async function runAutomations(db: Db, now = new Date()) {
  const totals = { done: 0, skipped: 0, failed: 0 };
  const rules = await db.system((tx) => tx.$queryRaw<(automation_rules & { timezone: string })[]>`
    SELECT r.*, t.timezone FROM automation_rules r JOIN tenants t ON t.id = r.tenant_id WHERE r.status = 'active' AND t.status IN ('trial', 'active') AND ${hasFeature('automations')} ORDER BY r.id`);
  for (const rule of rules) {
    const { startsOn, endsOn } = definitionOf(rule);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: rule.timezone }).format(now);
    if ((startsOn && today < startsOn) || (endsOn && today > endsOn)) continue;
    // Três dias cobrem uma parada longa do worker sem ressuscitar acontecimentos antigos.
    const since = new Date(Math.max(rule.activated_at!.getTime(), now.getTime() - 3 * DAY));
    const candidates = await db.tenant(rule.tenant_id, async (tx) => tx.$queryRaw<Candidate[]>`${await matching(tx, scanOf(rule, rule, since, now), true)} ORDER BY q.key LIMIT ${BATCH}`);
    for (const candidate of candidates) {
      try {
        const result = await db.tenant(rule.tenant_id, (tx) => execute(tx, rule, candidate, rule.timezone, now));
        if (result) totals[result]++;
      } catch (error) {
        totals.failed++;
        await db.tenant(rule.tenant_id, (tx) => recordFailure(tx, rule, candidate, error as Error & { code?: string }, now));
      }
    }
  }
  return totals;
}

async function recordFailure(tx: Tx, rule: automation_rules, candidate: Candidate, error: Error & { code?: string }, now: Date) {
  // Só tipo e código: a mensagem do erro pode ter dados pessoais.
  const reason = `${error.name}${error.code ? `:${error.code}` : ''}`.slice(0, 100);
  const where = { tenant_id_execution_key: { tenant_id: rule.tenant_id, execution_key: candidate.key } };
  const previous = await tx.automation_runs.findUnique({ where });
  if (previous && previous.status !== 'failed') return;
  const attempts = (previous?.attempts ?? 0) + 1;
  const data = { status: 'failed' as const, reason, attempts, next_attempt_at: new Date(now.getTime() + 60_000 * 4 ** (attempts - 1)) };
  await tx.automation_runs.upsert({
    where, update: data,
    create: { ...data, tenant_id: rule.tenant_id, rule_id: rule.id, rule_version: rule.version, tenant_customer_id: candidate.customer_id, trigger_event: definitionOf(rule).trigger.type, execution_key: candidate.key, context: candidate.context as Prisma.InputJsonObject, created_at: now },
  });
}

const STATE_TRIGGERS = ['inactive', 'near_reward', 'benefit_expiring', 'birthday'];
/** Mostra quem seria atingido. Só lê: não grava, não concede e não envia. */
export async function dryRunAutomation(tx: Tx, rule: automation_rules, tenant: tenants, cardUrl: string, sampleBenefit: string | null, now = new Date()): Promise<Omit<DryRun, 'warnings'>> {
  const definition = definitionOf(rule);
  const state = STATE_TRIGGERS.includes(definition.trigger.type);
  const query = await matching(tx, scanOf(rule, tenant, new Date(now.getTime() - 30 * DAY), now), state);
  const consent = Prisma.sql`EXISTS (SELECT 1 FROM consents k WHERE k.tenant_customer_id = m.customer_id AND k.purpose = 'marketing' AND k.revoked_at IS NULL)`;
  const [totals] = await tx.$queryRaw<{ matches: number; customers: number; blocked: number }[]>`
    SELECT count(*)::int AS matches, count(DISTINCT m.customer_id)::int AS customers, count(DISTINCT m.customer_id) FILTER (WHERE NOT ${consent})::int AS blocked FROM (${query}) m`;
  const rows = await tx.$queryRaw<(Candidate & { name: string; consent: boolean; off: Date | null; confirmed: boolean })[]>`
    SELECT m.*, n.name, ${consent} AS consent, n.notifications_off_at AS off, n.confirmed_at IS NOT NULL AS confirmed FROM (${query}) m JOIN tenant_customers n ON n.id = m.customer_id ORDER BY m.key DESC LIMIT 5`;
  const template = definition.templateId ? await tx.message_templates.findUnique({ where: { id: definition.templateId } }) : null;
  const marketing = template?.category === 'marketing';
  return {
    basis: state ? 'now' : 'history', matches: totals!.matches, customers: totals!.customers, withoutConsent: marketing ? totals!.blocked : 0,
    sample: rows.map((r) => {
      const values = { ...(sampleBenefit && { beneficio: sampleBenefit, cupom: 'CODIGO' }), ...valuesOf(r.context, tenant.timezone) };
      return {
        id: r.customer_id, name: r.name, text: template && messageText(template.body, template.category, values, firstName(r.name), tenant.name, `${cardUrl}/c/${tenant.public_code}`),
        blocked: !template ? null : !r.confirmed ? 'customer_unconfirmed' : marketing ? (r.consent ? null : 'no_consent') : r.off ? 'notifications_off' : null,
      };
    }),
  };
}
