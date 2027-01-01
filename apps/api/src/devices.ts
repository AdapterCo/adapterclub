/** Confirmação do cliente na loja e liberação de um novo aparelho. Substitui o código por mensagem quando OTP_PROVIDER=off. */
import { Body, Controller, HttpCode, Inject, Param, Post, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type AttendanceCustomer, customerConfirm, DEVICE_CODE_LENGTH, deviceRequest, type DeviceRequest } from '@club/contracts';
import { Db, type Tx } from '@club/db';
import { flag, lockCustomer, revokePasses } from '@club/domain';
import type { Request } from 'express';
import QRCode from 'qrcode';
import type { z } from 'zod';
import { Ctx, Customer, type CustomerCtx, Staff, type TenantCtx } from './access.ts';
import { AttendanceService, codeHash } from './attendance.ts';
import { type Actor, ApiException, audit, conflict, Doc, ENV, type Env, Id, invalid, notFound, rateLimit, shortCode, Zod } from './core.ts';
import { findOpenTenant } from './tenants.ts';

const REQUEST_MINUTES = 10;

/**
 * Passa o cartão para outro aparelho. O anterior perde o acesso, junto com os códigos em aberto e os cartões de carteira.
 * Cartões de outros estabelecimentos, no aparelho antigo, não mudam.
 */
export async function transferCard(tx: Tx, cardId: string, toCustomerId: string, staffId: string | null, actor: Actor) {
  const card = (await lockCustomer(tx, cardId))!;
  if (card.customer_id === toCustomerId) return;
  if (await tx.tenant_customers.count({ where: { customer_id: toCustomerId } })) throw conflict('DEVICE_HAS_CARD', 'Este aparelho já tem outro cartão neste clube.');
  const now = new Date();
  await tx.tenant_customers.update({ where: { id: cardId }, data: { customer_id: toCustomerId, ...(!card.confirmed_at && { confirmed_at: now, confirmed_by: staffId }) } });
  await tx.identification_codes.updateMany({ where: { tenant_customer_id: cardId, used_at: null }, data: { used_at: now } });
  await tx.device_requests.updateMany({ where: { tenant_customer_id: cardId, closed_at: null }, data: { closed_at: now } });
  await revokePasses(tx, card.tenant_id, { tenant_customer_id: cardId }, 'device_changed', actor);
  await audit(tx, actor, { tenantId: card.tenant_id, action: 'customer.device_changed', resource: 'tenant_customers', resourceId: cardId, data: { firstConfirmation: !card.confirmed_at } });
}

@ApiTags('Aparelhos')
@Controller()
export class DevicesController {
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env, @Inject(AttendanceService) private readonly attendance: AttendanceService) {}

  @Customer() @Doc('Pedir para abrir neste aparelho um cartão que já existe. Só a equipe do estabelecimento libera.', { body: deviceRequest })
  @Post('me/device-requests')
  async request(@Ctx() ctx: CustomerCtx, @Req() req: Request, @Body(new Zod(deviceRequest)) body: z.output<typeof deviceRequest>): Promise<DeviceRequest> {
    await rateLimit(this.db, 'device-ip', req.ip ?? '', 60, 3600);
    await rateLimit(this.db, 'device-request', ctx.customerId, 20, 3600);
    const tenant = await findOpenTenant(this.db, body.code);
    const code = shortCode(DEVICE_CODE_LENGTH);
    const expires = new Date(Date.now() + REQUEST_MINUTES * 60_000);
    await this.db.tenant(tenant.id, async (tx) => {
      const card = await tx.tenant_customers.findUnique({ where: { tenant_id_phone: { tenant_id: tenant.id, phone: body.phone } } });
      if (!card) throw notFound('Cartão');
      const pending = { tenant_customer_id: card.id, customer_id: ctx.customerId, closed_at: null };
      await tx.device_requests.updateMany({ where: pending, data: { closed_at: new Date() } });
      await tx.device_requests.create({
        data: { tenant_id: tenant.id, tenant_customer_id: card.id, customer_id: ctx.customerId, code_hash: codeHash(this.env, tenant.id, code), expires_at: expires },
      });
    });
    const svg = await QRCode.toString(`ACLUB:${code}`, { type: 'svg', errorCorrectionLevel: 'M', margin: 4 });
    return { code: `${code.slice(0, 5)}-${code.slice(5)}`, expiresAt: expires.toISOString(), svg };
  }

  @Staff('loyalty.issue') @Doc('Liberar o cartão no aparelho que pediu. O aparelho anterior perde o acesso.')
  @Post('tenant/device-requests/:id/approve') @HttpCode(200)
  approve(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string): Promise<AttendanceCustomer> {
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const found = await tx.device_requests.findUnique({ where: { id } });
      if (!found) throw notFound('Pedido');
      await this.attendance.activeCustomer(tx, found.tenant_customer_id);
      const now = new Date();
      const { count } = await tx.device_requests.updateMany({ where: { id, closed_at: null, expires_at: { gt: now } }, data: { closed_at: now, approved_by: ctx.staffId } });
      if (!count) throw conflict('DEVICE_REQUEST_CLOSED', 'Este pedido venceu ou já foi atendido. Peça ao cliente para gerar outro código.');
      await transferCard(tx, found.tenant_customer_id, found.customer_id, ctx.staffId, ctx.actor);
      // Quem libera vê o código na tela do aparelho que tiver em mãos, até no próprio: toda troca vai para revisão de quem gerencia.
      await flag(tx, ctx.tenantId, 'device_change', { customerId: found.tenant_customer_id, staffId: ctx.staffId, key: id });
      return this.attendance.view(tx, ctx, await tx.tenant_customers.findUniqueOrThrow({ where: { id: found.tenant_customer_id } }));
    });
  }

  @Staff('loyalty.issue') @Doc('Confirmar que o celular é do cliente presente. Exige o código que está na tela dele.', { body: customerConfirm })
  @Post('tenant/customers/:id/confirm') @HttpCode(200)
  async confirm(@Ctx() ctx: TenantCtx, @Param('id', Id) id: string, @Body(new Zod(customerConfirm)) body: z.output<typeof customerConfirm>): Promise<AttendanceCustomer> {
    await rateLimit(this.db, 'identify', ctx.staffId, 120, 600);
    return this.db.tenant(ctx.tenantId, async (tx) => {
      const customer = await this.attendance.activeCustomer(tx, id);
      if (!customer.confirmed_at) {
        // Só confere: o mesmo código ainda pode servir para o resgate deste atendimento.
        const shown = await tx.identification_codes.count({
          where: { code_hash: codeHash(this.env, ctx.tenantId, body.customerCode), tenant_customer_id: id, used_at: null, expires_at: { gt: new Date() } },
        });
        if (!shown) throw new ApiException(422, 'CUSTOMER_CODE_REQUIRED', 'Peça ao cliente o código atual do cartão.', { customerCode: 'Código inválido ou vencido' });
        const corrected = body.phone !== undefined && body.phone !== customer.phone;
        if (corrected && (await tx.tenant_customers.count({ where: { phone: body.phone! } }))) {
          throw invalid('phone', 'Este celular já tem outro cartão neste clube');
        }
        await tx.tenant_customers.update({ where: { id }, data: { confirmed_at: new Date(), confirmed_by: ctx.staffId, ...(corrected && { phone: body.phone! }) } });
        await audit(tx, ctx.actor, { tenantId: ctx.tenantId, action: 'customer.confirmed', resource: 'tenant_customers', resourceId: id, data: { phoneCorrected: corrected } });
      }
      return this.attendance.view(tx, ctx, await tx.tenant_customers.findUniqueOrThrow({ where: { id } }));
    });
  }
}
