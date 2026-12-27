import { randomInt } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Inject, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  inviteAccept, mfaConfirm, mfaDisable, mfaSetup, type MfaStatus, otpRequest, otpVerify, passwordForgot, passwordReset, selectTenant, staffLogin, staffRegister, type StaffMe,
} from '@club/contracts';
import { Db } from '@club/db';
import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { AccessGuard, type ClubRequest, Ctx, Customer, type CustomerCtx, Public, RequestId, Sessions, StaffSession, type StaffSessionCtx } from './access.ts';
import { Messenger } from './adapters.ts';
import { Mfa, platformNeedsMfa } from './mfa.ts';
import { ApiException, audit, conflict, Doc, ENV, type Env, hmac, invalid, newToken, rateLimit, sameHash, sha256, Zod } from './core.ts';

type Body<S extends z.ZodType> = z.output<S>;

// Usado quando a conta não existe, para o tempo de resposta não revelar isso.
const DUMMY_HASH = argonHash('conta-inexistente');
const badLogin = () => new ApiException(401, 'INVALID_CREDENTIALS', 'E-mail ou senha incorretos.');
const badLink = () => new ApiException(400, 'INVALID_LINK', 'Este link é inválido ou expirou. Peça um novo.');

export async function issueStaffToken(db: Db, staffId: string, purpose: 'invite' | 'password_reset', hours: number, tenantId?: string) {
  const token = newToken();
  await db.client.staff_tokens.create({
    data: { staff_id: staffId, purpose, tenant_id: tenantId ?? null, token_hash: sha256(token), expires_at: new Date(Date.now() + hours * 3_600_000) },
  });
  return token;
}

@ApiTags('Autenticação do operador')
@Controller('auth/staff')
export class StaffAuthController {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(Sessions) private readonly sessions: Sessions,
    @Inject(AccessGuard) private readonly guard: AccessGuard,
    @Inject(Messenger) private readonly messenger: Messenger,
    @Inject(ENV) private readonly env: Env,
    @Inject(Mfa) private readonly mfa: Mfa,
  ) {}

  private tenantsOf(staffId: string) {
    return this.db.staff(staffId, (tx) => tx.memberships.findMany({
      where: { staff_id: staffId, status: 'active', tenant: { status: { not: 'closed' } } },
      include: { tenant: true }, orderBy: { created_at: 'asc' },
    }));
  }

  private async start(res: Response, staffId: string) {
    const memberships = await this.tenantsOf(staffId);
    await this.sessions.create(res, 'staff', staffId, memberships.length === 1 ? memberships[0]!.tenant_id : undefined);
    return { ok: true };
  }

  @Public() @Doc('Criar conta de operador', { body: staffRegister })
  @Post('register')
  async register(@Body(new Zod(staffRegister)) body: Body<typeof staffRegister>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await rateLimit(this.db, 'register-ip', req.ip ?? '', 20, 3600);
    const password_hash = await argonHash(body.password);
    const created = await this.db.client.staff_users.createManyAndReturn({
      data: { login: body.email, name: body.name, password_hash, status: 'active' }, skipDuplicates: true, select: { id: true },
    });
    if (!created[0]) {
      throw new ApiException(409, 'ACCOUNT_UNAVAILABLE', 'Não foi possível criar a conta com este e-mail. Entre, recupere a senha ou use o convite recebido.');
    }
    return this.start(res, created[0].id);
  }

  @Public() @Doc('Entrar', { body: staffLogin })
  @Post('login') @HttpCode(200)
  async login(@Body(new Zod(staffLogin)) body: Body<typeof staffLogin>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await rateLimit(this.db, 'login-ip', req.ip ?? '', 60, 900);
    await rateLimit(this.db, 'login-account', body.email, 10, 900);
    const staff = await this.db.client.staff_users.findUnique({ where: { login: body.email } });
    const valid = await argonVerify(staff?.password_hash ?? (await DUMMY_HASH), body.password);
    if (!staff?.password_hash || !valid || staff.status !== 'active') throw badLogin();
    await this.mfa.challenge(staff.id, body.code);
    return this.start(res, staff.id);
  }

  @Public() @Doc('Renovar a sessão (rotaciona o token)')
  @Post('refresh') @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.sessions.rotate(req, res, 'staff');
    return { ok: true };
  }

  @Public() @Doc('Sair')
  @Post('logout') @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.sessions.end(req, res, 'staff');
    return { ok: true };
  }

  @StaffSession() @Doc('Operador, empresas e permissões da empresa ativa')
  @Get('me')
  async me(@Ctx() ctx: StaffSessionCtx): Promise<StaffMe> {
    const staff = await this.db.client.staff_users.findUniqueOrThrow({ where: { id: ctx.staffId } });
    const memberships = await this.tenantsOf(ctx.staffId);
    const isMember = memberships.some((m) => m.tenant_id === ctx.activeTenantId);
    // Quem é da plataforma pode estar numa empresa com acesso de suporte, que vence sozinho.
    const active = isMember ? await this.guard.loadTenant(ctx) : staff.is_platform_admin && ctx.activeTenantId ? await this.guard.loadTenant(ctx).catch(() => null) : null;
    const units = active && await this.db.tenant(active.tenantId, (tx) => tx.units.findMany({
      where: { status: 'active', ...(active.allUnits ? {} : { id: { in: active.unitIds } }) }, orderBy: { name: 'asc' },
    }));
    return {
      id: staff.id, name: staff.name, email: staff.login, isPlatformAdmin: staff.is_platform_admin, platformNeedsMfa: staff.is_platform_admin && platformNeedsMfa(this.env) && !(await this.mfa.enabled(staff.id)), expiresAt: ctx.expiresAt.toISOString(),
      tenants: memberships.map((m) => ({ id: m.tenant_id, name: m.tenant.name, role: m.role })),
      active: active && {
        tenantId: active.tenantId, tenantName: active.tenantName, timezone: active.timezone, status: active.tenantStatus,
        publicationStatus: active.publicationStatus, role: active.role, permissions: [...active.permissions],
        units: units!.map((u) => ({ id: u.id, name: u.name })), allUnits: active.allUnits,
        features: [...active.features], supportUntil: active.support?.expiresAt.toISOString() ?? null,
      },
    };
  }

  @StaffSession() @Doc('Trocar a empresa ativa', { body: selectTenant })
  @Post('select-tenant') @HttpCode(200)
  async select(@Ctx() ctx: StaffSessionCtx, @Body(new Zod(selectTenant)) body: Body<typeof selectTenant>) {
    await this.guard.loadTenant({ ...ctx, activeTenantId: body.tenantId });
    await this.db.client.auth_sessions.update({ where: { id: ctx.sessionId }, data: { active_tenant_id: body.tenantId } });
    return { ok: true };
  }

  // ---------- Segundo fator ----------
  private async checkPassword(staffId: string, password: string) {
    await rateLimit(this.db, 'password-check', staffId, 10, 900);
    const staff = await this.db.client.staff_users.findUniqueOrThrow({ where: { id: staffId } });
    if (!staff.password_hash || !(await argonVerify(staff.password_hash, password))) throw invalid('password', 'Senha incorreta');
    return staff;
  }
  private auditMfa(ctx: StaffSessionCtx, action: string) {
    return this.db.system((tx) => audit(tx, ctx.actor, { action, resource: 'staff_users', resourceId: ctx.staffId }));
  }

  @StaffSession() @Doc('Situação da verificação em duas etapas')
  @Get('mfa')
  mfaStatus(@Ctx() ctx: StaffSessionCtx): Promise<MfaStatus> {
    return this.mfa.status(ctx.staffId);
  }

  @StaffSession() @Doc('Gerar o QR para o aplicativo autenticador. Ainda não liga nada.', { body: mfaSetup })
  @Post('mfa/setup') @HttpCode(200)
  async mfaSetup(@Ctx() ctx: StaffSessionCtx, @Body(new Zod(mfaSetup)) { password }: Body<typeof mfaSetup>) {
    const staff = await this.checkPassword(ctx.staffId, password);
    return this.mfa.setup(staff.id, staff.login);
  }

  @StaffSession() @Doc('Ligar com o primeiro código. Encerra as outras sessões e mostra os códigos de recuperação uma vez.', { body: mfaConfirm })
  @Post('mfa/enable') @HttpCode(200)
  async mfaEnable(@Ctx() ctx: StaffSessionCtx, @Body(new Zod(mfaConfirm)) { code }: Body<typeof mfaConfirm>) {
    const recoveryCodes = await this.mfa.enable(ctx.staffId, code);
    // As outras sessões foram abertas só com a senha.
    await this.sessions.revokeStaff(ctx.staffId, ctx.sessionId);
    await this.auditMfa(ctx, 'staff.mfa_enabled');
    return { recoveryCodes };
  }

  @StaffSession() @Doc('Trocar os códigos de recuperação', { body: mfaConfirm })
  @Post('mfa/recovery-codes') @HttpCode(200)
  async mfaRecovery(@Ctx() ctx: StaffSessionCtx, @Body(new Zod(mfaConfirm)) { code }: Body<typeof mfaConfirm>) {
    if (!(await this.mfa.enabled(ctx.staffId))) throw conflict('MFA_DISABLED', 'A verificação em duas etapas está desligada.');
    await this.mfa.confirm(ctx.staffId, code);
    const recoveryCodes = await this.mfa.newRecovery(ctx.staffId);
    await this.auditMfa(ctx, 'staff.mfa_recovery_changed');
    return { recoveryCodes };
  }

  @StaffSession() @Doc('Desligar, com senha e código', { body: mfaDisable })
  @Post('mfa/disable') @HttpCode(200)
  async mfaDisable(@Ctx() ctx: StaffSessionCtx, @Body(new Zod(mfaDisable)) body: Body<typeof mfaDisable>) {
    if (!(await this.mfa.enabled(ctx.staffId))) return { ok: true };
    await this.checkPassword(ctx.staffId, body.password);
    await this.mfa.confirm(ctx.staffId, body.code);
    await this.mfa.disable(ctx.staffId);
    await this.auditMfa(ctx, 'staff.mfa_disabled');
    return { ok: true };
  }

  @Public() @Doc('Pedir recuperação de senha (resposta igual exista ou não a conta)', { body: passwordForgot })
  @Post('password/forgot') @HttpCode(202)
  async forgot(@Body(new Zod(passwordForgot)) body: Body<typeof passwordForgot>, @Req() req: Request) {
    await rateLimit(this.db, 'forgot-ip', req.ip ?? '', 20, 3600);
    await rateLimit(this.db, 'forgot-account', body.email, 5, 3600);
    const staff = await this.db.client.staff_users.findUnique({ where: { login: body.email } });
    if (staff?.status === 'active') {
      const token = await issueStaffToken(this.db, staff.id, 'password_reset', 1);
      await this.messenger.send({ channel: 'email', to: body.email, purpose: 'password_reset', link: `${this.env.ADMIN_URL}/redefinir-senha#${token}` });
    }
    return { ok: true };
  }

  @Public() @Doc('Definir nova senha e encerrar todas as sessões', { body: passwordReset })
  @Post('password/reset') @HttpCode(200)
  async reset(@Body(new Zod(passwordReset)) body: Body<typeof passwordReset>, @Req() req: ClubRequest) {
    await rateLimit(this.db, 'reset-ip', req.ip ?? '', 30, 3600);
    const password_hash = await argonHash(body.password);
    const staffId = await this.db.client.$transaction(async (tx) => {
      const [used] = await tx.staff_tokens.updateManyAndReturn({
        where: { token_hash: sha256(body.token), purpose: 'password_reset', used_at: null, expires_at: { gt: new Date() } },
        data: { used_at: new Date() },
      });
      if (!used) throw badLink();
      await tx.staff_users.update({ where: { id: used.staff_id }, data: { password_hash } });
      return used.staff_id;
    });
    await this.sessions.revokeStaff(staffId);
    await this.db.system((tx) => audit(tx, { type: 'staff', id: staffId, requestId: req.requestId }, { action: 'staff.password_reset', resource: 'staff_users', resourceId: staffId }));
    return { ok: true };
  }

  @Public() @Doc('Aceitar convite: cria a senha ou confirma a conta existente', { body: inviteAccept })
  @Post('invite/accept') @HttpCode(200)
  async accept(@Body(new Zod(inviteAccept)) body: Body<typeof inviteAccept>, @Req() req: ClubRequest, @Res({ passthrough: true }) res: Response) {
    await rateLimit(this.db, 'invite-ip', req.ip ?? '', 30, 3600);
    const where = { token_hash: sha256(body.token), purpose: 'invite', used_at: null, expires_at: { gt: new Date() } };
    const invite = await this.db.client.staff_tokens.findFirst({ where, include: { staff: true } });
    if (!invite?.tenant_id) throw badLink();
    const tenantId = invite.tenant_id;
    const { staff } = invite;
    let activate: { password_hash: string; name: string; status: 'active' } | undefined;
    if (staff.password_hash) {
      if (staff.status !== 'active' || !(await argonVerify(staff.password_hash, body.password))) {
        throw new ApiException(401, 'INVALID_CREDENTIALS', 'Você já tem conta no Adapter Club. Informe a senha atual dela.');
      }
      await this.mfa.challenge(staff.id, body.code);
    } else {
      const fieldErrors: Record<string, string> = {};
      if (!body.name) fieldErrors.name = 'Informe seu nome';
      if (body.password.length < 10) fieldErrors.password = 'Use pelo menos 10 caracteres';
      if (Object.keys(fieldErrors).length) throw new ApiException(422, 'VALIDATION', 'Revise os campos destacados.', fieldErrors);
      activate = { password_hash: await argonHash(body.password), name: body.name!, status: 'active' };
    }
    await this.db.tenant(tenantId, async (tx) => {
      const used = await tx.staff_tokens.updateMany({ where, data: { used_at: new Date() } });
      if (!used.count) throw badLink();
      if (activate) await tx.staff_users.update({ where: { id: staff.id }, data: activate });
      const joined = await tx.memberships.updateMany({ where: { staff_id: staff.id, status: 'invited' }, data: { status: 'active' } });
      if (!joined.count) throw badLink();
      await audit(tx, { type: 'staff', id: staff.id, requestId: req.requestId }, { tenantId, action: 'member.joined', resource: 'memberships' });
    });
    await this.sessions.create(res, 'staff', staff.id, tenantId);
    return { ok: true };
  }
}

@ApiTags('Autenticação do cliente')
@Controller('auth/customer')
export class CustomerAuthController {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(Sessions) private readonly sessions: Sessions,
    @Inject(Messenger) private readonly messenger: Messenger,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private requireCodes() {
    if (this.env.OTP_PROVIDER === 'off') throw new ApiException(404, 'PHONE_CODE_OFF', 'O acesso por código está desligado. Abra o link do estabelecimento.');
  }

  @Public() @Doc('Como o cliente entra: com código por mensagem ou com confirmação na loja')
  @Get('access')
  access(): { phoneCode: boolean } {
    return { phoneCode: this.env.OTP_PROVIDER !== 'off' };
  }

  @Public() @Doc('Enviar código de acesso (resposta igual exista ou não o cadastro)', { body: otpRequest })
  @Post('otp/request') @HttpCode(202)
  async request(@Body(new Zod(otpRequest)) { phone }: Body<typeof otpRequest>, @Req() req: Request) {
    this.requireCodes();
    await rateLimit(this.db, 'otp-ip', req.ip ?? '', 40, 3600);
    await rateLimit(this.db, 'otp-phone', phone, 5, 900);
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    await this.db.client.$transaction([
      this.db.client.otp_challenges.updateMany({ where: { contact: phone, consumed_at: null }, data: { consumed_at: new Date() } }),
      this.db.client.otp_challenges.create({
        data: { contact: phone, code_hash: hmac(this.env.SESSION_SECRET, `otp:${phone}:${code}`), expires_at: new Date(Date.now() + 5 * 60_000) },
      }),
    ]);
    await this.messenger.send({ channel: 'phone', to: phone, purpose: 'otp', code });
    return { ok: true, expiresInSeconds: 300 };
  }

  @Public() @Doc('Confirmar o código e abrir sessão', { body: otpVerify })
  @Post('otp/verify') @HttpCode(200)
  async verify(@Body(new Zod(otpVerify)) { phone, code }: Body<typeof otpVerify>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.requireCodes();
    await rateLimit(this.db, 'otp-verify-ip', req.ip ?? '', 100, 3600);
    const wrong = new ApiException(401, 'INVALID_CODE', 'Código incorreto ou expirado. Confira os números ou peça outro.');
    const now = new Date();
    // Conta a tentativa antes de comparar: requisições paralelas não ganham chances extras.
    const [challenge] = await this.db.client.otp_challenges.updateManyAndReturn({
      where: { contact: phone, consumed_at: null, expires_at: { gt: now }, attempts: { lt: 5 } },
      data: { attempts: { increment: 1 } },
    });
    if (!challenge || !sameHash(challenge.code_hash, hmac(this.env.SESSION_SECRET, `otp:${phone}:${code}`))) throw wrong;
    const customerId = await this.db.client.$transaction(async (tx) => {
      const consumed = await tx.otp_challenges.updateMany({ where: { id: challenge.id, consumed_at: null }, data: { consumed_at: now } });
      if (!consumed.count) throw wrong;
      const where = { channel_value: { channel: 'phone', value: phone } };
      const contact = await tx.customer_contacts.findUnique({ where });
      if (contact) return contact.customer_id;
      const customer = await tx.customers.create({ data: {} });
      await tx.customer_contacts.create({ data: { customer_id: customer.id, channel: 'phone', value: phone, verified_at: now } });
      return customer.id;
    });
    await this.sessions.create(res, 'customer', customerId);
    return { ok: true };
  }

  @Customer() @Doc('Confere se há sessão de cliente')
  @Get('me')
  me(@Ctx() _ctx: CustomerCtx, @RequestId() _id: string) {
    return { authenticated: true };
  }

  @Public() @Doc('Renovar a sessão (rotaciona o token)')
  @Post('refresh') @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.sessions.rotate(req, res, 'customer');
    return { ok: true };
  }

  @Public() @Doc('Sair')
  @Post('logout') @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.sessions.end(req, res, 'customer');
    return { ok: true };
  }
}
