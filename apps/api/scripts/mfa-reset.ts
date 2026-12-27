/** Desliga o segundo fator de quem perdeu o aparelho e os códigos. Só quem tem acesso ao servidor executa, depois de confirmar a identidade da pessoa. */
import { randomUUID } from 'node:crypto';
import { Db } from '@club/db';
import { audit } from '@club/domain';

const [email] = process.argv.slice(2);
const url = process.env.DATABASE_URL;
if (!email || !url) {
  console.error(email ? 'Defina DATABASE_URL, a mesma da API.' : 'Uso: pnpm staff:mfa-reset pessoa@empresa.com');
  process.exit(1);
}
const db = new Db(url);
try {
  const person = await db.client.staff_users.findUnique({ where: { login: email.trim().toLowerCase() }, include: { mfa: true } });
  if (!person?.mfa) throw new Error('Esta conta não tem verificação em duas etapas.');
  await db.system(async (tx) => {
    await tx.staff_mfa.delete({ where: { staff_id: person.id } });
    await tx.auth_sessions.updateMany({ where: { staff_id: person.id, revoked_at: null }, data: { revoked_at: new Date() } });
    await audit(tx, { type: 'system', id: null, requestId: randomUUID() }, { action: 'staff.mfa_reset', resource: 'staff_users', resourceId: person.id });
  });
  console.log('Verificação desligada e sessões encerradas. Oriente a pessoa a ligar de novo ao entrar.');
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await db.close();
}
