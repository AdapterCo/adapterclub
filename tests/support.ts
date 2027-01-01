/** API real sobre um banco clonado, com clientes HTTP que guardam cookies como um navegador. */
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {
  type CashbackRules, type CouponRules, DEFAULT_CASHBACK_RULES, DEFAULT_COUPON_RULES, DEFAULT_POINTS_RULES, DEFAULT_REFERRAL_RULES, DEFAULT_STAMP_RULES, type PointsRules, type ReferralRules, type StampRules,
} from '@club/contracts';
import { loadEnv } from '@club/config';
import { Db } from '@club/db';
import type { Wallets } from '@club/domain';
import pg from 'pg';
import { expect, inject, vi } from 'vitest';
import { DevMessenger, Messenger } from '../apps/api/src/adapters.ts';
import { createApp } from '../apps/api/src/app.ts';
import { WALLETS } from '../apps/api/src/wallets.ts';

export const ADMIN = 'http://admin.test';
export const CARD = 'http://card.test';
export const PASSWORD = 'senha-ficticia-123';

export type Reply = { status: number; body: any; headers: Headers };

export class Http {
  private cookies = new Map<string, string>();
  constructor(private readonly base: string, private readonly origin: string | null) {}
  cookie(name: string, value?: string) {
    if (value !== undefined) this.cookies.set(name, value);
    return this.cookies.get(name);
  }
  async send(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const form = body instanceof FormData;
    const res = await fetch(`${this.base}${url}`, {
      method,
      headers: {
        ...(this.origin && { Origin: this.origin }), ...(body !== undefined && !form && { 'Content-Type': 'application/json' }),
        Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '), ...headers,
      },
      ...(body !== undefined && { body: form ? body : JSON.stringify(body) }),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const at = pair!.indexOf('=');
      this.cookies.set(pair!.slice(0, at), pair!.slice(at + 1));
    }
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  }
  get = (url: string) => this.send('GET', url);
  post = (url: string, body: unknown = {}, key: string = randomUUID()) => this.send('POST', url, body, { 'Idempotency-Key': key });
  patch = (url: string, body: unknown) => this.send('PATCH', url, body);
}

export type Owner = { http: Http; email: string; tenantId: string; unitId: string };
export type Shop = Owner & { programId: string; rewardId: string; url: string; code: string };
export type Customer = { http: Http; phone: string };

export const ok = (r: Reply) => {
  expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  return r.body;
};

export async function startApi(overrides: Record<string, string> = {}) {
  const name = `t_${randomUUID().replaceAll('-', '')}`;
  const ownerUrl = new URL(inject('ownerUrl'));
  const admin = new pg.Client({ connectionString: ownerUrl.href.replace(/\/[^/]*$/, '/postgres') });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name} TEMPLATE adapter_club`);
  await admin.end();
  const at = (url: string) => url.replace(/\/[^/]*$/, `/${name}`);

  const env = loadEnv({
    APP_ENV: 'test', LOG_LEVEL: process.env.TEST_LOG ?? 'silent', DATABASE_URL: at(inject('appUrl')), API_URL: 'http://api.test', ADMIN_URL: ADMIN, CARD_URL: CARD,
    SESSION_SECRET: randomUUID() + randomUUID(), OTP_PROVIDER: 'dev', EMAIL_PROVIDER: 'dev', WHATSAPP_PROVIDER: 'dev', APPLE_WALLET_PROVIDER: 'dev', GOOGLE_WALLET_PROVIDER: 'dev', BILLING_PROVIDER: 'sandbox', BILLING_WEBHOOK_SECRET: 'test-billing-secret-'.repeat(2), WHATSAPP_APP_SECRET: 'test-app-secret-123', WHATSAPP_VERIFY_TOKEN: 'test-verify-token-123', STORAGE_DIR: path.join(os.tmpdir(), 'adapter-club-files', name), ...overrides,
  });
  const { app, document } = await createApp(env);
  await app.listen(0);
  const base = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}/v1`;
  const owner = new pg.Client({ connectionString: at(inject('ownerUrl')) });
  await owner.connect();
  const db = app.get(Db);
  const messages = app.get<DevMessenger>(Messenger);
  let phones = 0;

  const api = {
    base, db, env, document, messages, wallets: app.get<Wallets>(WALLETS),
    /** SQL como dono do banco: só para preparar cenários e conferir resultados. */
    sql: async (text: string, values: unknown[] = []) => (await owner.query(text, values)).rows,
    http: (origin: string | null) => new Http(base, origin),
    async stop() {
      await owner.end();
      await db.close();
      await app.close();
    },

    async owner(label: string): Promise<Owner> {
      const http = new Http(base, ADMIN);
      const email = `dono-${randomUUID().slice(0, 8)}@exemplo.test`;
      ok(await http.post('/auth/staff/register', { name: `Dono ${label}`, email, password: PASSWORD }));
      const tenant = ok(await http.post('/tenants', { name: `Loja ${label}`, segment: 'Barbearia', unitName: 'Centro' }));
      const [unit] = ok(await http.get('/tenant/units'));
      return { http, email, tenantId: tenant.id as string, unitId: unit.id as string };
    },
    async program(http: Http, rules: Partial<StampRules> = {}, name = 'Cartão fidelidade') {
      const reward = ok(await http.post('/tenant/rewards', { kind: 'service', name: 'Corte grátis' }));
      const program = ok(await http.post('/tenant/programs', {
        type: 'stamp', name, rewardId: reward.id, rules: { ...DEFAULT_STAMP_RULES, target: 5, minIntervalMinutes: 0, ...rules },
      }));
      ok(await http.post(`/tenant/programs/${program.id}/publish`));
      return { programId: program.id as string, rewardId: reward.id as string };
    },
    async valueProgram(http: Http, type: 'points' | 'cashback', rules: Partial<PointsRules & CashbackRules> = {}): Promise<string> {
      const defaults = type === 'points' ? DEFAULT_POINTS_RULES : DEFAULT_CASHBACK_RULES;
      const program = ok(await http.post('/tenant/programs', { type, name: type === 'points' ? 'Pontos' : 'Cashback', rules: { ...defaults, ...rules } }));
      ok(await http.post(`/tenant/programs/${program.id}/publish`));
      return program.id as string;
    },
    async coupon(http: Http, rules: Partial<CouponRules> = {}, fields: Record<string, unknown> = {}) {
      const coupon = ok(await http.post('/tenant/coupons', {
        name: 'Campanha', mode: 'public', startsOn: null, endsOn: null, maxUses: null, rules: { ...DEFAULT_COUPON_RULES, ...rules },
        ...(fields.mode !== 'individual' && { code: `C${randomUUID().replaceAll('-', '').slice(0, 10)}` }), ...fields,
      }));
      return ok(await http.patch(`/tenant/coupons/${coupon.id}/status`, { status: 'active' })) as { id: string; code: string };
    },
    /** O link chega em segundo plano, depois da resposta do cadastro. */
    async emailLink(email: string, purpose: 'password_reset' | 'email_confirm'): Promise<string> {
      return vi.waitFor(() => {
        const m = messages.last(email);
        if (m?.channel !== 'email' || m.purpose !== purpose) throw new Error('sem e-mail');
        return m.link.split('#')[1]!;
      }, 5_000);
    },
    confirmEmail: async (owner: { http: Http; email: string }) => ok(await owner.http.post('/auth/staff/email/confirm', { token: await api.emailLink(owner.email, 'email_confirm') })),
    /** Empresa publicada, pronta para receber clientes. */
    async shop(label: string, rules: Partial<StampRules> = {}): Promise<Shop> {
      const owner = await api.owner(label);
      await api.confirmEmail(owner);
      const program = await api.program(owner.http, rules);
      ok(await owner.http.post('/tenant/branding/publish'));
      ok(await owner.http.post('/tenant/publication', { status: 'published' }));
      const { url } = ok(await owner.http.get('/tenant/capture-link'));
      return { ...owner, ...program, url: url as string, code: (url as string).split('/c/')[1]! };
    },
    newPhone: (): string => `+55119${String(10_000_000 + ++phones)}`,
    async customer(phone: string = api.newPhone()): Promise<Customer> {
      const http = new Http(base, CARD);
      ok(await http.post('/auth/customer/otp/request', { phone }));
      const message = messages.last(phone);
      if (message?.purpose !== 'otp') throw new Error('OTP não enviado');
      ok(await http.post('/auth/customer/otp/verify', { phone, code: message.code }));
      return { http, phone };
    },
    async member(code: string, name = 'Cliente Teste', phone?: string): Promise<Customer & { cardId: string }> {
      const customer = await api.customer(phone);
      const { cardId } = ok(await customer.http.post(`/public/establishments/${code}/join`, { name, acceptTerms: true }));
      return { ...customer, cardId: cardId as string };
    },
    referralProgram: async (http: Http, rules: Partial<ReferralRules>) => ok(await http.post('/tenant/referrals/program', { ...DEFAULT_REFERRAL_RULES, ...rules })),
    refCode: async (m: { http: Http; cardId: string }): Promise<string> => new URL(ok(await m.http.get(`/me/cards/${m.cardId}/referral`)).url).searchParams.get('ref')!,
    /** Cliente que abriu o link de `code` e se cadastrou. */
    async invited(shopCode: string, code: string, body: Record<string, unknown> = {}) {
      const customer = await api.customer();
      const sessionId = randomUUID();
      ok(await customer.http.post(`/public/establishments/${shopCode}/sessions`, { sessionId, referralCode: code }));
      const joined = ok(await customer.http.post(`/public/establishments/${shopCode}/join`, { name: 'Pessoa Indicada', acceptTerms: true, ...body, referral: { code, sessionId } }));
      return { ...customer, cardId: joined.cardId as string, referred: joined.referred as boolean };
    },
    /** Liga o simulador e tira o horário de silêncio, para o teste não depender da hora em que roda. */
    async whatsapp(http: Http, settings: Record<string, unknown> = {}) {
      ok(await http.post('/tenant/messaging/connection/simulator'));
      ok(await http.send('PUT', '/tenant/messaging/settings', {
        quietStart: 0, quietEnd: 0, weeklyCap: 7, perMinute: 1000, attributionDays: 7, notifications: { redemption_confirmed: null, refund_confirmed: null }, ...settings,
      }));
    },
    /** Modelo aprovado pelo simulador. */
    async template(http: Http, body = 'Olá {{nome}}, temos uma novidade para você.', category: 'marketing' | 'utility' = 'marketing'): Promise<string> {
      const { id } = ok(await http.post('/tenant/message-templates', { name: `Modelo ${randomUUID().slice(0, 8)}`, category, body }));
      ok(await http.post(`/tenant/message-templates/${id}/submit`));
      expect(ok(await http.post(`/tenant/message-templates/${id}/sync`)).status).toBe('approved');
      return id as string;
    },
    accept: async (m: { http: Http; cardId: string }) => ok(await m.http.patch('/me/preferences', { cardId: m.cardId, marketing: true })),
    async staff(owner: Http, scope: Record<string, unknown>) {
      const email = `equipe-${randomUUID().slice(0, 8)}@exemplo.test`;
      const { id } = ok(await owner.post('/tenant/members', { name: 'Pessoa Equipe', email, password: PASSWORD, allUnits: false, unitIds: [], ...scope }));
      const http = new Http(base, ADMIN);
      ok(await http.post('/auth/staff/login', { email, password: PASSWORD }));
      return { http, email, id: id as string };
    },
    /** Extrato, saldo da conta e cartão aberto (ou lotes) precisam coincidir, lote por lote. */
    async assertReconciled(): Promise<number> {
      const rows = await api.sql(`
        SELECT p.type::text, a.balance::int, a.debt::int, coalesce((SELECT sum(quantity) FROM benefit_ledger l WHERE l.account_id = a.id), 0)::int AS ledger,
          coalesce((SELECT progress FROM stamp_cycles c WHERE c.account_id = a.id AND c.status = 'open'), 0) AS progress,
          coalesce((SELECT sum(remaining) FROM benefit_lots b WHERE b.account_id = a.id), 0)::int AS lots
        FROM loyalty_accounts a JOIN programs p ON p.id = a.program_id`);
      for (const r of rows) expect(r).toMatchObject({ ledger: r.balance - r.debt, ...(r.type === 'stamp' ? { progress: r.balance, debt: 0 } : { lots: r.balance }) });
      const lots = await api.sql(`
        SELECT l.granted::int, l.remaining::int, l.reserved::int,
          coalesce(sum(m.amount) FILTER (WHERE m.type IN ('consume', 'reverse', 'expire', 'adjust', 'debt')), 0)::int AS spent,
          coalesce(sum(CASE m.type WHEN 'reserve' THEN m.amount WHEN 'release' THEN -m.amount WHEN 'consume' THEN -m.amount END), 0)::int AS held
        FROM benefit_lots l LEFT JOIN benefit_allocations m ON m.lot_id = l.id GROUP BY l.id`);
      for (const l of lots) expect(l).toMatchObject({ remaining: l.granted - l.spent, reserved: l.held });
      return rows.length;
    },
  };
  return api;
}
export type Api = Awaited<ReturnType<typeof startApi>>;
