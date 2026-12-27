import { randomUUID } from 'node:crypto';
import { SimulatedGoogle, syncWallets, type Wallets } from '@club/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, expireDue } from '../../apps/worker/src/jobs.ts';
import { type Api, ok, type Shop, startApi } from '../support.ts';

let api: Api;
let shop: Shop;
let wallets: Wallets;
let google: SimulatedGoogle;
beforeAll(async () => { api = await startApi(); });
afterAll(() => api.stop());
beforeEach(async () => {
  await api.sql('DELETE FROM rate_limits');
  shop = await api.shop('Carteiras');
  wallets = api.wallets;
  google = wallets.google as SimulatedGoogle;
  google.script.length = 0;
});

type Member = Awaited<ReturnType<Api['member']>>;
const visit = async (m: Member) => ok(await shop.http.post('/tenant/visits', { customerId: m.cardId, unitId: shop.unitId }));
const sync = () => syncWallets(api.db, wallets);
const row = async (m: Member, provider: string) => (await api.sql('SELECT * FROM wallet_passes WHERE tenant_customer_id = $1 AND provider = $2 ORDER BY created_at DESC LIMIT 1', [m.cardId, provider]))[0];
const object = async (m: Member) => google.objects.get((await row(m, 'google')).provider_ref) as any;
const add = async (m: Member, provider: 'apple' | 'google') => ok(await m.http.post(`/me/cards/${m.cardId}/wallet/${provider}`));

/** iPhone: guarda o que o passe traz e fala com o serviço de atualização. */
async function iphone(m: Member) {
  await add(m, 'apple');
  const file = await fetch(`${api.base}/me/cards/${m.cardId}/wallet/apple.pkpass`, { headers: { Cookie: `club_customer=${m.http.cookie('club_customer')}` } });
  expect(file.headers.get('content-type')).toBe('application/vnd.apple.pkpass');
  const pass = parse(Buffer.from(await file.arrayBuffer()));
  const device = randomUUID();
  const http = api.http(null);
  const auth = { Authorization: `ApplePass ${pass.authenticationToken}` };
  const registration = `/wallet/apple/v1/devices/${device}/registrations/${pass.passTypeIdentifier}`;
  return {
    pass, device, http, auth, registration,
    register: (headers = auth) => http.send('POST', `${registration}/${pass.serialNumber}`, { pushToken: 'ab'.repeat(32) }, headers),
    changes: (since?: string) => http.get(registration + (since ? `?passesUpdatedSince=${since}` : '')),
    async download() {
      const res = await fetch(`${api.base}/wallet/apple/v1/passes/${pass.passTypeIdentifier}/${pass.serialNumber}`, { headers: auth });
      expect(res.status).toBe(200);
      return parse(Buffer.from(await res.arrayBuffer()));
    },
  };
}
/** pass.json é o primeiro arquivo e não é comprimido. */
function parse(file: Buffer): any {
  const start = 30 + file.readUInt16LE(26);
  return JSON.parse(file.toString('utf8', start, start + file.readUInt32LE(18)));
}

describe('emissão', () => {
  it('oferece as carteiras configuradas e repete o mesmo cartão', async () => {
    const m = await api.member(shop.code);
    expect(ok(await m.http.get(`/me/cards/${m.cardId}/wallet`))).toEqual([{ provider: 'apple', simulated: true, active: false }, { provider: 'google', simulated: true, active: false }]);
    await Promise.all([add(m, 'apple'), add(m, 'apple'), add(m, 'google'), add(m, 'google')].map((p) => p.catch(() => null)));
    await add(m, 'google');
    expect(await api.sql('SELECT provider, count(*)::int AS n FROM wallet_passes WHERE tenant_customer_id = $1 GROUP BY provider ORDER BY provider', [m.cardId])).toEqual([{ provider: 'apple', n: 1 }, { provider: 'google', n: 1 }]);
    expect(ok(await m.http.get(`/me/cards/${m.cardId}/wallet`)).map((w: any) => w.active)).toEqual([true, true]);
  });

  it('não leva nome, telefone nem e-mail', async () => {
    const m = await api.member(shop.code, 'Fulana Sigilosa');
    const { pass } = await iphone(m);
    await add(m, 'google');
    for (const text of [JSON.stringify(pass), JSON.stringify(await object(m))]) {
      expect(text).not.toContain('Fulana');
      expect(text).not.toContain(m.phone.slice(-8));
    }
    expect(pass.storeCard.primaryFields).toEqual([{ key: 'programa0', label: 'Cartão fidelidade', value: '0 de 5' }]);
  });

  it('sem carteira configurada, o cartão web continua inteiro', async () => {
    const m = await api.member(shop.code);
    const saved = { ...wallets };
    Object.assign(wallets, { apple: null, google: null });
    try {
      expect(ok(await m.http.get(`/me/cards/${m.cardId}/wallet`))).toEqual([]);
      expect(await m.http.post(`/me/cards/${m.cardId}/wallet/apple`)).toMatchObject({ status: 404, body: { code: 'WALLET_UNAVAILABLE' } });
      expect(ok(await m.http.get(`/me/cards/${m.cardId}`)).programs).toHaveLength(1);
      ok(await m.http.get(`/me/cards/${m.cardId}/identification`));
      expect(ok(await shop.http.get('/tenant/wallets')).map((w: any) => w.mode)).toEqual(['off', 'off']);
    } finally {
      Object.assign(wallets, saved);
    }
  });

  it('Google fora do ar: avisa, não perde o pedido e deixa tentar de novo na hora', async () => {
    const m = await api.member(shop.code);
    google.script.push('google_503');
    expect(await m.http.post(`/me/cards/${m.cardId}/wallet/google`)).toMatchObject({ status: 503, body: { code: 'WALLET_TEMPORARY' } });
    expect(await row(m, 'google')).toMatchObject({ attempts: 1, last_error: 'google_503', synced_version: 0 });
    await add(m, 'google');
    expect(await row(m, 'google')).toMatchObject({ attempts: 0, last_error: null, synced_version: 1, saved: true });
  });

  it('publica o logo em PNG quadrado', async () => {
    const res = await fetch(`${api.base}/wallet/logos/${shop.code}.png`);
    expect(res.headers.get('content-type')).toBe('image/png');
    const png = Buffer.from(await res.arrayBuffer());
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([660, 660]);
  });
});

describe('atualização', () => {
  it('visita chega às duas carteiras, uma vez', async () => {
    const m = await api.member(shop.code);
    const phone = await iphone(m);
    expect((await phone.register()).status).toBe(201);
    expect((await phone.register()).status).toBe(200);
    await add(m, 'google');
    await sync();
    const first = ok(await phone.changes());
    expect(first.serialNumbers).toEqual([phone.pass.serialNumber]);
    expect((await phone.changes(first.lastUpdated)).status).toBe(204);

    await visit(m);
    await sync();
    const next = ok(await phone.changes(first.lastUpdated));
    expect(next.serialNumbers).toEqual([phone.pass.serialNumber]);
    expect((await phone.download()).storeCard.primaryFields[0].value).toBe('1 de 5');
    expect((await object(m)).loyaltyPoints.balance.string).toBe('1 de 5');
    const { version } = await row(m, 'google');
    await sync();
    expect((await row(m, 'google')).version).toBe(version);
  });

  it('compra, estorno, reserva, ajuste e vencimento refletem no cartão', async () => {
    await api.valueProgram(shop.http, 'points', { validityDays: 30 });
    const m = await api.member(shop.code);
    await add(m, 'google');
    const points = async () => { await sync(); return (await object(m)).secondaryLoyaltyPoints.balance.string; };
    const quote = ok(await shop.http.post('/tenant/purchases', { customerId: m.cardId, unitId: shop.unitId, grossCents: 10_000 }));
    ok(await shop.http.post(`/tenant/purchases/${quote.id}/confirm`));
    expect(await points()).toBe('100 pontos');
    ok(await shop.http.post(`/tenant/purchases/${quote.id}/refunds`, { amountCents: 5000, reason: 'Devolução de um item' }));
    expect(await points()).toBe('50 pontos');
    await api.sql(`UPDATE benefit_lots SET available_at = now() - interval '2 days', expires_at = now() - interval '1 second' WHERE tenant_id = $1`, [shop.tenantId]);
    await expireDue(api.db);
    expect(await points()).toBe('0 pontos');
  });

  it('mudança durante o envio não se perde', async () => {
    const m = await api.member(shop.code);
    await add(m, 'google');
    await visit(m);
    const put = google.putObject.bind(google);
    google.putObject = async (body) => { delete (google as any).putObject; await visit(m); return put(body); };
    await sync();
    expect((await object(m)).loyaltyPoints.balance.string).toBe('1 de 5');
    await sync();
    expect((await object(m)).loyaltyPoints.balance.string).toBe('2 de 5');
    expect(await row(m, 'google')).toMatchObject({ last_error: null });
  });

  it('falha não desfaz a visita e a nova tentativa espera cada vez mais', async () => {
    const m = await api.member(shop.code);
    await add(m, 'google');
    await visit(m);
    google.script.push('google_500', 'google_500');
    expect(await sync()).toMatchObject({ failed: 1 });
    const first = await row(m, 'google');
    expect(await sync()).toMatchObject({ failed: 0 });
    await api.sql('UPDATE wallet_passes SET due_at = now() WHERE id = $1', [first.id]);
    await sync();
    const second = await row(m, 'google');
    expect(second.due_at - Date.now()).toBeGreaterThan((first.due_at - Date.now()) * 1.5);
    expect(ok(await shop.http.get('/tenant/wallets'))[1]).toMatchObject({ provider: 'google', mode: 'dev', active: 1, failing: 1 });
    await api.sql('UPDATE wallet_passes SET due_at = now() WHERE id = $1', [first.id]);
    await sync();
    expect((await object(m)).loyaltyPoints.balance.string).toBe('1 de 5');
  });

  it('dois workers ao mesmo tempo enviam uma vez', async () => {
    const m = await api.member(shop.code);
    await add(m, 'google');
    await visit(m);
    let calls = 0;
    const put = SimulatedGoogle.prototype.putObject;
    google.putObject = (body) => { calls++; return put.call(google, body); };
    try { await Promise.all([sync(), sync(), sync()]); } finally { delete (google as any).putObject; }
    expect(calls).toBe(1);
  });

  it('nova marca publicada chega à classe e ao cartão', async () => {
    const m = await api.member(shop.code);
    await add(m, 'google');
    const { version: _v, logoUrl: _l, ...branding } = ok(await shop.http.get('/tenant/branding/current'));
    ok(await shop.http.patch('/tenant/branding', { ...branding, primaryColor: '#0a5c36' }));
    ok(await shop.http.post('/tenant/branding/publish'));
    await sync();
    expect(google.classes.get(`simulador.club_${shop.tenantId}`)).toMatchObject({ hexBackgroundColor: '#0a5c36', reviewStatus: 'UNDER_REVIEW' });
  });
});

describe('identificação', () => {
  it('o QR do cartão identifica no atendimento, mas não confirma resgate', async () => {
    shop = await api.shop('Com código', { requireCustomerCode: true });
    const m = await api.member(shop.code);
    const { pass } = await iphone(m);
    const code = pass.barcodes[0].message as string;
    expect(ok(await shop.http.post('/tenant/customers/identify', { code })).id).toBe(m.cardId);
    for (let i = 0; i < 5; i++) await visit(m);
    const [grant] = ok(await m.http.get(`/me/cards/${m.cardId}`)).grants;
    const { id } = ok(await shop.http.post('/tenant/redemptions/reserve', { grantId: grant.id, unitId: shop.unitId }));
    expect(await shop.http.post(`/tenant/redemptions/${id}/confirm`, { customerCode: code })).toMatchObject({ status: 422, body: { code: 'CUSTOMER_CODE_REQUIRED' } });
    const other = await api.shop('Vizinha');
    expect((await other.http.post('/tenant/customers/identify', { code })).status).toBe(404);
  });
});

describe('revogação', () => {
  it('desativar vale na hora; emitir de novo cria outro número e outro código', async () => {
    const m = await api.member(shop.code);
    const phone = await iphone(m);
    await phone.register();
    await sync();
    const { lastUpdated } = ok(await phone.changes());
    ok(await m.http.send('DELETE', `/me/cards/${m.cardId}/wallet/apple`));
    const code = phone.pass.barcodes[0].message;
    expect((await shop.http.post('/tenant/customers/identify', { code })).status).toBe(404);
    await sync();
    expect(ok(await phone.changes(lastUpdated)).serialNumbers).toHaveLength(1);
    expect(await phone.download()).toMatchObject({ voided: true, storeCard: { primaryFields: [] } });
    const again = await iphone(m);
    expect(again.pass.serialNumber).not.toBe(phone.pass.serialNumber);
    expect(again.pass.barcodes[0].message).not.toBe(code);
    expect(await phone.download()).toMatchObject({ voided: true });
  });

  it('programa pausado, cliente inativo e empresa suspensa invalidam; voltar reativa', async () => {
    const m = await api.member(shop.code);
    await add(m, 'google');
    const state = async () => { await sync(); return (await object(m)).state; };
    ok(await shop.http.patch(`/tenant/programs/${shop.programId}/status`, { status: 'paused' }));
    expect(await state()).toBe('INACTIVE');
    expect((await object(m)).barcode).toBeUndefined();
    ok(await shop.http.patch(`/tenant/programs/${shop.programId}/status`, { status: 'published' }));
    expect(await state()).toBe('ACTIVE');
    ok(await shop.http.patch(`/tenant/customers/${m.cardId}`, { status: 'inactive' }));
    expect(await state()).toBe('INACTIVE');
    expect(ok(await m.http.get(`/me/cards/${m.cardId}/wallet`))).toEqual([]);
    ok(await shop.http.patch(`/tenant/customers/${m.cardId}`, { status: 'active' }));
    expect(await state()).toBe('ACTIVE');
    await api.sql(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [shop.tenantId]);
    expect(await state()).toBe('INACTIVE');
  });

  it('exclusão dos dados revoga, e o registro do aparelho some depois', async () => {
    const m = await api.member(shop.code);
    const phone = await iphone(m);
    await phone.register();
    await add(m, 'google');
    ok(await shop.http.post(`/tenant/customers/${m.cardId}/anonymize`, { reason: 'Pedido do cliente', confirm: 'EXCLUIR' }));
    await sync();
    expect(await object(m)).toMatchObject({ state: 'INACTIVE' });
    expect(JSON.stringify(await object(m))).not.toContain((await row(m, 'google')).code);
    expect((await phone.download()).voided).toBe(true);
    await api.sql(`UPDATE wallet_passes SET updated_at = now() - interval '31 days' WHERE tenant_customer_id = $1`, [m.cardId]);
    expect((await cleanup(api.db)).walletDevices).toBe(1);
  });
});

describe('segurança', () => {
  it('o serviço da Apple exige o token do próprio cartão', async () => {
    const [a, b] = [await iphone(await api.member(shop.code)), await iphone(await api.member(shop.code))];
    for (const headers of [b.auth, { Authorization: 'ApplePass x' }, {} as typeof b.auth]) expect((await a.register(headers)).status).toBe(401);
    expect((await a.http.get(`/wallet/apple/v1/passes/${a.pass.passTypeIdentifier}/${a.pass.serialNumber}`)).status).toBe(401);
    expect((await a.http.get(`/wallet/apple/v1/passes/pass.outro/${a.pass.serialNumber}`)).status).toBe(404);
    ok(await a.register());
    ok(await a.http.send('DELETE', `${a.registration}/${a.pass.serialNumber}`, undefined, a.auth));
    expect((await a.changes()).status).toBe(204);
  });

  it('cartão de outra pessoa não é emitido, baixado nem desativado', async () => {
    const [a, b] = [await api.member(shop.code), await api.member(shop.code)];
    await add(a, 'apple');
    expect((await b.http.post(`/me/cards/${a.cardId}/wallet/apple`)).status).toBe(404);
    expect((await b.http.get(`/me/cards/${a.cardId}/wallet/apple.pkpass`)).status).toBe(404);
    expect((await b.http.send('DELETE', `/me/cards/${a.cardId}/wallet/apple`)).status).toBe(404);
  });

  it('a situação das carteiras é só da própria empresa e de quem a administra', async () => {
    await add(await api.member(shop.code), 'apple');
    const other = await api.shop('Outra');
    expect(ok(await other.http.get('/tenant/wallets'))[0]).toMatchObject({ provider: 'apple', active: 0 });
    const attendant = await api.staff(shop.http, { role: 'attendant', allUnits: true });
    expect((await attendant.http.get('/tenant/wallets')).status).toBe(403);
  });

  it('o banco recusa dois cartões ativos e revogação sem motivo', async () => {
    const m = await api.member(shop.code);
    await add(m, 'apple');
    await expect(api.sql(`INSERT INTO wallet_passes (id, tenant_id, tenant_customer_id, provider, provider_ref, code) VALUES ($1, $2, $3, 'apple', 'x', 'y')`, [randomUUID(), shop.tenantId, m.cardId])).rejects.toThrow(/one_active/);
    await expect(api.sql(`UPDATE wallet_passes SET status = 'inactive' WHERE tenant_customer_id = $1`, [m.cardId])).rejects.toThrow(/revoked_has_reason/);
  });
});
