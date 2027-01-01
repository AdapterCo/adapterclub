import { randomInt } from 'node:crypto';
import { Body, Controller, Get, HttpCode, Inject, Logger, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  emailChange, emailConfirm, mfaConfirm, mfaDisable, mfaSetup, type MfaStatus, otpRequest, otpVerify, passwordChange, passwordForgot, passwordReset, selectTenant, staffLogin, staffRegister, type StaffMe,
} from '@club/contracts';
import { Db, type Tx } from '@club/db';
import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import type { Request, Response } from 'express';
import type { z } from 'zod';
import { AccessGuard, type ClubRequest, Ctx, Customer, type CustomerCtx, Public, RequestId, Sessions, StaffSession, type StaffSessionCtx } from './access.ts';
import { Messenger } from './adapters.ts';
import { smtpProblem } from './email.ts';
import { Mfa, ownerNeedsMfa, platformNeedsMfa } from './mfa.ts';
import { ApiException, audit, conflict, Doc, ENV, type Env, hmac, invalid, loginLimit, newToken, rateLimit, sameHash, sha256, Zod } from './core.ts';

type Body<S extends z.ZodType> = z.output<S>;

// Usado quando a conta não existe, para o tempo de resposta não revelar isso.
const DUMMY_HASH = argonHash('conta-inexistente');
const badLogin = () => new ApiException(401, 'INVALID_CREDENTIALS', 'E-mail ou senha incorretos.');
const badLink = () => new ApiException(400, 'INVALID_LINK', 'Este link é inválido ou expirou. Peça um novo.');

@ApiTags('Autenticação do operador')
@Controller('auth/staff')
export class StaffAuthController {
  private readonly log = new Logger('EmailDaConta');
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
      throw new ApiException(409, 'ACCOUNT_UNAVAILABLE', 'Não foi possível criar a conta com este e-mail. Entre ou recupere a senha.');
    }
    this.sendLink({ id: created[0].id }, 'email_confirm');
    return this.start(res, created[0].id);
  }

  @Public() @Doc('Entrar', { body: staffLogin })
  @Post('login') @HttpCode(200)
  async login(@Body(new Zod(staffLogin)) body: Body<typeof staffLogin>, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await rateLimit(this.db, 'login-ip', req.ip ?? '', 60, 900);
    await loginLimit(this.db, body.email, req.ip ?? '');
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
    const unprotected = !(await this.mfa.enabled(staff.id));
    return {
      id: staff.id, name: staff.name, email: staff.login, isPlatformAdmin: staff.is_platform_admin, expiresAt: ctx.expiresAt.toISOString(), emailConfirmed: staff.email_verified_at !== null,
      platformNeedsMfa: staff.is_platform_admin && platformNeedsMfa(this.env) && unprotected, ownerNeedsMfa: active?.role === 'owner' && ownerNeedsMfa(this.env) && unprotected,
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
  private async checkPassword(staffId: string, password: string, field = 'password') {
    await rateLimit(this.db, 'password-check', staffId, 10, 900);
    const staff = await this.db.client.staff_users.findUniqueOrThrow({ where: { id: staffId } });
    if (!staff.password_hash || !(await argonVerify(staff.password_hash, password))) throw invalid(field, 'Senha incorreta');
    return staff;
  }
  private auditAccount(ctx: StaffSessionCtx, action: string) {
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
    await this.auditAccount(ctx, 'staff.mfa_enabled');
    return { recoveryCodes };
  }

  @StaffSession() @Doc('Trocar os códigos de recuperação', { body: mfaConfirm })
  @Post('mfa/recovery-codes') @HttpCode(200)
  async mfaRecovery(@Ctx() ctx: StaffSessionCtx, @Body(new Zod(mfaConfirm)) { code }: Body<typeof mfaConfirm>) {
    if (!(await this.mfa.enabled(ctx.staffId))) throw conflict('MFA_DISABLED', 'A verificação em duas etapas está desligada.');
    await this.mfa.confirm(ctx.staffId, code);
    const recoveryCodes = await this.mfa.newRecovery(ctx.staffId);
    await this.auditAccount(ctx, 'staff.mfa_recovery_changed');
    return { recoveryCodes };
  }

  @StaffSession() @Doc('Desligar, com senha e código', { body: mfaDisable })
  @Post('mfa/disable') @HttpCode(200)
  async mfaDisable(@Ctx() ctx: StaffSessionCtx, @Body(new Zod(mfaDisable)) body: Body<typeof mfaDisable>) {
    if (!(await this.mfa.enabled(ctx.staffId))) return { ok: true };
    await this.checkPassword(ctx.staffId, body.password);
    await this.mfa.confirm(ctx.staffId, body.code);
    await this.mfa.disable(ctx.staffId);
    await this.auditAccount(ctx, 'staff.mfa_disabled');
    return { ok: true };
  }

  @Public() @Doc('Pedir recuperação de senha (resposta igual exista ou não a conta)', { body: passwordForgot })
  @Post('password/forgot') @HttpCode(202)
  async forgot(@Body(new Zod(passwordForgot)) body: Body<typeof passwordForgot>, @Req() req: Request) {
    await rateLimit(this.db, 'forgot-ip', req.ip ?? '', 20, 3600);
    await rateLimit(this.db, 'forgot-account', body.email, 5, 3600);
    this.sendLink({ login: body.email }, 'password_reset');
    return { ok: true };
  }

  /** Sem esperar: nem o tempo nem uma falha do e-mail revelam se a conta existe. */
  private sendLink(where: { id: string } | { login: string }, purpose: 'password_reset' | 'email_confirm') {
    const send = async () => {
      const token = newToken();
      const to = await this.db.client.$transaction(async (tx) => {
        const found = await tx.staff_users.findUnique({ where });
        if (!found) return null;
        // Travada: um link para o endereço antigo não pode nascer depois da troca de e-mail.
        await tx.$queryRaw`SELECT id FROM staff_users WHERE id = ${found.id}::uuid FOR UPDATE`;
        const staff = await tx.staff_users.findUniqueOrThrow({ where: { id: found.id } });
        if (staff.status !== 'active' || staff.login !== found.login || (purpose === 'email_confirm' && staff.email_verified_at)) return null;
        const hours = purpose === 'email_confirm' ? 24 : 1;
        await tx.staff_tokens.create({ data: { staff_id: staff.id, purpose, token_hash: sha256(token), expires_at: new Date(Date.now() + hours * 3_600_000) } });
        return staff.login;
      });
      const page = purpose === 'email_confirm' ? 'confirmar-email' : 'redefinir-senha';
      if (to) await this.messenger.send({ channel: 'email', to, purpose, link: `${this.env.ADMIN_URL}/${page}#${token}` });
    };
    void send().catch((error) => this.log.error(`E-mail não enviado (${purpose}): ${smtpProblem(error)}`));
  }

  /** Gasta o link, uma vez só e com a conta travada. Devolve a conta. */
  private async useLink(tx: Tx, token: string, purpose: 'password_reset' | 'email_confirm') {
    const link = await tx.staff_tokens.findFirst({ where: { token_hash: sha256(token), purpose } });
    if (!link) throw badLink();
    await tx.$queryRaw`SELECT id FROM staff_users WHERE id = ${link.staff_id}::uuid FOR UPDATE`;
    const now = new Date();
    const { count } = await tx.staff_tokens.updateMany({ where: { id: link.id, used_at: null, expires_at: { gt: now } }, data: { used_at: now } });
    if (!count) throw badLink();
    // Os outros links do mesmo tipo, já enviados, deixam de valer.
    await tx.staff_tokens.updateMany({ where: { staff_id: link.staff_id, purpose, used_at: null }, data: { used_at: now } });
    // Quem abriu qualquer um dos links recebe mensagens naquele endereço.
    await tx.staff_users.updateMany({ where: { id: link.staff_id, email_verified_at: null }, data: { email_verified_at: now } });
    return link.staff_id;
  }

  // ---------- E-mail da conta ----------
  @Public() @Doc('Confirmar o e-mail com o link recebido', { body: emailConfirm })
  @Post('email/confirm') @HttpCode(200)
  async confirmEmail(@Body(new Zod(emailConfirm)) { token }: Body<typeof emailConfirm>, @Req() req: ClubRequest) {
    await rateLimit(this.db, 'email-confirm-ip', req.ip ?? '', 30, 3600);
    const staffId = await this.db.client.$transaction((tx) => this.useLink(tx, token, 'email_confirm'));
    await this.db.system((tx) => audit(tx, { type: 'staff', id: staffId, requestId: req.requestId }, { action: 'staff.email_confirmed', resource: 'staff_users', resourceId: staffId }));
    return { ok: true };
  }

  @StaffSession() @Doc('Reenviar o link de confirmação do e-mail')
  @Post('email/resend') @HttpCode(202)
  async resendConfirmation(@Ctx() ctx: StaffSessionCtx) {
    await rateLimit(this.db, 'email-resend', ctx.staffId, 5, 3600);
    this.sendLink({ id: ctx.staffId }, 'email_confirm');
    return { ok: true };
  }

  @StaffSession() @Doc('Corrigir o e-mail da conta enquanto ele não foi confirmado', { body: emailChange })
  @Post('email/change') @HttpCode(200)
  async changeEmail(@Ctx() ctx: StaffSessionCtx, @Body(new Zod(emailChange)) { email, password }: Body<typeof emailChange>) {
    await rateLimit(this.db, 'email-change', ctx.staffId, 5, 3600);
    await this.checkPassword(ctx.staffId, password);
    const now = new Date();
    try {
      await this.db.client.$transaction(async (tx) => {
        const { count } = await tx.staff_users.updateMany({ where: { id: ctx.staffId, email_verified_at: null }, data: { login: email } });
        if (!count) throw conflict('EMAIL_CONFIRMED', 'O e-mail desta conta já foi confirmado e não pode ser trocado aqui.');
        // Links enviados ao endereço antigo não valem para o novo.
        await tx.staff_tokens.updateMany({ where: { staff_id: ctx.staffId, used_at: null }, data: { used_at: now } });
      });
    } catch (e) {
      throw (e as { code?: string }).code === 'P2002' ? invalid('email', 'Não foi possível usar este e-mail. Tente outro.') : e;
    }
    await this.auditAccount(ctx, 'staff.email_changed');
    this.sendLink({ id: ctx.staffId }, 'email_confirm');
    return { ok: true };
  }

  @StaffSession() @Doc('Trocar a senha estando logado. Encerra as outras sessões.', { body: passwordChange })
  @Post('password/change') @HttpCode(200)
  async changePassword(@Ctx() ctx: StaffSessionCtx, @Body(new Zod(passwordChange)) body: Body<typeof passwordChange>) {
    const staff = await this.checkPassword(ctx.staffId, body.currentPassword, 'currentPassword');
    if (body.password === body.currentPassword) throw invalid('password', 'Escolha uma senha diferente da atual');
    const password_hash = await argonHash(body.password);
    await this.db.client.$transaction(async (tx) => {
      // Só troca a senha que foi conferida: uma recuperação feita no meio prevalece.
      const { count } = await tx.staff_users.updateMany({ where: { id: ctx.staffId, password_hash: staff.password_hash }, data: { password_hash } });
      if (!count) throw invalid('currentPassword', 'Senha incorreta');
      await tx.staff_tokens.updateMany({ where: { staff_id: ctx.staffId, purpose: 'password_reset', used_at: null }, data: { used_at: new Date() } });
    });
    await this.sessions.revokeStaff(ctx.staffId, ctx.sessionId);
    await this.auditAccount(ctx, 'staff.password_changed');
    return { ok: true };
  }

  @Public() @Doc('Definir nova senha e encerrar todas as sessões', { body: passwordReset })
  @Post('password/reset') @HttpCode(200)
  async reset(@Body(new Zod(passwordReset)) body: Body<typeof passwordReset>, @Req() req: ClubRequest) {
    await rateLimit(this.db, 'reset-ip', req.ip ?? '', 30, 3600);
    const password_hash = await argonHash(body.password);
    const staffId = await this.db.client.$transaction(async (tx) => {
      const id = await this.useLink(tx, body.token, 'password_reset');
      await tx.staff_users.update({ where: { id }, data: { password_hash } });
      return id;
    });
    await this.sessions.revokeStaff(staffId);
    await this.db.system((tx) => audit(tx, { type: 'staff', id: staffId, requestId: req.requestId }, { action: 'staff.password_reset', resource: 'staff_users', resourceId: staffId }));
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
