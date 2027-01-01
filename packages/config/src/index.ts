import { z } from 'zod';

const origin = z.url().transform((value) => new URL(value).origin);

const optional = z.string().optional().transform((v) => v || undefined);

const schema = z
  .object({
    APP_ENV: z.enum(['development', 'test', 'staging', 'production']),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'silent']).default('info'),
    DATABASE_URL: z.string().startsWith('postgres'),
    REDIS_URL: z.string().optional().transform((v) => v || undefined),
    API_PORT: z.coerce.number().int().default(4000),
    API_URL: origin,
    ADMIN_URL: origin,
    CARD_URL: origin,
    SESSION_SECRET: z.string().min(32),
    /** off: a loja confirma o cliente no atendimento, sem enviar código. dev: simulador de código por mensagem. */
    OTP_PROVIDER: z.enum(['off', 'dev']).default('off'),
    /** dev: simulador, proibido em produção. smtp: envio real, só de recuperação de senha e confirmação de e-mail. */
    EMAIL_PROVIDER: z.enum(['dev', 'smtp']),
    SMTP_HOST: optional,
    SMTP_PORT: z.string().optional().transform((v) => Number(v || 587)).pipe(z.number().int().min(1).max(65_535)),
    /** true: cifrado desde o início (porta 465). false: a conexão precisa passar a cifrada antes da senha (587). */
    SMTP_SECURE: z.enum(['true', 'false', '']).default('false').transform((v) => v === 'true'),
    SMTP_USER: optional,
    SMTP_PASSWORD: optional,
    EMAIL_FROM: optional,
    /** dev: simulador. cloud: WhatsApp Cloud API oficial, ainda não homologada. off: sem canal. */
    WHATSAPP_PROVIDER: z.enum(['dev', 'cloud', 'off']).default('off'),
    WHATSAPP_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default('v27.0'),
    WHATSAPP_APP_SECRET: z.string().optional().transform((v) => v || undefined),
    WHATSAPP_VERIFY_TOKEN: z.string().optional().transform((v) => v || undefined),
    /** Cifra os tokens de cada empresa no banco. */
    CREDENTIALS_KEY: z.string().optional().transform((v) => v || undefined),
    /** dev: simulador. apple/google: serviços oficiais, ainda não homologados. off: só o cartão web. */
    APPLE_WALLET_PROVIDER: z.enum(['dev', 'apple', 'off']).default('off'),
    APPLE_PASS_TYPE_ID: optional,
    APPLE_TEAM_ID: optional,
    /** Caminhos de arquivos PEM montados com acesso restrito. O conteúdo nunca vai para variável, log ou imagem. */
    APPLE_PASS_CERT_FILE: optional,
    APPLE_PASS_KEY_FILE: optional,
    APPLE_PASS_KEY_PASSPHRASE: optional,
    APPLE_WWDR_CERT_FILE: optional,
    GOOGLE_WALLET_PROVIDER: z.enum(['dev', 'google', 'off']).default('off'),
    GOOGLE_WALLET_ISSUER_ID: optional,
    GOOGLE_WALLET_CREDENTIALS_FILE: optional,
    /** sandbox: simulador, nada é cobrado. off: assinaturas geridas pela administração. Nenhum provedor real foi escolhido. */
    BILLING_PROVIDER: z.enum(['sandbox', 'off']).default('off'),
    BILLING_WEBHOOK_SECRET: optional,
    /** Em staging e produção é sempre exigido, qualquer que seja o valor. */
    PLATFORM_MFA: z.enum(['required', 'optional']).default('optional'),
    /** O mesmo, para os proprietários das empresas. */
    OWNER_MFA: z.enum(['required', 'optional']).default('optional'),
    /** Libera GET /v1/health/metrics para o monitoramento. Vazio: a rota não existe. */
    METRICS_TOKEN: optional,
    STORAGE_DRIVER: z.enum(['local']).default('local'),
    STORAGE_DIR: z.string().default('.dev/storage'),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
    /** Usa o IP informado pelo Cloudflare, e só quando a conexão veio de um endereço dele. */
    TRUST_CLOUDFLARE: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
  })
  .superRefine((env, ctx) => {
    const fail = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (env.EMAIL_PROVIDER === 'smtp') {
      for (const key of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD'] as const) if (!env[key]) fail(key, 'obrigatório com o envio por SMTP');
      if (!/^([^<>\r\n]+<[^\s<>@]+@[^\s<>@]+>|[^\s<>@]+@[^\s<>@]+)$/.test(env.EMAIL_FROM ?? '')) fail('EMAIL_FROM', 'use o formato Nome <endereco@dominio>');
    }
    if (env.WHATSAPP_PROVIDER !== 'off') {
      if ((env.WHATSAPP_APP_SECRET ?? '').length < 16) fail('WHATSAPP_APP_SECRET', 'obrigatório com o WhatsApp ligado');
      if ((env.WHATSAPP_VERIFY_TOKEN ?? '').length < 16) fail('WHATSAPP_VERIFY_TOKEN', 'obrigatório com o WhatsApp ligado');
    }
    if (env.WHATSAPP_PROVIDER === 'cloud' && (env.CREDENTIALS_KEY ?? '').length < 32) fail('CREDENTIALS_KEY', 'obrigatório com a Cloud API, com 32 caracteres ou mais');
    if (env.APPLE_WALLET_PROVIDER === 'apple') {
      for (const key of ['APPLE_PASS_CERT_FILE', 'APPLE_PASS_KEY_FILE', 'APPLE_WWDR_CERT_FILE'] as const) if (!env[key]) fail(key, 'obrigatório com a Apple Wallet ligada');
      if (!/^pass\.[\w.-]+$/.test(env.APPLE_PASS_TYPE_ID ?? '')) fail('APPLE_PASS_TYPE_ID', 'use o identificador que começa com "pass."');
      if (!/^[A-Z0-9]{10}$/.test(env.APPLE_TEAM_ID ?? '')) fail('APPLE_TEAM_ID', 'use os 10 caracteres da equipe');
      if ((env.CREDENTIALS_KEY ?? '').length < 32) fail('CREDENTIALS_KEY', 'obrigatório com a Apple Wallet, com 32 caracteres ou mais');
      if (!env.API_URL.startsWith('https://')) fail('API_URL', 'a Apple Wallet exige https');
    }
    if (env.GOOGLE_WALLET_PROVIDER === 'google') {
      if (!/^\d{6,30}$/.test(env.GOOGLE_WALLET_ISSUER_ID ?? '')) fail('GOOGLE_WALLET_ISSUER_ID', 'use o número do emissor');
      if (!env.GOOGLE_WALLET_CREDENTIALS_FILE) fail('GOOGLE_WALLET_CREDENTIALS_FILE', 'obrigatório com a Google Wallet ligada');
      if (!env.API_URL.startsWith('https://')) fail('API_URL', 'a Google Wallet exige https para buscar o logo');
    }
    if (env.BILLING_PROVIDER !== 'off' && (env.BILLING_WEBHOOK_SECRET ?? '').length < 32) fail('BILLING_WEBHOOK_SECRET', 'obrigatório com a cobrança ligada, com 32 caracteres ou mais');
    if (env.METRICS_TOKEN && env.METRICS_TOKEN.length < 32) fail('METRICS_TOKEN', 'use 32 caracteres ou mais');
    if (env.APP_ENV !== 'production' && env.APP_ENV !== 'staging') return;
    // Cifra os segredos dos webhooks de saída, mesmo com WhatsApp e carteiras desligados.
    if ((env.CREDENTIALS_KEY ?? '').length < 32) fail('CREDENTIALS_KEY', 'obrigatório neste ambiente, com 32 caracteres ou mais');
    if (!env.REDIS_URL) fail('REDIS_URL', 'obrigatório neste ambiente');
    for (const key of ['SESSION_SECRET', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN', 'CREDENTIALS_KEY', 'BILLING_WEBHOOK_SECRET', 'METRICS_TOKEN'] as const) {
      if (/dev-only|change-me/i.test(env[key] ?? '')) fail(key, 'segredo de desenvolvimento');
    }
    for (const key of ['API_URL', 'ADMIN_URL', 'CARD_URL'] as const) {
      if (!env[key].startsWith('https://')) fail(key, 'exige https');
    }
    if (env.APP_ENV === 'production') {
      if (env.OTP_PROVIDER === 'dev') fail('OTP_PROVIDER', 'simulador proibido em produção');
      if (env.EMAIL_PROVIDER === 'dev') fail('EMAIL_PROVIDER', 'simulador proibido em produção');
      if (env.APPLE_WALLET_PROVIDER === 'dev') fail('APPLE_WALLET_PROVIDER', 'simulador proibido em produção');
      if (env.GOOGLE_WALLET_PROVIDER === 'dev') fail('GOOGLE_WALLET_PROVIDER', 'simulador proibido em produção');
      if (env.BILLING_PROVIDER === 'sandbox') fail('BILLING_PROVIDER', 'simulador proibido em produção');
      if (env.WHATSAPP_PROVIDER === 'dev') fail('WHATSAPP_PROVIDER', 'simulador proibido em produção');
    }
  });

export type Env = z.output<typeof schema>;

/** Falha na inicialização, listando só nomes de variáveis e motivos, nunca os valores. */
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const parsed = schema.safeParse(source);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map((i) => `- ${i.path.join('.')}: ${i.message}`).join('\n');
  throw new Error(`Configuração de ambiente inválida:\n${issues}`);
}
