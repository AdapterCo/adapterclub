/** Libera ou retira a administração da plataforma de uma conta já cadastrada. Só quem tem acesso ao servidor executa. */
import { randomUUID } from 'node:crypto';
import { Db } from '@club/db';
import { audit } from '@club/domain';

const [email, flag] = process.argv.slice(2);
if (!email || (flag && flag !== '--remover')) {
  console.error('Uso: pnpm platform:admin pessoa@empresa.com [--remover]');
  process.exit(1);
}
const url = process.env.DATABASE_URL;
if (!url) {
  console.error('Defina DATABASE_URL, a mesma da API.');
  process.exit(1);
}
const db = new Db(url);
try {
  const allow = flag !== '--remover';
  const person = await db.client.staff_users.findFirst({ where: { login: email.trim().toLowerCase(), status: 'active' } });
  if (!person) throw new Error('Nenhuma conta ativa com este e-mail. Faça o cadastro no painel antes.');
  await db.system(async (tx) => {
    await tx.staff_users.update({ where: { id: person.id }, data: { is_platform_admin: allow } });
    await audit(tx, { type: 'system', id: null, requestId: randomUUID() }, { action: allow ? 'platform.admin_granted' : 'platform.admin_revoked', resource: 'staff_users', resourceId: person.id });
  });
  console.log(allow ? 'Acesso à administração liberado. Abra /plataforma no painel.' : 'Acesso à administração retirado.');
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await db.close();
}
