/**
 * Cartões na Apple Wallet e na Google Wallet: conteúdo, adaptadores oficiais, simuladores e atualização.
 * Situação: NÃO HOMOLOGADAS. Seguem a documentação consultada em 27/12/2026 (docs/integrations) e nunca falaram com contas reais.
 * O cartão da carteira só mostra um resumo e identifica o cliente. Ele não autoriza resgate.
 */
import { createHash, createHmac, createPrivateKey, sign, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { connect } from 'node:http2';
import { formatCents, readableOn, WALLET_CODE_LENGTH, type WalletProblem, type WalletProvider } from '@club/contracts';
import type { Db, Tx, wallet_passes } from '@club/db';
import { type Actor, audit, DomainConflict, shortCode } from './index.ts';
import { cardPrograms, customerGrants } from './loyalty.ts';
import { buildPkpass, type Signer, testSigner } from './pkpass.ts';
import { customerBalances, lockCustomer } from './value.ts';

const HOUR = 3_600_000;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

// ---------- Conteúdo ----------
type Field = { label: string; value: string };
export type PassContent = {
  /** Sem vínculo, empresa ou programa ativo: o cartão fica marcado como sem validade. */
  void: boolean;
  establishment: string; publicCode: string; brandingVersion: number; logoKey: string | null; primaryColor: string;
  programId: string | null; programName: string;
  fields: Field[]; rewards: number; code: string | null; rules: string; cardUrl: string;
};

/** Sem nome, telefone ou e-mail: o cartão pode ser visto por outras pessoas. */
export async function passContent(tx: Tx, pass: Pick<wallet_passes, 'tenant_id' | 'tenant_customer_id' | 'status' | 'code'>, cardUrl: string): Promise<PassContent> {
  const tenant = await tx.tenants.findUniqueOrThrow({ where: { id: pass.tenant_id } });
  const branding = await tx.tenant_branding.findFirstOrThrow({ where: { tenant_id: pass.tenant_id, published_at: { not: null } }, orderBy: { version: 'desc' } });
  const customer = await tx.tenant_customers.findUniqueOrThrow({ where: { id: pass.tenant_customer_id } });
  const stamps = await cardPrograms(tx, customer.id);
  const balances = await customerBalances(tx, customer.id);
  const rewards = (await customerGrants(tx, customer.id)).filter((g) => g.status === 'available' || g.status === 'reserved').length;
  const programs = [
    ...stamps.map((p) => ({ id: p.id, name: p.name, value: `${p.progress} de ${p.target}`, summary: p.summary })),
    ...balances.map((b) => ({
      id: b.id, name: b.name, value: b.type === 'cashback' ? formatCents(b.available) : `${b.available.toLocaleString('pt-BR')} ${b.available === 1 ? 'ponto' : 'pontos'}`, summary: b.summary,
    })),
  ];
  const live = pass.status === 'active' && customer.status === 'active' && ['trial', 'active'].includes(tenant.status) && (programs.length > 0 || rewards > 0);
  return {
    void: !live, establishment: tenant.name, publicCode: tenant.public_code, brandingVersion: branding.version, logoKey: branding.logo_ref, primaryColor: branding.primary_color,
    programId: live ? (programs[0]?.id ?? null) : null, programName: (live && programs[0]?.name) || 'Clube de vantagens',
    fields: live ? programs.map((p) => ({ label: p.name, value: p.value })) : [], rewards: live ? rewards : 0, code: live ? pass.code : null,
    rules: live ? programs.map((p) => `${p.name}\n${p.summary.join('\n')}`).join('\n\n') : '', cardUrl: `${cardUrl}/cartoes/${customer.id}`,
  };
}
const contentHash = (c: PassContent) => sha256(JSON.stringify(c));
const NOTE = 'O saldo pode levar alguns minutos para atualizar. Vale o que aparece no cartão web e no atendimento. Para resgatar, abra o cartão web e toque em “Mostrar código”.';
const VOID_NOTE = 'Este cartão não está mais ativo.';
export const readableCode = (code: string) => code.match(/.{1,4}/g)!.join('-');

// ---------- Apple ----------
export type AppleSettings = { passTypeId: string; teamId: string; signer: Signer; tokenKey: string; apiUrl: string; apnsUrl: string };
export type PushResult = 'ok' | 'gone' | { error: string };

export class AppleWallet {
  readonly name = 'apple';
  constructor(private readonly settings: AppleSettings, readonly simulated: boolean) {}
  get passTypeId() {
    return this.settings.passTypeId;
  }
  /** Fixo por cartão, como a Apple exige. Derivado: não fica no banco. */
  token(passId: string) {
    return createHmac('sha256', this.settings.tokenKey).update(`apple-pass:${passId}`).digest('hex');
  }

  json(passId: string, c: PassContent, updatedAt: Date) {
    const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
    const ink = rgb(readableOn(c.primaryColor));
    const [first, ...others] = c.fields.map((f, i) => ({ key: `programa${i}`, label: f.label, value: f.value }));
    const reward = { key: 'recompensas', label: 'Recompensas prontas', value: c.rewards };
    return {
      formatVersion: 1, passTypeIdentifier: this.settings.passTypeId, teamIdentifier: this.settings.teamId, serialNumber: passId,
      organizationName: c.establishment, description: `Cartão fidelidade de ${c.establishment}`, logoText: c.establishment,
      backgroundColor: rgb(c.primaryColor), foregroundColor: ink, labelColor: ink,
      sharingProhibited: true, voided: c.void, webServiceURL: `${this.settings.apiUrl}/v1/wallet/apple`, authenticationToken: this.token(passId),
      ...(c.code && { barcodes: [{ format: 'PKBarcodeFormatQR', message: `ACLUB:${c.code}`, messageEncoding: 'iso-8859-1', altText: readableCode(c.code) }] }),
      storeCard: {
        primaryFields: first ? [first] : [], secondaryFields: others.slice(0, 2), auxiliaryFields: c.rewards ? [reward] : [],
        backFields: [
          { key: 'aviso', label: 'Sobre este cartão', value: c.void ? VOID_NOTE : NOTE },
          { key: 'web', label: 'Cartão web', value: c.cardUrl },
          ...others.slice(2), ...(c.rules ? [{ key: 'regras', label: 'Regras', value: c.rules }] : []),
          { key: 'atualizado', label: 'Atualizado em', value: updatedAt.toISOString().replace(/\.\d+Z$/, 'Z'), dateStyle: 'PKDateStyleShort', timeStyle: 'PKDateStyleShort' },
        ],
      },
    };
  }
  file(passId: string, c: PassContent, updatedAt: Date, images: Record<string, Buffer>) {
    return buildPkpass(this.json(passId, c, updatedAt), images, this.settings.signer);
  }

  /** Aviso vazio: o iPhone pergunta à API o que mudou e baixa o cartão. O certificado do passe também autentica o envio. */
  async push(tokens: string[]): Promise<Map<string, PushResult>> {
    if (this.simulated || !tokens.length) return new Map(tokens.map((t) => [t, 'ok']));
    const { signer, apnsUrl, passTypeId } = this.settings;
    const results = new Map<string, PushResult>(tokens.map((t) => [t, { error: 'apns_unavailable' }]));
    const session = connect(apnsUrl, { cert: signer.cert.toString(), key: signer.key.export({ type: 'pkcs8', format: 'pem' }) });
    session.on('error', () => undefined);
    try {
      await Promise.all(tokens.map((token) => new Promise<void>((resolve) => {
        const request = session.request({ ':method': 'POST', ':path': `/3/device/${token}`, 'apns-topic': passTypeId }, { signal: AbortSignal.timeout(15_000) });
        let status = 0;
        let body = '';
        request.setEncoding('utf8');
        request.on('response', (h) => { status = h[':status'] ?? 0; });
        request.on('data', (chunk: string) => { body += chunk; });
        request.on('error', () => undefined);
        request.on('close', () => {
          const reason = /"reason"\s*:\s*"(\w{1,40})"/.exec(body)?.[1];
          if (status === 200) results.set(token, 'ok');
          else if (status === 410 || reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic') results.set(token, 'gone');
          else if (status) results.set(token, { error: `apns_${status}` });
          resolve();
        });
        request.end('{}');
      })));
    } finally {
      session.close();
    }
    return results;
  }
}

// ---------- Google ----------
/** Falha do provedor: só um código seguro, porque o texto pode repetir o que foi enviado. */
export class WalletError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'WalletError';
  }
}
export type LoyaltyClass = { id: string } & Record<string, unknown>;
export type LoyaltyObject = { id: string; classId: string; state: 'ACTIVE' | 'INACTIVE' } & Record<string, unknown>;
export interface GoogleProvider {
  readonly simulated: boolean;
  readonly issuerId: string;
  /** Grava o conteúdo inteiro, criando se ainda não existe. */
  putClass(body: LoyaltyClass): Promise<void>;
  putObject(body: LoyaltyObject): Promise<{ saved: boolean }>;
  /** Link para o cliente salvar o cartão. Nulo no simulador. */
  saveUrl(objectId: string): string | null;
}

export type ServiceAccount = { client_email: string; private_key: string };
export class GoogleWallet implements GoogleProvider {
  readonly simulated = false;
  private access: { token: string; until: number } | null = null;
  constructor(readonly issuerId: string, private readonly account: ServiceAccount, private readonly request: typeof fetch = fetch) {}

  private jwt(claims: object) {
    const input = [{ alg: 'RS256', typ: 'JWT' }, { iss: this.account.client_email, iat: Math.floor(Date.now() / 1000), ...claims }].map((p) => Buffer.from(JSON.stringify(p)).toString('base64url')).join('.');
    return `${input}.${sign('sha256', Buffer.from(input), this.account.private_key).toString('base64url')}`;
  }
  private async fetch(url: string, init: RequestInit) {
    try {
      return await this.request(url, { ...init, signal: AbortSignal.timeout(15_000), redirect: 'error' });
    } catch {
      throw new WalletError('google_unavailable');
    }
  }
  private async token() {
    if (this.access && this.access.until > Date.now()) return this.access.token;
    const aud = 'https://oauth2.googleapis.com/token';
    const assertion = this.jwt({ aud, scope: 'https://www.googleapis.com/auth/wallet_object.issuer', exp: Math.floor(Date.now() / 1000) + 3600 });
    const res = await this.fetch(aud, { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
    const data = (await res.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
    if (!res.ok || typeof data?.access_token !== 'string') throw new WalletError(`google_auth_${res.status}`);
    this.access = { token: data.access_token, until: Date.now() + (Number(data.expires_in) || 0) * 1000 - 60_000 };
    return data.access_token;
  }
  private async call(method: 'PUT' | 'POST', path: string, body: object) {
    const res = await this.fetch(`https://walletobjects.googleapis.com/walletobjects/v1/${path}`, {
      method, body: JSON.stringify(body), headers: { Authorization: `Bearer ${await this.token()}`, 'Content-Type': 'application/json' },
    });
    if (res.status === 401) this.access = null;
    return res;
  }
  private async put(kind: 'loyaltyClass' | 'loyaltyObject', body: { id: string }) {
    const update = () => this.call('PUT', `${kind}/${body.id}`, body);
    let res = await update();
    if (res.status === 404) res = await this.call('POST', kind, body);
    // Outra execução criou no intervalo.
    if (res.status === 409) res = await update();
    if (!res.ok) throw new WalletError(`google_${res.status}`);
    return (await res.json().catch(() => null)) as { hasUsers?: unknown } | null;
  }
  async putClass(body: LoyaltyClass) {
    await this.put('loyaltyClass', body);
  }
  async putObject(body: LoyaltyObject) {
    return { saved: (await this.put('loyaltyObject', body))?.hasUsers === true };
  }
  /** Só a referência: o objeto já existe, e o Google recomenda links com menos de 1800 caracteres. */
  saveUrl(objectId: string) {
    return `https://pay.google.com/gp/v/save/${this.jwt({ aud: 'google', typ: 'savetowallet', origins: [], payload: { loyaltyObjects: [{ id: objectId }] } })}`;
  }
}

/** Simulador. Nada sai da máquina. */
export class SimulatedGoogle implements GoogleProvider {
  readonly simulated = true;
  readonly issuerId = 'simulador';
  readonly classes = new Map<string, LoyaltyClass>();
  readonly objects = new Map<string, LoyaltyObject>();
  /** Falhas forçadas pelos testes, na ordem. */
  readonly script: string[] = [];
  private step() {
    const code = this.script.shift();
    return code ? Promise.reject(new WalletError(code)) : Promise.resolve();
  }
  async putClass(body: LoyaltyClass) {
    await this.step();
    this.classes.set(body.id, body);
  }
  async putObject(body: LoyaltyObject) {
    await this.step();
    this.objects.set(body.id, body);
    return { saved: true };
  }
  saveUrl() {
    return null;
  }
}

const cut = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const classId = (g: GoogleProvider, tenantId: string) => `${g.issuerId}.club_${tenantId}`;
const googleClass = (g: GoogleProvider, tenantId: string, c: PassContent, apiUrl: string): LoyaltyClass => ({
  id: classId(g, tenantId), issuerName: c.establishment, programName: 'Clube de vantagens', reviewStatus: 'UNDER_REVIEW', countryCode: 'BR', hexBackgroundColor: c.primaryColor,
  programLogo: {
    sourceUri: { uri: `${apiUrl}/v1/wallet/logos/${c.publicCode}.png?v=${c.brandingVersion}` },
    contentDescription: { defaultValue: { language: 'pt-BR', value: `Logo de ${c.establishment}` } },
  },
});
const googleObject = (g: GoogleProvider, pass: Pick<wallet_passes, 'tenant_id' | 'provider_ref'>, c: PassContent): LoyaltyObject => {
  const points = (f: Field | undefined) => f && { label: f.label, balance: { string: f.value } };
  return {
    id: pass.provider_ref, classId: classId(g, pass.tenant_id), state: c.void ? 'INACTIVE' : 'ACTIVE',
    ...(c.code && { accountId: readableCode(c.code), barcode: { type: 'QR_CODE', value: `ACLUB:${c.code}`, alternateText: readableCode(c.code) } }),
    ...(c.fields[0] && { loyaltyPoints: points(c.fields[0]) }), ...(c.fields[1] && { secondaryLoyaltyPoints: points(c.fields[1]) }),
    // Limite do Google: 10 módulos de texto.
    textModulesData: [
      ...(c.rewards ? [{ id: 'recompensas', header: 'Recompensas prontas', body: String(c.rewards) }] : []),
      ...c.fields.slice(2, 8).map((f, i) => ({ id: `programa${i + 2}`, header: f.label, body: f.value })),
      { id: 'aviso', header: 'Sobre este cartão', body: c.void ? VOID_NOTE : NOTE },
      ...(c.rules ? [{ id: 'regras', header: 'Regras', body: cut(c.rules, 2000) }] : []),
    ],
    linksModuleData: { uris: [{ id: 'web', uri: c.cardUrl, description: 'Abrir o cartão web' }] },
  };
};

// ---------- Configuração ----------
type WalletEnv = {
  API_URL: string; CARD_URL: string; SESSION_SECRET: string; CREDENTIALS_KEY?: string | undefined;
  APPLE_WALLET_PROVIDER: 'dev' | 'apple' | 'off'; APPLE_PASS_TYPE_ID?: string | undefined; APPLE_TEAM_ID?: string | undefined; APPLE_PASS_CERT_FILE?: string | undefined;
  APPLE_PASS_KEY_FILE?: string | undefined; APPLE_PASS_KEY_PASSPHRASE?: string | undefined; APPLE_WWDR_CERT_FILE?: string | undefined;
  GOOGLE_WALLET_PROVIDER: 'dev' | 'google' | 'off'; GOOGLE_WALLET_ISSUER_ID?: string | undefined; GOOGLE_WALLET_CREDENTIALS_FILE?: string | undefined;
};
type Problems = Record<WalletProvider, WalletProblem | null>;
export type Wallets = { apple: AppleWallet | null; google: GoogleProvider | null; problems: Problems; apiUrl: string; cardUrl: string; /** Vencimento do certificado da Apple em uso. */ certificateExpiresAt?: Date };

class Misconfigured extends Error {
  constructor(readonly problem: WalletProblem) {
    super(problem);
  }
}
const read = <T>(problem: WalletProblem, fn: () => T): T => {
  try {
    return fn();
  } catch {
    throw new Misconfigured(problem);
  }
};
/** Confere o conjunto antes de usar: um erro aqui viraria um passe que o iPhone recusa sem explicar. */
export function loadSigner(files: { cert: string; key: string; passphrase?: string | undefined; wwdr: string }, passTypeId: string, teamId: string, now = new Date()): Signer {
  const { cert, key, wwdr } = read('files', () => ({
    cert: new X509Certificate(readFileSync(files.cert)), wwdr: new X509Certificate(readFileSync(files.wwdr)),
    key: createPrivateKey({ key: readFileSync(files.key), ...(files.passphrase && { passphrase: files.passphrase }) }),
  }));
  if (!cert.checkPrivateKey(key)) throw new Misconfigured('key');
  const subject = cert.subject.split('\n');
  if (!subject.includes(`UID=${passTypeId}`) || !subject.includes(`OU=${teamId}`)) throw new Misconfigured('identity');
  if (!cert.checkIssued(wwdr)) throw new Misconfigured('chain');
  if ([cert, wwdr].some((c) => new Date(c.validTo) <= now)) throw new Misconfigured('expired');
  return { cert, key, chain: [wwdr] };
}
const loadAccount = (file: string): ServiceAccount => {
  const account = read('files', () => JSON.parse(readFileSync(file, 'utf8')) as Partial<ServiceAccount>);
  return read('account', () => {
    if (!account.client_email || !account.private_key) throw new Error();
    createPrivateKey(account.private_key);
    return { client_email: account.client_email, private_key: account.private_key };
  });
};

/** Credencial com problema desliga só a carteira: o cartão web e o resto do sistema continuam. */
export function walletsFrom(env: WalletEnv): Wallets {
  const problems: Problems = { apple: null, google: null };
  let certificateExpiresAt: Date | undefined;
  const attempt = <T>(provider: WalletProvider, build: () => T | null): T | null => {
    try {
      return build();
    } catch (e) {
      if (!(e instanceof Misconfigured)) throw e;
      problems[provider] = e.problem;
      return null;
    }
  };
  const apple = attempt('apple', () => {
    if (env.APPLE_WALLET_PROVIDER === 'off') return null;
    const simulated = env.APPLE_WALLET_PROVIDER === 'dev';
    const passTypeId = simulated ? 'pass.test.adapterclub' : env.APPLE_PASS_TYPE_ID!;
    const teamId = simulated ? 'TESTE00000' : env.APPLE_TEAM_ID!;
    const signer = simulated ? testSigner(passTypeId, teamId)
      : loadSigner({ cert: env.APPLE_PASS_CERT_FILE!, key: env.APPLE_PASS_KEY_FILE!, passphrase: env.APPLE_PASS_KEY_PASSPHRASE, wwdr: env.APPLE_WWDR_CERT_FILE! }, passTypeId, teamId);
    if (!simulated) certificateExpiresAt = new Date(Math.min(...[signer.cert, ...signer.chain].map((c) => Date.parse(c.validTo))));
    return new AppleWallet({ passTypeId, teamId, signer, tokenKey: env.CREDENTIALS_KEY ?? env.SESSION_SECRET, apiUrl: env.API_URL, apnsUrl: 'https://api.push.apple.com' }, simulated);
  });
  const google = attempt<GoogleProvider>('google', () => {
    if (env.GOOGLE_WALLET_PROVIDER === 'off') return null;
    return env.GOOGLE_WALLET_PROVIDER === 'dev' ? new SimulatedGoogle() : new GoogleWallet(env.GOOGLE_WALLET_ISSUER_ID!, loadAccount(env.GOOGLE_WALLET_CREDENTIALS_FILE!));
  });
  return { apple, google, problems, apiUrl: env.API_URL, cardUrl: env.CARD_URL, ...(certificateExpiresAt && { certificateExpiresAt }) };
}
export const enabledWallets = (w: Wallets): WalletProvider[] => (['apple', 'google'] as const).filter((p) => w[p]);

// ---------- Emissão e revogação ----------
export async function issuePass(tx: Tx, wallets: Wallets, tenantId: string, customerId: string, provider: WalletProvider, actor: Actor): Promise<wallet_passes> {
  const customer = await lockCustomer(tx, customerId);
  if (customer?.status !== 'active') throw new DomainConflict('CARD_INACTIVE', 'Este cartão está inativo. Fale com o estabelecimento.');
  const existing = await tx.wallet_passes.findFirst({ where: { tenant_customer_id: customerId, provider, status: 'active' } });
  const id = existing?.id ?? crypto.randomUUID();
  const code = existing?.code ?? shortCode(WALLET_CODE_LENGTH);
  const content = await passContent(tx, { tenant_id: tenantId, tenant_customer_id: customerId, status: 'active', code }, wallets.cardUrl);
  if (content.void) throw new DomainConflict('CARD_WITHOUT_PROGRAM', 'Este clube não tem programa ativo no momento.');
  if (existing) return existing;
  const pass = await tx.wallet_passes.create({
    data: { id, tenant_id: tenantId, tenant_customer_id: customerId, provider, code, program_id: content.programId, provider_ref: provider === 'google' ? `${wallets.google!.issuerId}.${id}` : id },
  });
  await audit(tx, actor, { tenantId, action: 'wallet.issued', resource: 'wallet_passes', resourceId: id, data: { provider } });
  return pass;
}

/** O código deixa de identificar na hora. O aparelho recebe a versão sem validade em seguida. */
export async function revokePasses(tx: Tx, tenantId: string, where: { tenant_customer_id: string; provider?: WalletProvider }, reason: 'customer' | 'customer_removed' | 'device_changed', actor: Actor) {
  const revoked = await tx.wallet_passes.updateManyAndReturn({ where: { ...where, status: 'active' }, data: { status: 'inactive', revoked_reason: reason, due_at: new Date() } });
  for (const p of revoked) await audit(tx, actor, { tenantId, action: 'wallet.revoked', resource: 'wallet_passes', resourceId: p.id, data: { provider: p.provider, reason } });
  return revoked.length;
}

// ---------- Atualização ----------
const LEASE = 2 * 60_000;
/** Repassa o cartão inteiro ao Google de tempos em tempos, mesmo sem mudança: corrige divergência do lado de lá. */
const REFRESH = 7 * 24 * HOUR;
const NEVER = new Date('2999-01-01T00:00:00Z');
const backoff = (attempts: number) => Math.min(30_000 * 2 ** Math.min(attempts, 10), 6 * HOUR);
export type Published = 'synced' | 'unchanged' | 'failed' | 'busy';

/** Reserva o cartão por alguns minutos e calcula o que enviar. A chamada ao provedor acontece fora da transação. */
async function claim(db: Db, wallets: Wallets, tenantId: string, id: string) {
  return db.tenant(tenantId, async (tx) => {
    const [free] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM wallet_passes WHERE id = ${id}::uuid AND due_at <= now() FOR UPDATE SKIP LOCKED`;
    if (!free) return null;
    const pass = await tx.wallet_passes.findUniqueOrThrow({ where: { id }, include: { devices: true } });
    const content = await passContent(tx, pass, wallets.cardUrl);
    const hash = contentHash(content);
    const now = new Date();
    const changed = hash !== pass.content_hash;
    const lease = new Date(now.getTime() + LEASE);
    const version = pass.version + (changed ? 1 : 0);
    await tx.wallet_passes.update({ where: { id }, data: { due_at: lease, version, ...(changed && { content_hash: hash, content_at: now, program_id: content.programId }) } });
    const stale = pass.provider === 'google' && (!pass.synced_at || pass.synced_at.getTime() < now.getTime() - REFRESH);
    return { pass, content, lease, version, send: version > pass.synced_version || stale };
  });
}

async function send(db: Db, wallets: Wallets, pass: wallet_passes & { devices: { id: string; push_token: string }[] }, content: PassContent): Promise<{ saved: boolean; error: string | null }> {
  if (pass.provider === 'apple') {
    const results = await wallets.apple!.push([...new Set(pass.devices.map((d) => d.push_token))]);
    const gone = pass.devices.filter((d) => results.get(d.push_token) === 'gone').map((d) => d.id);
    if (gone.length) await db.tenant(pass.tenant_id, (tx) => tx.wallet_devices.deleteMany({ where: { id: { in: gone } } }));
    const error = [...results.values()].find((r) => typeof r === 'object');
    return { saved: false, error: error ? error.error : null };
  }
  const google = wallets.google!;
  try {
    const body = googleClass(google, pass.tenant_id, content, wallets.apiUrl);
    const hash = sha256(JSON.stringify(body));
    const known = await db.tenant(pass.tenant_id, (tx) => tx.wallet_classes.findUnique({ where: { tenant_id: pass.tenant_id } }));
    if (known?.content_hash !== hash) {
      await google.putClass(body);
      const data = { content_hash: hash, synced_at: new Date() };
      await db.tenant(pass.tenant_id, (tx) => tx.wallet_classes.upsert({ where: { tenant_id: pass.tenant_id }, create: { tenant_id: pass.tenant_id, ...data }, update: data }));
    }
    return { ...(await google.putObject(googleObject(google, pass, content))), error: null };
  } catch (e) {
    if (!(e instanceof WalletError)) throw e;
    return { saved: pass.saved, error: e.code };
  }
}

/** Leva o estado atual do banco para a carteira. Repetir não causa efeito extra: o envio é sempre o conteúdo inteiro. */
export async function publishPass(db: Db, wallets: Wallets, ref: { id: string; tenant_id: string }): Promise<Published> {
  const work = await claim(db, wallets, ref.tenant_id, ref.id);
  if (!work) return 'busy';
  const { pass, content, lease, version } = work;
  const { saved, error } = work.send ? await send(db, wallets, pass, content) : { saved: pass.saved, error: null };
  const next = error ? new Date(Date.now() + backoff(pass.attempts)) : pass.status === 'active' ? new Date(Date.now() + HOUR) : NEVER;
  await db.tenant(ref.tenant_id, (tx) => tx.$executeRaw`
    UPDATE wallet_passes SET saved = ${saved}, attempts = ${error ? pass.attempts + 1 : 0}, last_error = ${error},
      synced_version = CASE WHEN ${error === null} THEN greatest(synced_version, ${version}) ELSE synced_version END,
      synced_at = CASE WHEN ${error === null && work.send} THEN now() ELSE synced_at END,
      -- Mudou durante o envio: o gatilho já pediu outra passada e ela não pode ser adiada.
      due_at = CASE WHEN due_at = ${lease} THEN ${next} ELSE due_at END, updated_at = now()
    WHERE id = ${ref.id}::uuid`);
  return error ? 'failed' : work.send ? 'synced' : 'unchanged';
}

/** Rotina do worker: cartões com mudança, com nova tentativa marcada ou na conferência de hora em hora. */
export async function syncWallets(db: Db, wallets: Wallets, limit = 200) {
  const providers = enabledWallets(wallets);
  // Relógio do banco, o mesmo do gatilho e da reserva: alguns milissegundos de diferença já pulariam um cartão.
  const due = providers.length ? await db.system((tx) => tx.$queryRaw<{ id: string; tenant_id: string }[]>`
    SELECT id, tenant_id FROM wallet_passes WHERE due_at <= now() AND provider = ANY(${providers}) ORDER BY due_at LIMIT ${limit}`) : [];
  const totals: Record<Published, number> = { synced: 0, unchanged: 0, failed: 0, busy: 0 };
  for (let i = 0; i < due.length; i += 5) {
    for (const result of await Promise.all(due.slice(i, i + 5).map((p) => publishPass(db, wallets, p)))) totals[result]++;
  }
  return totals;
}
