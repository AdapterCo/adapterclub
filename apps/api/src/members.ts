import { assertRoom } from '@club/domain';
import { Body, Controller, Get, Inject, Param, Patch, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { effectivePermissions, type Member, memberInvite, memberUpdate, type Permission, type Role } from '@club/contracts';
import { Db, type Tx } from '@club/db';
import type { z } from 'zod';
import { Ctx, Staff, type TenantCtx } from './access.ts';
import { Messenger } from './adapters.ts';
import { issueStaffToken } from './auth.ts';
import { audit, conflict, Doc, ENV, type Env, forbidden, Id, invalid, notFound, rateLimit, Zod } from './core.ts';

type Scope = { role: Role; allUnits: boolean; unitIds: string[]; permissions: { permission: Permission; granted: boolean }[] };

@ApiTags('Equipe')
@Controller('tenant/members')
export class MembersController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(Messenger) private readonly messenger: Messenger, @Inject(ENV) private readonly env: Env) {}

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

  @Staff('members.manage') @Doc('Convidar por e-mail', { body: memberInvite })
  @Post()
  async invite(@Ctx() ctx: TenantCtx, @Body(new Zod(memberInvite)) body: z.output<typeof memberInvite>) {
    await rateLimit(this.db, 'invite', ctx.tenantId, 50, 86_400);
    // Conta sem senha até o convidado provar acesso ao e-mail.
    await this.db.client.staff_users.createMany({ data: { login: body.email, name: body.email }, skipDuplicates: true });
    const staff = await this.db.client.staff_users.findUniqueOrThrow({ where: { login: body.email } });
    const id = await this.db.tenant(ctx.tenantId, async (tx) => {
      await this.assertCanGrant(tx, ctx, body);
      const key = { tenant_id_staff_id: { tenant_id: ctx.tenantId, staff_id: staff.id } };
      const existing = await tx.memberships.findUnique({ where: key });
      if (existing && existing.status !== 'invited') throw conflict('ALREADY_MEMBER', 'Esta pessoa já faz parte da equipe.');
      if (!existing) await assertRoom(tx, ctx.tenantId, 'members');
      const data = { role: body.role, all_units: body.allUnits };
      const member = await tx.memberships.upsert({ where: key, update: data, create: { tenant_id: ctx.tenantId, staff_id: staff.id, ...data } });
      await this.saveScope(tx, ctx.tenantId, member.id, body);
      await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'member.invited', resource: 'memberships', resourceId: member.id, data: { role: body.role } });
      return member.id;
    });
    const token = await issueStaffToken(this.db, staff.id, 'invite', 72, ctx.tenantId);
    await this.messenger.send({ channel: 'email', to: body.email, purpose: 'invite', link: `${this.env.ADMIN_URL}/convite#${token}` });
    return { id };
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
      if (member.status === 'invited' && body.status === 'active') throw conflict('INVITE_PENDING', 'O convite ainda não foi aceito.');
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
