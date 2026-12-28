/** Dados fictícios de desenvolvimento, criados pela própria API: passam pelas mesmas validações e regras. */
import { randomUUID } from 'node:crypto';
import { loadEnv } from '@club/config';
import { DEFAULT_CASHBACK_RULES, DEFAULT_COUPON_RULES, DEFAULT_POINTS_RULES, DEFAULT_REFERRAL_RULES, DEFAULT_STAMP_RULES, FEATURES, ROLES, SEGMENT_TEMPLATES } from '@club/contracts';
import { Db } from '@club/db';
import { type DevMessenger, Messenger } from '../src/adapters.ts';
import { createApp } from '../src/app.ts';

const env = loadEnv();
if (env.APP_ENV !== 'development' && env.APP_ENV !== 'test') throw new Error('Seed só roda em development ou test.');

const PASSWORD = 'senha-ficticia-123';
const SHOPS = [
  { name: 'Barbearia Exemplo', slug: 'barbearia', segment: 'Barbearia', units: ['Centro', 'Bairro Alto'], reward: 'Corte grátis', target: 10, primary: '#1f4d3a', secondary: '#f2b705', phone: 9000,
    items: [['service', 'Corte', 4_500], ['service', 'Barba', 3_000], ['product', 'Pomada', 3_500]] },
  { name: 'Café Modelo', slug: 'cafe', segment: 'Cafeteria', units: ['Praça', 'Estação'], reward: 'Café e pão de queijo', target: 8, primary: '#8a3324', secondary: '#ffd9a0', phone: 9100,
    items: [['product', 'Café coado', 800], ['product', 'Pão de queijo', 700], ['product', 'Bolo do dia', 1_250]] },
];
const PEOPLE = [['Ana Fictícia', 3], ['Bruno Fictício', 0], ['Carla Fictícia', 7], ['Davi Fictício', 12]] as const;

const { app } = await createApp({ ...env, LOG_LEVEL: 'warn' });
await app.listen(0);
const base = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}/v1`;
const messages = app.get<DevMessenger>(Messenger);

type Json = Record<string, unknown> & { id: string };
function client(origin: string) {
  const cookies = new Map<string, string>();
  return async <T = Json>(method: string, url: string, body?: unknown): Promise<T> => {
    const res = await fetch(base + url, {
      method,
      headers: { Origin: origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID(), Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';')[0]!;
      cookies.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${text}`);
    return (text ? JSON.parse(text) : null) as T;
  };
}

try {
  const db = app.get(Db);
  if (await db.client.staff_users.findFirst({ where: { login: `dono@${SHOPS[0]!.slug}.exemplo.test` } })) {
    console.log('Os dados fictícios já existem. Nada foi alterado.');
  } else {
    // Administração da plataforma e planos fictícios: preços e limites só para testar as telas.
    const admin = client(env.ADMIN_URL);
    await admin('POST', '/auth/staff/register', { name: 'Administração Fictícia', email: 'admin@plataforma.exemplo.test', password: PASSWORD });
    await db.client.staff_users.updateMany({ where: { login: 'admin@plataforma.exemplo.test' }, data: { is_platform_admin: true } });
    await admin('POST', '/platform/plans', { name: 'Essencial fictício', description: 'Exemplo para testes: carimbos e pontos em uma unidade.', priceCents: 4_990, features: ['points', 'coupons'], limits: { units: 1, members: 3, customers: 200 }, trialDays: 14, graceDays: 5 });
    await admin('POST', '/platform/plans', { name: 'Completo fictício', description: 'Exemplo para testes: todos os recursos, com limites altos.', priceCents: 19_990, features: [...FEATURES], limits: { units: 10, members: 50, customers: 20_000, messagesPerMonth: 5_000, automations: 20, integrations: 5 }, trialDays: 14, graceDays: 10 });

    for (const shop of SHOPS) {
      const owner = client(env.ADMIN_URL);
      await owner('POST', '/auth/staff/register', { name: `Dono ${shop.name}`, email: `dono@${shop.slug}.exemplo.test`, password: PASSWORD });
      await owner('POST', '/tenants', { name: shop.name, segment: shop.segment, unitName: shop.units[0] });
      await owner('POST', '/tenant/units', { name: shop.units[1], address: 'Rua Fictícia, 100' });
      const units = await owner<Json[]>('GET', '/tenant/units');
      const reward = await owner('POST', '/tenant/rewards', { kind: 'service', name: shop.reward, terms: 'Uma por cliente em cada visita.' });
      const program = await owner('POST', '/tenant/programs', { type: 'stamp', name: 'Cartão fidelidade', rewardId: reward.id, rules: { ...DEFAULT_STAMP_RULES, target: shop.target, allowStacking: true } });
      const points = await owner('POST', '/tenant/programs', { type: 'points', name: 'Pontos', rules: { ...DEFAULT_POINTS_RULES, allowStacking: true } });
      const cashback = await owner('POST', '/tenant/programs', { type: 'cashback', name: 'Cashback', rules: { ...DEFAULT_CASHBACK_RULES, allowStacking: true } });
      for (const { id } of [program, points, cashback]) await owner('POST', `/tenant/programs/${id}/publish`);
      const items: Json[] = [];
      for (const [kind, name, priceCents] of shop.items) items.push(await owner('POST', '/tenant/catalog-items', { kind, name, priceCents }));
      await owner('POST', '/tenant/rewards', { kind: 'product', name: 'Brinde da casa', pointsProgramId: points.id, pointsCost: 50, stock: 20 });
      const coupon = await owner('POST', '/tenant/coupons', {
        name: 'Boas-vindas', mode: 'public', code: 'BEMVINDO10', startsOn: null, endsOn: null, maxUses: 100, rules: { ...DEFAULT_COUPON_RULES, minPurchaseCents: 2_000 },
      });
      await owner('PATCH', `/tenant/coupons/${coupon.id}/status`, { status: 'active' });
      for (const template of SEGMENT_TEMPLATES) await owner('POST', '/tenant/segments', template);
      const tag = await owner('POST', '/tenant/tags', { name: 'Prefere sábado' });
      await owner('POST', '/tenant/tags', { name: 'Novo', rule: SEGMENT_TEMPLATES[0]!.filter });
      await owner('POST', '/tenant/referrals/program', {
        ...DEFAULT_REFERRAL_RULES, referrer: { kind: 'points', programId: points.id, amount: 50 }, referred: { kind: 'points', programId: points.id, amount: 20 },
      });
      if (env.WHATSAPP_PROVIDER === 'dev') await owner('POST', '/tenant/messaging/connection/simulator');
      const template = await owner('POST', '/tenant/message-templates', { name: 'Sentimos sua falta', category: 'marketing', body: 'Olá {{nome}}, faz tempo que você não aparece na {{empresa}}. Seu cartão está em {{link}} e continua valendo.' });
      // Ficam em rascunho: nada sai sem alguém revisar no painel.
      await owner('POST', '/tenant/campaigns', { name: 'Trazer de volta', objective: 'Exemplo fictício', templateId: template.id, segmentId: null, unitId: null, couponCampaignId: null, maxRecipients: null });
      await owner('POST', '/tenant/automations', {
        name: 'Boas-vindas', definition: { trigger: { type: 'customer_joined' }, conditions: null, templateId: null, benefit: { kind: 'points', programId: points.id, amount: 10 }, tagId: null, cooldownDays: 0, startsOn: null, endsOn: null, maxPerCustomer: 1, maxPerMonth: 100 },
      });
      // Sem chave: gere uma pelo painel, onde ela aparece uma única vez.
      await owner('POST', '/tenant/integrations', { type: 'pos', name: 'PDV de exemplo', allUnits: true });
      const { draft } = await owner<{ draft: Record<string, unknown> }>('GET', '/tenant/branding');
      await owner('PATCH', '/tenant/branding', {
        headline: `Junte carimbos na ${shop.name}`, description: 'Dados fictícios para desenvolvimento.', terms: draft.terms, privacyNotice: draft.privacyNotice,
        primaryColor: shop.primary, secondaryColor: shop.secondary,
      });
      await owner('POST', '/tenant/branding/publish');
      await owner('POST', '/tenant/publication', { status: 'published' });

      for (const role of ROLES.filter((r) => r !== 'owner')) {
        const email = `${role}@${shop.slug}.exemplo.test`;
        // Atendente fica só na primeira unidade, para exercitar o escopo.
        const scope = role === 'attendant' ? { allUnits: false, unitIds: [units[0]!.id] } : { allUnits: true };
        await owner('POST', '/tenant/members', { email, role, ...scope });
        const invite = messages.last(email);
        if (invite?.purpose !== 'invite') throw new Error('Convite não gerado');
        await client(env.ADMIN_URL)('POST', '/auth/staff/invite/accept', { token: invite.link.split('#')[1], name: `Pessoa ${role}`, password: PASSWORD });
      }

      const { url } = await owner<{ url: string }>('GET', '/tenant/capture-link');
      const code = url.split('/c/')[1]!;
      let referral = '';
      for (const [i, [name, stamps]] of PEOPLE.entries()) {
        const customer = client(env.CARD_URL);
        const phone = `+55119${shop.phone}000${i + 1}`;
        if (env.OTP_PROVIDER !== 'off') {
          await customer('POST', '/auth/customer/otp/request', { phone });
          const otp = messages.last(phone);
          if (otp?.purpose !== 'otp') throw new Error('Código não gerado');
          await customer('POST', '/auth/customer/otp/verify', { phone, code: otp.code });
        }
        const { cardId } = await customer<{ cardId: string }>('POST', `/public/establishments/${code}/join`, { name, phone, acceptTerms: true, marketingOptIn: i % 2 === 0, ...(referral && { referral: { code: referral } }) });
        // Um dos clientes fica sem confirmação, para experimentar essa etapa no atendimento.
        if (i !== 1) {
          const { code: shown } = await customer<{ code: string }>('GET', `/me/cards/${cardId}/identification`);
          await owner('POST', `/tenant/customers/${cardId}/confirm`, { customerCode: shown });
        }
        if (i === 0) {
          referral = new URL((await customer<{ url: string }>('GET', `/me/cards/${cardId}/referral`)).url).searchParams.get('ref')!;
          await owner('POST', `/tenant/customers/${cardId}/tags`, { tagId: tag.id, assigned: true });
        }
        if (!stamps) continue;
        await owner('POST', '/tenant/visits', { customerId: cardId, unitId: units[i % units.length]!.id });
        await owner('POST', '/tenant/loyalty/adjustments', { customerId: cardId, programId: program.id, unitId: units[0]!.id, quantity: stamps - 1, reason: 'Saldo inicial fictício' });
        const purchase = await owner('POST', '/tenant/purchases', { customerId: cardId, unitId: units[0]!.id, items: [items[0]!, items[1 + (i % 2)]!].map((x) => ({ catalogItemId: x.id, name: x.name, quantity: 1, unitCents: x.priceCents })) });
        await owner('POST', `/tenant/purchases/${purchase.id}/confirm`, {});
      }
      console.log(`${shop.name}: ${url}`);
    }
    console.log(`Entre no painel com dono@barbearia.exemplo.test ou dono@cafe.exemplo.test. A administração da plataforma é admin@plataforma.exemplo.test. Senha de todas as contas fictícias: ${PASSWORD}`);
  }
} finally {
  await app.get(Db).close();
  await app.close();
}
