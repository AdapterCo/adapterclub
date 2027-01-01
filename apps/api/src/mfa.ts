/** Segundo fator por aplicativo autenticador (TOTP, RFC 6238) com códigos de recuperação. */
import { randomBytes, randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Db } from '@club/db';
import { base32, seal, stepAt, totp, unseal, webhookSettings } from '@club/domain';
import QRCode from 'qrcode';
import { ApiException, conflict, ENV, type Env, hmac, rateLimit, sameHash } from './core.ts';

const RECOVERY_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const RECOVERY_CODES = 8;

/** Em staging e produção, a administração da plataforma só abre com segundo fator. */
export const platformNeedsMfa = (env: Env) => env.PLATFORM_MFA === 'required' || env.APP_ENV === 'staging' || env.APP_ENV === 'production';
/** Nos mesmos ambientes, o proprietário só opera a empresa com segundo fator. */
export const ownerNeedsMfa = (env: Env) => env.OWNER_MFA === 'required' || env.APP_ENV === 'staging' || env.APP_ENV === 'production';

@Injectable()
export class Mfa {
  constructor(@Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env) {}

  private get key() {
    return webhookSettings(this.env).credentialsKey;
  }
  private hash(staffId: string, code: string) {
    return hmac(this.env.SESSION_SECRET, `mfa:${staffId}:${code}`);
  }

  async enabled(staffId: string) {
    return (await this.db.client.staff_mfa.count({ where: { staff_id: staffId, enabled_at: { not: null } } })) > 0;
  }
  async status(staffId: string) {
    const row = await this.db.client.staff_mfa.findUnique({ where: { staff_id: staffId } });
    return { enabled: Boolean(row?.enabled_at), recoveryLeft: row?.enabled_at ? row.recovery.length : 0 };
  }

  /** Depois da senha correta. Sem segundo fator ligado, não faz nada. */
  async challenge(staffId: string, code: string | undefined) {
    if (!(await this.enabled(staffId))) return;
    if (!code) throw new ApiException(401, 'MFA_REQUIRED', 'Informe o código do aplicativo autenticador.');
    await this.confirm(staffId, code);
  }

  async confirm(staffId: string, code: string) {
    await rateLimit(this.db, 'mfa', staffId, 10, 900);
    const value = code.toLowerCase().replace(/[\s-]/g, '');
    if (!(/^\d{6}$/.test(value) ? await this.useTotp(staffId, value) : await this.useRecovery(staffId, value))) {
      throw new ApiException(401, 'INVALID_MFA_CODE', 'Código incorreto ou já usado. Espere o próximo código e tente de novo.');
    }
  }

  private async useTotp(staffId: string, code: string) {
    const row = await this.db.client.staff_mfa.findUnique({ where: { staff_id: staffId } });
    if (!row) return false;
    const secret = unseal(this.key, staffId, row.secret);
    const now = stepAt(Date.now());
    // Um intervalo para cada lado cobre relógios levemente adiantados ou atrasados.
    const step = [now - 1, now, now + 1].find((s) => sameHash(totp(secret, s), code));
    if (!step) return false;
    // Condição no próprio UPDATE: em requisições paralelas, o mesmo código passa uma vez só.
    return (await this.db.client.staff_mfa.updateMany({ where: { staff_id: staffId, last_step: { lt: step } }, data: { last_step: step } })).count === 1;
  }
  private async useRecovery(staffId: string, code: string) {
    const hash = this.hash(staffId, code);
    return (await this.db.client.$executeRaw`
      UPDATE staff_mfa SET recovery = array_remove(recovery, ${hash}) WHERE staff_id = ${staffId}::uuid AND enabled_at IS NOT NULL AND ${hash} = ANY(recovery)`) === 1;
  }

  async setup(staffId: string, email: string) {
    if (await this.enabled(staffId)) throw conflict('MFA_ENABLED', 'A verificação em duas etapas já está ligada.');
    const secret = base32(randomBytes(20));
    const data = { secret: seal(this.key, staffId, secret), last_step: 0, recovery: [] };
    // Só substitui uma configuração não concluída.
    const changed = await this.db.client.staff_mfa.updateMany({ where: { staff_id: staffId, enabled_at: null }, data });
    if (!changed.count) await this.db.client.staff_mfa.createMany({ data: { staff_id: staffId, ...data }, skipDuplicates: true });
    const uri = `otpauth://totp/${encodeURIComponent(`Adapter Club:${email}`)}?secret=${secret}&issuer=${encodeURIComponent('Adapter Club')}`;
    return { secret, svg: await QRCode.toString(uri, { type: 'svg', errorCorrectionLevel: 'M', margin: 4 }) };
  }

  async enable(staffId: string, code: string) {
    if (await this.enabled(staffId)) throw conflict('MFA_ENABLED', 'A verificação em duas etapas já está ligada.');
    await this.confirm(staffId, code);
    await this.db.client.staff_mfa.update({ where: { staff_id: staffId }, data: { enabled_at: new Date() } });
    return this.newRecovery(staffId);
  }
  /** Mostrados uma única vez. Gerar de novo invalida os anteriores. */
  async newRecovery(staffId: string): Promise<string[]> {
    const codes = Array.from({ length: RECOVERY_CODES }, () => Array.from({ length: 10 }, () => RECOVERY_ALPHABET[randomInt(RECOVERY_ALPHABET.length)]).join(''));
    await this.db.client.staff_mfa.update({ where: { staff_id: staffId }, data: { recovery: codes.map((c) => this.hash(staffId, c)) } });
    return codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`);
  }
  async disable(staffId: string) {
    await this.db.client.staff_mfa.deleteMany({ where: { staff_id: staffId } });
  }
}
