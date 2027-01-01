/** Sessões e autorização. Toda rota precisa declarar o acesso: sem decorator, é negada. */
import { type CanActivate, createParamDecorator, type ExecutionContext, Inject, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { effectivePermissions, type Feature, FEATURE_LABEL, type IntegrationScope, type Permission, type Role } from '@club/contracts';
import { Db, type integrations, type tenants } from '@club/db';
import { entitlements } from '@club/domain';
import type { Request, Response } from 'express';
import { Mfa, ownerNeedsMfa, platformNeedsMfa } from './mfa.ts';
import { type Actor, ApiException, audit, ENV, type Env, forbidden, newToken, rateLimit, sha256 } from './core.ts';

export type Kind = 'staff' | 'customer';
type Rule =
  | { kind: 'public' }
  | { kind: 'webhook' }
  | { kind: 'staff'; permissions?: Permission[]; tenant: boolean; platform?: boolean }
  | { kind: 'customer' }
  | { kind: 'integration'; scope: IntegrationScope | null };

const ACCESS = 'access';
const FEATURE = 'feature';
const SUSPENDED = 'suspended';
/** Sem sessão. */
export const Public = () => SetMetadata<string, Rule>(ACCESS, { kind: 'public' });
/** Chamado por um provedor externo, sem Origin nem sessão. A rota precisa conferir a assinatura. */
export const Webhook = () => SetMetadata<string, Rule>(ACCESS, { kind: 'webhook' });
/** Operador com sessão, mesmo sem empresa selecionada. */
export const StaffSession = () => SetMetadata<string, Rule>(ACCESS, { kind: 'staff', tenant: false });
/** Operador com empresa ativa e todas as permissões listadas. */
export const Staff = (...permissions: Permission[]) => SetMetadata<string, Rule>(ACCESS, { kind: 'staff', tenant: true, permissions });
export const Platform = () => SetMetadata<string, Rule>(ACCESS, { kind: 'staff', tenant: false, platform: true });
export const Customer = () => SetMetadata<string, Rule>(ACCESS, { kind: 'customer' });
/** Chave de integração no cabeçalho Authorization. Sem escopo, a rota confere o que o conteúdo pede. */
export const Integration = (scope: IntegrationScope | null = null) => SetMetadata<string, Rule>(ACCESS, { kind: 'integration', scope });
/** Recurso do plano exigido para gravar. Consultar o que já existe continua permitido. */
export const Requires = (feature: Feature) => SetMetadata<string, Feature>(FEATURE, feature);
/** Continua disponível com a empresa suspensa: exportar, atender ao titular dos dados e regularizar a assinatura. */
export const WhileSuspended = () => SetMetadata(SUSPENDED, true);

export type StaffSessionCtx = { sessionId: string; staffId: string; expiresAt: Date; activeTenantId: string | null; actor: Actor };
export type TenantCtx = StaffSessionCtx & {
  tenantId: string; tenantName: string; timezone: string; tenantStatus: string; publicationStatus: string; publicCode: string;
  membershipId: string; role: Role; permissions: Set<Permission>; allUnits: boolean; unitIds: string[]; features: Set<Feature>;
  /** Consulta da plataforma com motivo e prazo: só leitura. */
  support?: { id: string; expiresAt: Date };
};
/** Contexto de operação de uma integração. `staffId` guarda o id dela: é quem assina visitas, compras e reservas. */
export type IntegrationCtx = TenantCtx & { integrationId: string; test: boolean; scopes: Set<IntegrationScope> };
export type CustomerCtx = { sessionId: string; customerId: string; actor: Actor };

export type ClubRequest = Request & { requestId: string; club?: StaffSessionCtx | TenantCtx | CustomerCtx };
export const Ctx = createParamDecorator((_: unknown, c: ExecutionContext) => c.switchToHttp().getRequest<ClubRequest>().club);
export const RequestId = createParamDecorator((_: unknown, c: ExecutionContext) => c.switchToHttp().getRequest<ClubRequest>().requestId);
export const IdempotencyKey = createParamDecorator((_: unknown, c: ExecutionContext) => {
  const key = c.switchToHttp().getRequest<ClubRequest>().header('idempotency-key');
  if (!key || !/^[\w-]{8,100}$/.test(key)) {
    throw new ApiException(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Envie o cabeçalho Idempotency-Key (8 a 100 caracteres).');
  }
  return key;
});

/** Confere o escopo de unidade. Chamar no serviço, em toda mutação com unidade. */
export function assertUnit(ctx: TenantCtx, unitId: string) {
  if (!ctx.allUnits && !ctx.unitIds.includes(unitId)) throw forbidden('Você não atua nesta unidade.');
}

/** Para rotas em que só parte das ações depende do plano, como ativar mas não pausar. */
export function requireFeature(ctx: Pick<TenantCtx, 'features'>, feature: Feature) {
  if (!ctx.features.has(feature)) throw new ApiException(403, 'PLAN_FEATURE', `O plano atual não inclui ${FEATURE_LABEL[feature]}. Veja as opções em Assinatura.`);
}

const DAY = 86_400_000;
const LIFETIME = { staff: { idle: 12 * 3_600_000, absolute: 30 * DAY }, customer: { idle: 30 * DAY, absolute: 180 * DAY } };
/** Sem código por mensagem, perder a sessão obriga a voltar à loja: ela dura mais e se renova com o uso. */
const DEVICE = { idle: 365 * DAY, absolute: 5 * 365 * DAY };

@Injectable()
export class Sessions {
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env) {}

  private lifetime(kind: Kind) {
    return kind === 'customer' && this.env.OTP_PROVIDER === 'off' ? DEVICE : LIFETIME[kind];
  }
  private get secure() {
    return this.env.API_URL.startsWith('https://');
  }
  cookieName(kind: Kind) {
    return `${this.secure ? '__Host-' : ''}club_${kind}`;
  }
  private setCookie(res: Response, kind: Kind, token: string, expires: Date) {
    // Sem Domain: o cookie fica só no host da API e não vaza para os outros subdomínios.
    res.cookie(this.cookieName(kind), token, { httpOnly: true, secure: this.secure, sameSite: 'lax', path: '/', expires });
  }

  async create(res: Response, kind: Kind, subjectId: string, activeTenantId?: string) {
    const token = newToken();
    const now = Date.now();
    const { idle, absolute } = this.lifetime(kind);
    const expires = new Date(now + idle);
    await this.db.client.auth_sessions.create({
      data: {
        ...(kind === 'staff' ? { staff_id: subjectId } : { customer_id: subjectId }),
        active_tenant_id: activeTenantId ?? null, token_hash: sha256(token),
        expires_at: expires, absolute_expires_at: new Date(now + absolute),
      },
    });
    this.setCookie(res, kind, token, expires);
  }

  async find(req: Request, kind: Kind) {
    const token: unknown = (req.cookies as Record<string, unknown> | undefined)?.[this.cookieName(kind)];
    if (typeof token !== 'string') return null;
    const now = new Date();
    return this.db.client.auth_sessions.findFirst({
      where: {
        token_hash: sha256(token), revoked_at: null, expires_at: { gt: now },
        ...(kind === 'staff' ? { staff: { status: 'active' } } : { customer: { status: 'active' } }),
      },
      include: { staff: true },
    });
  }

  /** Renova a validade da sessão do cliente em uso, no máximo uma vez por dia. O token continua o mesmo: há requisições em paralelo. */
  async extend(req: Request, res: Response, session: { id: string; expires_at: Date; absolute_expires_at: Date }) {
    const expires = new Date(Math.min(Date.now() + this.lifetime('customer').idle, session.absolute_expires_at.getTime()));
    if (expires.getTime() - session.expires_at.getTime() < DAY) return;
    await this.db.client.auth_sessions.updateMany({ where: { id: session.id, revoked_at: null }, data: { expires_at: expires } });
    this.setCookie(res, 'customer', (req.cookies as Record<string, string>)[this.cookieName('customer')]!, expires);
  }

  /** Rotaciona o token. Reuso do token antigo indica cópia: a sessão inteira é revogada. */
  async rotate(req: Request, res: Response, kind: Kind) {
    const token: unknown = (req.cookies as Record<string, unknown> | undefined)?.[this.cookieName(kind)];
    const expired = new ApiException(401, 'UNAUTHENTICATED', 'Sua sessão terminou. Entre novamente.');
    if (typeof token !== 'string') throw expired;
    const hash = sha256(token);
    const now = new Date();
    const session = await this.db.client.auth_sessions.findFirst({
      where: { OR: [{ token_hash: hash }, { previous_token_hash: hash }], revoked_at: null, expires_at: { gt: now } },
    });
    if (!session || (kind === 'staff') !== Boolean(session.staff_id)) throw expired;
    if (session.previous_token_hash === hash) {
      // Duas abas renovando juntas é legítimo: tolerância curta.
      if (now.getTime() - (session.rotated_at?.getTime() ?? 0) < 30_000) return;
      await this.db.client.auth_sessions.update({ where: { id: session.id }, data: { revoked_at: now } });
      throw expired;
    }
    const next = newToken();
    const expires = new Date(Math.min(now.getTime() + this.lifetime(kind).idle, session.absolute_expires_at.getTime()));
    const changed = await this.db.client.auth_sessions.updateMany({
      where: { id: session.id, token_hash: hash },
      data: { token_hash: sha256(next), previous_token_hash: hash, rotated_at: now, expires_at: expires },
    });
    if (changed.count) this.setCookie(res, kind, next, expires);
  }

  async end(req: Request, res: Response, kind: Kind) {
    const session = await this.find(req, kind);
    if (session) await this.db.client.auth_sessions.update({ where: { id: session.id }, data: { revoked_at: new Date() } });
    res.clearCookie(this.cookieName(kind), { httpOnly: true, secure: this.secure, sameSite: 'lax', path: '/' });
  }

  revokeStaff(staffId: string, exceptSession?: string) {
    return this.db.client.auth_sessions.updateMany({ where: { staff_id: staffId, revoked_at: null, ...(exceptSession && { id: { not: exceptSession } }) }, data: { revoked_at: new Date() } });
  }
}

/** O mesmo contexto serve à chave de API, ao teste do painel e ao reprocessamento. */
export function integrationCtx(
  tenant: tenants, integration: integrations & { units: { unit_id: string }[] }, opts: { test: boolean; scopes: readonly IntegrationScope[]; features: Set<Feature>; requestId: string },
): IntegrationCtx {
  return {
    sessionId: '', staffId: integration.id, expiresAt: new Date(), activeTenantId: tenant.id, actor: { type: 'integration', id: integration.id, requestId: opts.requestId },
    tenantId: tenant.id, tenantName: tenant.name, timezone: tenant.timezone, tenantStatus: tenant.status, publicationStatus: tenant.publication_status, publicCode: tenant.public_code, membershipId: '',
    role: 'attendant', permissions: new Set<Permission>(['customer.read', 'loyalty.issue', 'loyalty.adjust', 'reward.redeem']), allUnits: integration.all_units, unitIds: integration.units.map((u) => u.unit_id),
    features: opts.features, integrationId: integration.id, test: opts.test, scopes: new Set(opts.scopes),
  };
}

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(Sessions) private readonly sessions: Sessions,
    @Inject(Db) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    @Inject(Mfa) private readonly mfa: Mfa,
  ) {}

  async canActivate(context: ExecutionContext) {
    const rule = this.reflector.getAllAndOverride<Rule | undefined>(ACCESS, [context.getHandler(), context.getClass()]);
    if (!rule) throw forbidden();
    const req = context.switchToHttp().getRequest<ClubRequest>();
    if (rule.kind === 'webhook') return true;
    if (rule.kind === 'integration') {
      req.club = await this.integration(req, rule.scope);
      return true;
    }
    this.checkOrigin(req, rule.kind);
    if (rule.kind === 'public') return true;

    const session = await this.sessions.find(req, rule.kind);
    if (!session) throw new ApiException(401, 'UNAUTHENTICATED', 'Entre para continuar.');

    if (rule.kind === 'customer') {
      await this.sessions.extend(req, context.switchToHttp().getResponse<Response>(), session);
      const actor: Actor = { type: 'customer', id: session.customer_id, requestId: req.requestId };
      req.club = { sessionId: session.id, customerId: session.customer_id!, actor };
      return true;
    }
    if (rule.platform && !session.staff!.is_platform_admin) throw forbidden();
    if (rule.platform && platformNeedsMfa(this.env) && !(await this.mfa.enabled(session.staff_id!))) {
      throw new ApiException(403, 'PLATFORM_MFA', 'Ligue a verificação em duas etapas para usar a administração.');
    }
    const base: StaffSessionCtx = {
      sessionId: session.id, staffId: session.staff_id!, expiresAt: session.expires_at, activeTenantId: session.active_tenant_id,
      actor: { type: rule.platform ? 'platform' : 'staff', id: session.staff_id, requestId: req.requestId },
    };
    if (!rule.tenant) {
      req.club = base;
      return true;
    }
    const ctx = await this.loadTenant(base);
    if (ctx.role === 'owner' && ownerNeedsMfa(this.env) && !(await this.mfa.enabled(ctx.staffId))) {
      throw new ApiException(403, 'OWNER_MFA', 'Ligue a verificação em duas etapas para abrir o painel.');
    }
    if (rule.permissions?.some((p) => !ctx.permissions.has(p))) throw forbidden();
    const reads = req.method === 'GET';
    if (ctx.support && !reads) throw forbidden('O acesso de suporte permite só consultar.');
    const allowed = this.reflector.getAllAndOverride<boolean | undefined>(SUSPENDED, [context.getHandler(), context.getClass()]);
    if (ctx.tenantStatus === 'suspended' && !reads && !allowed) {
      throw new ApiException(403, 'TENANT_SUSPENDED', 'Esta empresa está suspensa. A consulta continua disponível, mas novas operações não.');
    }
    const feature = this.reflector.getAllAndOverride<Feature | undefined>(FEATURE, [context.getHandler(), context.getClass()]);
    if (feature && !reads) requireFeature(ctx, feature);
    // Cada consulta do suporte fica na auditoria da própria empresa. O caminho não leva os filtros, que podem ter dados pessoais.
    if (ctx.support) await this.db.tenant(ctx.tenantId, (tx) => audit(tx, { ...ctx.actor, type: 'platform' }, { tenantId: ctx.tenantId, action: 'support.viewed', resource: 'support_accesses', resourceId: ctx.support!.id, data: { path: req.path } }));
    req.club = ctx;
    return true;
  }

  /** A empresa vem da chave, nunca do conteúdo enviado. Todas as recusas de chave têm a mesma resposta. */
  private async integration(req: ClubRequest, scope: IntegrationScope | null): Promise<IntegrationCtx> {
    const denied = () => new ApiException(401, 'INVALID_KEY', 'Chave de integração inválida, vencida ou revogada.');
    const key = /^Bearer (ack_(?:live|test)_[\w-]{43})$/.exec(req.header('authorization') ?? '')?.[1];
    const now = new Date();
    const found = key && await this.db.system((tx) => tx.integration_credentials.findUnique({ where: { key_hash: sha256(key) }, include: { integration: { include: { units: true } } } }));
    if (!found || found.revoked_at && found.revoked_at <= now || found.expires_at && found.expires_at <= now || found.integration.status === 'archived') {
      await rateLimit(this.db, 'integration-key', req.ip ?? '', 30, 600);
      throw denied();
    }
    await rateLimit(this.db, 'integration', found.id, 300, 60);
    const { tenant_id: tenantId, integration } = found;
    const tenant = await this.db.client.tenants.findUniqueOrThrow({ where: { id: tenantId } });
    const plan = await this.db.tenant(tenantId, async (tx) => {
      if (!found.last_used_at || now.getTime() - found.last_used_at.getTime() > 60_000) await tx.integration_credentials.update({ where: { id: found.id }, data: { last_used_at: now } });
      return entitlements(await tx.subscriptions.findUniqueOrThrow({ where: { tenant_id: tenantId }, include: { plan: true } }));
    });
    if (!['trial', 'active'].includes(tenant.status)) throw new ApiException(403, 'TENANT_SUSPENDED', 'Esta empresa não está em operação.');
    requireFeature(plan, 'integrations');
    if (integration.status !== 'active') throw new ApiException(403, 'INTEGRATION_PAUSED', 'Esta integração está pausada no painel.');
    const ctx = integrationCtx(tenant, integration, { test: found.test, scopes: found.scopes as IntegrationScope[], features: plan.features, requestId: req.requestId });
    if (scope && !ctx.scopes.has(scope)) throw new ApiException(403, 'SCOPE_REQUIRED', `Esta chave não tem a permissão ${scope}.`);
    return ctx;
  }

  async loadTenant(base: StaffSessionCtx): Promise<TenantCtx> {
    const tenantId = base.activeTenantId;
    if (!tenantId) throw new ApiException(403, 'NO_ACTIVE_TENANT', 'Escolha uma empresa para continuar.');
    const membership = await this.db.tenant(tenantId, (tx) => tx.memberships.findUnique({
      where: { tenant_id_staff_id: { tenant_id: tenantId, staff_id: base.staffId } },
      include: { units: true, permissions: true, tenant: { include: { subscription: { include: { plan: true } } } } },
    }));
    if (!membership) {
      const support = await this.support(base, tenantId);
      if (support) return support;
    }
    if (membership?.status !== 'active' || membership.tenant.status === 'closed') {
      throw new ApiException(403, 'NO_ACTIVE_TENANT', 'Você não tem mais acesso a esta empresa.');
    }
    const { tenant } = membership;
    return {
      ...base, tenantId, tenantName: tenant.name, timezone: tenant.timezone, tenantStatus: tenant.status,
      publicationStatus: tenant.publication_status, publicCode: tenant.public_code, membershipId: membership.id,
      role: membership.role, permissions: new Set(effectivePermissions(membership.role, membership.permissions)),
      allUnits: membership.all_units, unitIds: membership.units.map((u) => u.unit_id), features: entitlements(tenant.subscription!).features,
    };
  }

  /** Administrador da plataforma com acesso de suporte aberto. Telefone continua mascarado. */
  private async support(base: StaffSessionCtx, tenantId: string): Promise<TenantCtx | null> {
    const access = await this.db.tenant(tenantId, (tx) => tx.support_accesses.findFirst({ where: { tenant_id: tenantId, staff_id: base.staffId, ended_at: null, expires_at: { gt: new Date() } } }));
    if (!access || !(await this.db.client.staff_users.count({ where: { id: base.staffId, is_platform_admin: true, status: 'active' } }))) return null;
    if (platformNeedsMfa(this.env) && !(await this.mfa.enabled(base.staffId))) return null;
    const tenant = await this.db.tenant(tenantId, (tx) => tx.tenants.findUniqueOrThrow({ where: { id: tenantId }, include: { subscription: { include: { plan: true } } } }));
    return {
      ...base, tenantId, tenantName: tenant.name, timezone: tenant.timezone, tenantStatus: tenant.status, publicationStatus: tenant.publication_status, publicCode: tenant.public_code, membershipId: '',
      role: 'analyst', permissions: new Set<Permission>(['customer.read', 'report.read', 'audit.read']), allUnits: true, unitIds: [], features: entitlements(tenant.subscription!).features,
      support: { id: access.id, expiresAt: access.expires_at },
    };
  }

  /** CSRF: cookies só valem para mutações vindas do frontend correspondente. */
  private checkOrigin(req: Request, kind: 'public' | Kind) {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
    const allowed = {
      public: [this.env.ADMIN_URL, this.env.CARD_URL], staff: [this.env.ADMIN_URL], customer: [this.env.CARD_URL],
    }[kind];
    if (!allowed.includes(req.header('origin') ?? '')) {
      throw new ApiException(403, 'INVALID_ORIGIN', 'Origem da requisição não autorizada.');
    }
  }
}
