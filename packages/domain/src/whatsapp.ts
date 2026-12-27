/**
 * Canal WhatsApp: contrato, adaptador da Cloud API oficial e simulador de desenvolvimento.
 * Situação: NÃO HOMOLOGADA. O adaptador segue a documentação da Meta consultada em 27/12/2026 (docs/integrations) e nunca falou com uma conta real.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { exampleValues, MARKETING_FOOTER, type Variable, variablesIn } from '@club/contracts';

export type Account = { phoneNumberId: string; wabaId: string | null; token: string | null };
export type TemplateMessage = { id: string; to: string; template: string; language: string; parameters: { name: string; text: string }[] };
export type Rejection = 'rejected' | 'unreachable' | 'provider_limit' | 'provider_opt_out' | 'template_unavailable';
export type SendResult =
  | { kind: 'accepted'; providerId: string }
  /** Certeza de que não saiu: pode tentar de novo. */
  | { kind: 'temporary'; code: number | null }
  | { kind: 'rejected'; code: number | null; reason: Rejection }
  /** Conta, token ou pagamento: nenhum envio passa até alguém corrigir. */
  | { kind: 'account'; code: number }
  /** Pode ter saído. Repetir arriscaria mensagem em dobro, porque a API não tem chave de idempotência. */
  | { kind: 'unconfirmed' };
export type TemplateDraft = { name: string; language: string; category: 'marketing' | 'utility'; body: string };
export type RemoteStatus = 'pending' | 'approved' | 'rejected' | 'paused' | 'disabled';
export type TemplateState = { ref: string; status: RemoteStatus; category: 'marketing' | 'utility'; reason: string | null };

export interface WhatsAppProvider {
  readonly name: 'dev' | 'cloud';
  send(account: Account, message: TemplateMessage): Promise<SendResult>;
  /** Confere número e token antes de guardar. Lança ProviderError. */
  check(account: Account): Promise<void>;
  submitTemplate(account: Account, draft: TemplateDraft): Promise<TemplateState>;
  templateState(account: Account, ref: string): Promise<TemplateState>;
}
/** Falha ao administrar modelos. Só o código: o texto do provedor pode repetir dados enviados. */
export class ProviderError extends Error {
  constructor(readonly code: number | null) {
    super(`provider ${code ?? 'unavailable'}`);
    this.name = 'ProviderError';
  }
}

const TEMPORARY = new Set([1, 2, 4, 80007, 130429, 131000, 131016, 131056, 131057, 133004, 2494100]);
const ACCOUNT = new Set([0, 3, 10, 33, 190, 368, 131005, 131031, 131037, 131042, 131045, 131048, 131063, 131064, 133010]);
const REASON: Record<number, Rejection> = {
  131026: 'unreachable', 131021: 'unreachable', 131030: 'unreachable', 130403: 'unreachable', 130497: 'unreachable', 131049: 'provider_limit', 131066: 'provider_limit', 130472: 'provider_limit', 131050: 'provider_opt_out',
  132000: 'template_unavailable', 132001: 'template_unavailable', 132005: 'template_unavailable', 132007: 'template_unavailable', 132012: 'template_unavailable', 132015: 'template_unavailable', 132016: 'template_unavailable',
};
/** A Meta orienta decidir pelo código, não pelo texto nem pelo status HTTP. */
export function classify(code: number): Exclude<SendResult, { kind: 'accepted' | 'unconfirmed' }> {
  if (TEMPORARY.has(code)) return { kind: 'temporary', code };
  if (ACCOUNT.has(code) || (code >= 200 && code < 300)) return { kind: 'account', code };
  return { kind: 'rejected', code, reason: REASON[code] ?? 'rejected' };
}

const STATES: Record<string, RemoteStatus> = { APPROVED: 'approved', REJECTED: 'rejected', PAUSED: 'paused', DISABLED: 'disabled', PENDING_DELETION: 'disabled', DELETED: 'disabled', ARCHIVED: 'disabled', LIMIT_EXCEEDED: 'disabled' };
const state = (raw: { id?: unknown; status?: unknown; category?: unknown; rejected_reason?: unknown }, fallback: 'marketing' | 'utility'): TemplateState => {
  const [status, category] = [raw.status, raw.category].map((v) => (typeof v === 'string' ? v.toUpperCase() : ''));
  return {
    ref: String(raw.id), status: STATES[status!] ?? 'pending',
    // A Meta pode reclassificar um aviso como marketing. Vale a categoria dela, e o consentimento passa a ser exigido.
    category: category === 'MARKETING' ? 'marketing' : category === 'UTILITY' ? 'utility' : fallback,
    reason: typeof raw.rejected_reason === 'string' && /^[A-Z_]{2,60}$/.test(raw.rejected_reason) && raw.rejected_reason !== 'NONE' ? raw.rejected_reason : null,
  };
};

type Fetch = typeof fetch;
export class CloudWhatsApp implements WhatsAppProvider {
  readonly name = 'cloud';
  constructor(private readonly version: string, private readonly request: Fetch = fetch) {}

  private call(account: Account, path: string, body?: unknown) {
    return this.request(`https://graph.facebook.com/${this.version}/${path}`, {
      method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(15_000), redirect: 'error',
      headers: { Authorization: `Bearer ${account.token}`, ...(body !== undefined && { 'Content-Type': 'application/json' }) }, ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  }

  async send(account: Account, m: TemplateMessage): Promise<SendResult> {
    let res: Response;
    try {
      res = await this.call(account, `${account.phoneNumberId}/messages`, {
        messaging_product: 'whatsapp', recipient_type: 'individual', to: m.to, type: 'template', biz_opaque_callback_data: m.id,
        template: {
          name: m.template, language: { code: m.language },
          ...(m.parameters.length && { components: [{ type: 'body', parameters: m.parameters.map((p) => ({ type: 'text', parameter_name: p.name, text: p.text })) }] }),
        },
      });
    } catch (e) {
      const code = (e as { cause?: { code?: string } }).cause?.code ?? '';
      return ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT'].includes(code) ? { kind: 'temporary', code: null } : { kind: 'unconfirmed' };
    }
    const data = (await res.json().catch(() => null)) as { messages?: { id?: unknown }[]; error?: { code?: unknown } } | null;
    const id = data?.messages?.[0]?.id;
    if (res.ok && typeof id === 'string') return { kind: 'accepted', providerId: id };
    return typeof data?.error?.code === 'number' ? classify(data.error.code) : { kind: 'unconfirmed' };
  }

  private async read(account: Account, path: string, body?: unknown) {
    const res = await this.call(account, path, body).catch(() => null);
    const data = (await res?.json().catch(() => null)) as { id?: unknown; error?: { code?: unknown } } | null | undefined;
    if (!res?.ok || typeof data?.id !== 'string') throw new ProviderError(typeof data?.error?.code === 'number' ? data.error.code : null);
    return data;
  }
  async check(account: Account) {
    await this.read(account, `${account.phoneNumberId}?fields=id`);
    await this.read(account, `${account.wabaId}?fields=id`);
  }
  private async template(account: Account, path: string, fallback: 'marketing' | 'utility', body?: unknown) {
    return state(await this.read(account, path, body), fallback);
  }
  submitTemplate(account: Account, d: TemplateDraft) {
    const names = variablesIn(d.body) as Variable[];
    return this.template(account, `${account.wabaId}/message_templates`, d.category, {
      name: d.name, language: d.language, category: d.category, parameter_format: 'named',
      components: [
        { type: 'body', text: d.body, ...(names.length && { example: { body_text_named_params: names.map((n) => ({ param_name: n, example: exampleValues[n] })) } }) },
        ...(d.category === 'marketing' ? [{ type: 'footer', text: MARKETING_FOOTER }] : []),
      ],
    });
  }
  templateState(account: Account, ref: string) {
    return this.template(account, `${encodeURIComponent(ref)}?fields=status,category,rejected_reason`, 'marketing');
  }
}

/**
 * Simulador. Nada sai da máquina. O final do telefone decide o resultado, para exercitar cada caminho pelo painel:
 * 9991 número sem WhatsApp, 9992 fora do ar, 9993 parou as ofertas no WhatsApp, 9994 enviada e não entregue.
 * Nos demais: enviada, entregue e, em telefones de final par, lida.
 */
export class SimulatedWhatsApp implements WhatsAppProvider {
  readonly name = 'dev';
  readonly sent: TemplateMessage[] = [];
  /** Resultados forçados pelos testes, na ordem. */
  readonly script: SendResult[] = [];
  constructor(private readonly callback?: (account: Account, message: TemplateMessage, providerId: string, statuses: string[]) => void) {}

  send(account: Account, m: TemplateMessage): Promise<SendResult> {
    const end = m.to.slice(-4);
    const scripted = this.script.shift();
    const failure = { 9991: 131026, 9992: 131016, 9993: 131050 }[end];
    const result = scripted ?? (failure ? classify(failure) : { kind: 'accepted' as const, providerId: `wamid.sim-${randomUUID()}` });
    if (result.kind === 'accepted') {
      this.sent.push(m);
      this.callback?.(account, m, result.providerId, end === '9994' ? ['sent'] : ['sent', 'delivered', ...(Number(end) % 2 ? [] : ['read'])]);
    }
    return Promise.resolve(result);
  }
  check() {
    return Promise.resolve();
  }
  submitTemplate(_: Account, d: TemplateDraft): Promise<TemplateState> {
    return Promise.resolve({ ref: `sim-${/reprovar/i.test(d.body) ? 'rejected' : 'approved'}-${d.category}-${randomUUID()}`, status: 'pending', category: d.category, reason: null });
  }
  templateState(_: Account, ref: string): Promise<TemplateState> {
    const [, status, category] = ref.split('-') as [string, 'approved' | 'rejected', 'marketing' | 'utility'];
    return Promise.resolve({ ref, status, category, reason: status === 'rejected' ? 'INVALID_FORMAT' : null });
  }
}

/** Corpo de webhook de status no formato da Meta. Usado pelo simulador e pelos testes. */
export const statusPayload = (phoneNumberId: string, statuses: Record<string, unknown>[]) => JSON.stringify({
  object: 'whatsapp_business_account',
  entry: [{ id: '0', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '', phone_number_id: phoneNumberId }, statuses } }] }],
});

// ---------- Assinatura e credenciais ----------
export const signWebhook = (secret: string, raw: Buffer | string) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
export function verifyWebhook(secret: string, raw: Buffer, signature: string | undefined): boolean {
  const [expected, received] = [Buffer.from(signWebhook(secret, raw)), Buffer.from(signature ?? '')];
  return expected.length === received.length && timingSafeEqual(expected, received);
}

const cipherKey = (secret: string) => createHash('sha256').update(`credentials:${secret}`).digest();
/** AES-256-GCM amarrado à empresa: o texto cifrado de uma não abre no contexto de outra. */
export function seal(secret: string, tenantId: string, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', cipherKey(secret), iv).setAAD(Buffer.from(tenantId));
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
}
export function unseal(secret: string, tenantId: string, sealed: string): string {
  const [version, iv, tag, data] = sealed.split('.');
  if (version !== 'v1' || !iv || !tag || !data) throw new Error('credencial em formato desconhecido');
  const decipher = createDecipheriv('aes-256-gcm', cipherKey(secret), Buffer.from(iv, 'base64url')).setAAD(Buffer.from(tenantId)).setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}
