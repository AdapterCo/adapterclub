import { assertRoom } from '@club/domain';
import { Body, Controller, Get, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { effectivePermissions, type Member, memberCreate, memberUpdate, type Permission, type Role } from '@club/contracts';
import { Db, type Tx } from '@club/db';
import { hash as argonHash, verify as argonVerify } from '@node-rs/argon2';
import type { Request } from 'express';
import type { z } from 'zod';
import { Ctx, Staff, type TenantCtx } from './access.ts';
import { ApiException, audit, conflict, Doc, forbidden, Id, invalid, loginLimit, notFound, rateLimit, Zod } from './core.ts';

type Scope = { role: Role; allUnits: boolean; unitIds: string[]; permissions: { permission: Permission; granted: boolean }[] };

@ApiTags('Equipe')
@Controller('tenant/members')
export class MembersController {
  constructor(@Inject(Db) private readonly db: Db) {}

  /** Ninguém concede mais do que possui: nem perfil, nem permissão, nem unidade. */
  private async assertCanGrant(tx: Tx, ctx: TenantCtx, scope: Scope) {
    if (ctx.role !== 'owner') {
      if (scope.role === 'owner') throw forbidden('Somente um proprietário pode definir outro proprietário.');
      if (effectivePermissions(scope.role, scope.permissions).some((p) => !ctx.permissions.has(p))) {
        throw forbidden('Você não pode conceder permissões que não possui.');
      }
      if (!ctx.allUnits && (scope.allUnits || scope.unitIds.some((id) => !ctx.unitIds.includes(id)))) {
        throw forbidden('Você não pode dar acesso a unidades em que não atua.');
      }
    }
    if (!scope.allUnits) {
      const ids = [...new Set(scope.unitIds)];
      if ((await tx.units.count({ where: { id: { in: ids } } })) !== ids.length) throw invalid('unitIds', 'Unidade não encontrada');
    }
  }

  private async saveScope(tx: Tx, tenantId: string, membershipId: string, scope: Scope) {
    await tx.membership_units.deleteMany({ where: { membership_id: membershipId } });
    await tx.membership_permissions.deleteMany({ where: { membership_id: membershipId } });
    if (!scope.allUnits) {
      await tx.membership_units.createMany({ data: [...new Set(scope.unitIds)].map((unit_id) => ({ tenant_id: tenantId, membership_id: membershipId, unit_id })) });
    }
    if (scope.role !== 'owner') {
      const unique = new Map(scope.permissions.map((p) => [p.permission, p.granted]));
      await tx.membership_permissions.createMany({ data: [...unique].map(([permission, granted]) => ({ tenant_id: tenantId, membership_id: membershipId, permission, granted })) });
    }
  }

  @Staff('members.manage') @Doc('Equipe da empresa')
  @Get()
  async list(@Ctx() ctx: TenantCtx): Promise<Member[]> {
    const rows = await this.db.tenant(ctx.tenantId, (tx) => tx.memberships.findMany({
      include: { staff: true, units: true, permissions: true }, orderBy: { created_at: 'asc' },
    }));
    return rows.map((m) => ({
      id: m.id, name: m.staff.name, email: m.staff.login, role: m.role, status: m.status, allUnits: m.all_units,
      unitIds: m.units.map((u) => u.unit_id), permissions: m.permissions.map(({ permission, granted }) => ({ permission, granted })),
    }));
  }

  /**
   * Conta que vai entrar na equipe. Quem já tem conta só entra com a senha atual dela: dá para criar conta
   * sem confirmar o e-mail, então alguém poderia fazer isso antes e ganhar acesso a esta empresa.
   */
  private async accountFor(tx: Tx, body: z.output<typeof memberCreate>): Promise<{ id: string; created: boolean }> {
    const taken = () => new ApiException(409, 'EMAIL_IN_USE', 'Este e-mail já tem conta no Adapter Club.', {
      password: 'Use a senha atual dessa conta ou cadastre a pessoa com outro e-mail.',
    });
    const existing = await tx.staff_users.findUnique({ where: { login: body.email } });
    if (existing?.password_hash) {
      if (!(await argonVerify(existing.password_hash, body.password)) || existing.status !== 'active') throw taken();
      return { id: existing.id, created: false };
    }
    const data = { name: body.name, password_hash: await argonHash(body.password), status: 'active' as const };
    if (existing) {
      // Sobra de um convite antigo que ninguém aceitou: ainda não tem dono.
      const { count } = await tx.staff_users.updateMany({ where: { id: existing.id, password_hash: null }, data });
      if (!count) throw taken();
      return { id: existing.id, created: true };
    }
    const [account] = await tx.staff_users.createManyAndReturn({ data: { login: body.email, ...data }, skipDuplicates: true, select: { id: true } });
    if (!account) throw taken();
    return { id: account.id, created: true };
  }

  @Staff('members.manage') @Doc('Cadastrar pessoa na equipe, com a senha inicial', { body: memberCreate })
  @Post()
  async create(@Ctx() ctx: TenantCtx, @Req() req: Request, @Body(new Zod(memberCreate)) body: z.output<typeof memberCreate>) {
    await rateLimit(this.db, 'member-create', ctx.tenantId, 50, 86_400);
    // Mesmo limite do login: este formulário também confere senha.
    await loginLimit(this.db, body.email, req.ip ?? '');
    return this.db.tenant(ctx.tenantId, async (tx) => {
      // Um cadastro por vez na empresa: sem isso, o segundo pedido não veria o primeiro e regravaria o perfil. Não bloqueia o atendimento.
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${ctx.tenantId}::uuid FOR NO KEY UPDATE`;
      await this.assertCanGrant(tx, ctx, body);
      const existing = await tx.memberships.findFirst({ where: { staff: { login: body.email } } });
      if (existing && existing.status !== 'invited') throw conflict('ALREADY_MEMBER', 'Esta pessoa já faz parte da equipe.');
      if (!existing) await assertRoom(tx, ctx.tenantId, 'members');
      const account = await this.accountFor(tx, body);
      const data = { role: body.role, all_units: body.allUnits, status: 'active' as const };
      const member = await tx.memberships.upsert({
        where: { tenant_id_staff_id: { tenant_id: ctx.tenantId, staff_id: account.id } }, update: data, create: { tenant_id: ctx.tenantId, staff_id: account.id, ...data },
      });
      await this.saveScope(tx, ctx.tenantId, member.id, body);
      await audit(tx, ctx.actor, {
        tenantId: ctx.tenantId, action: 'member.created', resource: 'memberships', resourceId: member.id, data: { role: body.role, newAccount: account.created },
      });
      return { id: member.id, newAccount: account.created };
    });
  }

  @Staff('members.manage') @Doc('Alterar perfil, unidades, permissões ou situação', { body: memberUpdate })
  @Patch(':id')
  async update(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(memberUpdate)) body: z.output<typeof memberUpdate>) {
    await this.db.tenant(ctx.tenantId, async (tx) => {
      // Serializa alterações de equipe da empresa: dois proprietários não se removem ao mesmo tempo.
      await tx.$queryRaw`SELECT id FROM tenants WHERE id = ${ctx.tenantId}::uuid FOR UPDATE`;
      const member = await tx.memberships.findUnique({ where: { id } });
      if (!member) throw notFound('Colaborador');
      if (member.role === 'owner' && ctx.role !== 'owner') throw forbidden('Somente um proprietário pode alterar outro proprietário.');
      if (member.id === ctx.membershipId) throw conflict('SELF_UPDATE', 'Peça a outro responsável para alterar o seu acesso.');
      if (member.status === 'invited' && body.status === 'active') throw conflict('MEMBER_PENDING', 'Este cadastro não foi concluído. Cadastre a pessoa de novo com o mesmo e-mail.');
      if (member.status === 'disabled' && body.status === 'active') await assertRoom(tx, ctx.tenantId, 'members');
      await this.assertCanGrant(tx, ctx, body);
      await tx.memberships.update({ where: { id }, data: { role: body.role, all_units: body.allUnits, status: body.status } });
      await this.saveScope(tx, ctx.tenantId, id, body);
      await audit(tx, ctx.actor, {
        tenantId: ctx.tenantId, action: 'member.updated', resource: 'memberships', resourceId: id,
        data: { before: { role: member.role, status: member.status }, after: { role: body.role, status: body.status } },
      });
    });
    return { ok: true };
  }
}
