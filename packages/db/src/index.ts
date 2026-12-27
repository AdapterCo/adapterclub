import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from './generated/client.ts';

export * from './generated/client.ts';

export type Tx = Prisma.TransactionClient;

type Scope = { tenant?: string; customer?: string; staff?: string; system?: boolean };

/**
 * Acesso ao banco. `client` serve apenas para tabelas sem tenant (sessões, OTP, staff, tenants).
 * Fora de um escopo, o RLS devolve zero linhas nas tabelas de negócio.
 */
export class Db {
  readonly client: PrismaClient;

  constructor(url: string, max = 10) {
    this.client = new PrismaClient({
      // UTC obrigatório: o adaptador envia datas sem fuso, que o servidor interpretaria no fuso dele.
      adapter: new PrismaPg({ connectionString: url, max, options: '-c timezone=UTC' }),
    });
  }

  private scoped<T>(scope: Scope, fn: (tx: Tx) => Promise<T>, timeout = 15_000): Promise<T> {
    return this.client.$transaction(
      async (tx) => {
        // is_local=true: o contexto morre com a transação, seguro com pool de conexões.
        await tx.$executeRaw`SELECT
          set_config('app.tenant_id', ${scope.tenant ?? ''}, true),
          set_config('app.customer_id', ${scope.customer ?? ''}, true),
          set_config('app.staff_id', ${scope.staff ?? ''}, true),
          set_config('app.system', ${scope.system ? 'on' : ''}, true)`;
        return fn(tx);
      },
      { maxWait: 10_000, timeout },
    );
  }

  /** Operações de um estabelecimento. O id deve vir da sessão ou de recurso público validado. */
  tenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>, timeout?: number) {
    return this.scoped({ tenant: tenantId }, fn, timeout);
  }

  /** Leitura dos vínculos do próprio cliente, em todos os estabelecimentos. */
  customer<T>(customerId: string, fn: (tx: Tx) => Promise<T>) {
    return this.scoped({ customer: customerId }, fn);
  }

  /** Leitura das empresas do próprio operador. */
  staff<T>(staffId: string, fn: (tx: Tx) => Promise<T>) {
    return this.scoped({ staff: staffId }, fn);
  }

  /** Jobs do worker e administração da plataforma. Nunca usar em rota de tenant ou cliente. */
  system<T>(fn: (tx: Tx) => Promise<T>) {
    return this.scoped({ system: true }, fn);
  }

  close() {
    return this.client.$disconnect();
  }
}
