import { randomUUID } from 'node:crypto';
import jsQR from 'jsqr';
import { PNG } from 'pngjs';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Api, CARD, ok, startApi } from '../support.ts';

let api: Api;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.stop());

const decode = (png: Buffer) => {
  const { data, width, height } = PNG.sync.read(png);
  return jsQR(new Uint8ClampedArray(data), width, height)?.data;
};

describe('link permanente e QR Code', () => {
  it('PNG e SVG decodificam exatamente a URL exibida', async () => {
    const shop = await api.shop('QR');
    const link = ok(await shop.http.get('/tenant/capture-link'));
    expect(link.url).toMatch(new RegExp(`^${CARD}/c/[A-Z2-9]{12}$`));
    expect(decode(Buffer.from(link.png.split(',')[1], 'base64'))).toBe(link.url);
    expect(decode(await sharp(Buffer.from(link.svg)).resize(600).flatten({ background: '#fff' }).png().toBuffer())).toBe(link.url);
  });
  it('não muda com nome, marca ou pausa, e o banco impede a troca', async () => {
    const shop = await api.shop('Fixo');
    ok(await shop.http.patch('/tenant', { name: 'Nome Novo' }));
    ok(await shop.http.post('/tenant/publication', { status: 'paused' }));
    ok(await shop.http.post('/tenant/publication', { status: 'published' }));
    expect(ok(await shop.http.get('/tenant/capture-link')).url).toBe(shop.url);
    await expect(api.sql(`UPDATE tenants SET public_code = 'X' WHERE id = $1`, [shop.tenantId])).rejects.toThrow(/permanent/);
  });
  it('abrir o link não concede benefício nem registra visita', async () => {
    const shop = await api.shop('Abrir');
    const member = await api.member(shop.code);
    for (let i = 0; i < 5; i++) {
      ok(await member.http.get(`/public/establishments/${shop.code}`));
      expect((await member.http.post(`/public/establishments/${shop.code}/sessions`, { sessionId: randomUUID() })).status).toBe(204);
    }
    const card = ok(await member.http.get(`/me/cards/${member.cardId}`));
    expect(card.programs[0].progress).toBe(0);
    expect(card.grants).toEqual([]);
    expect(await api.sql('SELECT 1 FROM visits WHERE tenant_id = $1', [shop.tenantId])).toEqual([]);
  });
});

describe('publicação', () => {
  it('exige marca e programa publicados; antes disso a página não existe', async () => {
    const owner = await api.owner('Rascunho');
    const { url } = ok(await owner.http.get('/tenant/capture-link'));
    const code = url.split('/c/')[1];
    const publish = () => owner.http.post('/tenant/publication', { status: 'published' });
    expect((await publish()).body.code).toBe('BRANDING_NOT_PUBLISHED');
    ok(await owner.http.post('/tenant/branding/publish'));
    expect((await publish()).body.code).toBe('NO_PUBLISHED_PROGRAM');
    await api.program(owner.http);
    expect((await api.http(CARD).get(`/public/establishments/${code}`)).status).toBe(404);
    expect((await publish()).body.code).toBe('EMAIL_NOT_CONFIRMED');
    await api.confirmEmail(owner);
    ok(await publish());
    const page = ok(await api.http(CARD).get(`/public/establishments/${code}`));
    expect(page).toMatchObject({ code, name: 'Loja Rascunho', programs: [{ target: 5, reward: { name: 'Corte grátis' } }] });
    expect(JSON.stringify(page)).not.toContain(owner.tenantId);
  });
  it('rascunho da marca só aparece ao público depois de publicado', async () => {
    const shop = await api.shop('Marca');
    const { published } = ok(await shop.http.get('/tenant/branding'));
    const { version: _v, logoUrl: _l, ...fields } = published;
    ok(await shop.http.patch('/tenant/branding', { ...fields, headline: 'Chamada nova', primaryColor: '#AA0000' }));
    const headline = async () => ok(await api.http(CARD).get(`/public/establishments/${shop.code}`)).branding;
    expect((await headline()).headline).toBe(published.headline);
    ok(await shop.http.post('/tenant/branding/publish'));
    expect(await headline()).toMatchObject({ headline: 'Chamada nova', primaryColor: '#aa0000', version: 2 });
    expect((await shop.http.post('/tenant/branding/publish')).body.code).toBe('NOTHING_TO_PUBLISH');
  });
});

describe('logo', () => {
  const upload = (http: any, data: Buffer | string, name = 'logo.png', type = 'image/png') => {
    const form = new FormData();
    form.append('logo', new Blob([data as any], { type }), name);
    return http.send('POST', '/tenant/branding/logo', form);
  };
  it('regrava imagem válida e recusa conteúdo disfarçado', async () => {
    const shop = await api.shop('Logo');
    const image = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#336699' } }).png().toBuffer();
    const saved = ok(await upload(shop.http, await image(900, 600)));
    const file = await fetch(saved.logoUrl.replace('http://api.test/v1', api.base));
    expect(file.headers.get('content-type')).toBe('image/webp');
    expect(file.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await sharp(Buffer.from(await file.arrayBuffer())).metadata()).toMatchObject({ format: 'webp', width: 512 });

    expect((await upload(shop.http, '<script>alert(1)</script>')).status).toBe(422);
    expect((await upload(shop.http, '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><script/></svg>', 'l.svg', 'image/svg+xml')).status).toBe(422);
    expect((await upload(shop.http, await image(20, 20))).status).toBe(422);
    expect((await upload(shop.http, await image(4100, 4100))).status).toBe(422);
    expect((await upload(shop.http, Buffer.alloc(2 * 1024 * 1024 + 10))).status).toBe(413);
    expect((await fetch(`${api.base}/files/..%2F..%2Fpackage.json`)).status).toBe(404);
  });
});

describe('cadastro do cliente', () => {
  it('repetir o cadastro mantém vínculo único, inclusive em paralelo', async () => {
    const shop = await api.shop('Cadastro');
    const customer = await api.customer();
    const join = () => customer.http.post(`/public/establishments/${shop.code}/join`, { name: 'Bia Teste', acceptTerms: true });
    const replies = (await Promise.all(Array.from({ length: 5 }, join))).map(ok);
    expect(new Set(replies.map((r) => r.cardId)).size).toBe(1);
    expect(replies.filter((r) => r.created)).toHaveLength(1);
    const again = await api.customer(customer.phone);
    expect(ok(await again.http.post(`/public/establishments/${shop.code}/join`, { name: 'Outro Nome', acceptTerms: true }))).toEqual({ cardId: replies[0].cardId, created: false, referred: false });
  });
  it('exige termos, mas não marketing; preferência é revogável e com histórico', async () => {
    const shop = await api.shop('Consentimento');
    const customer = await api.customer();
    const url = `/public/establishments/${shop.code}/join`;
    expect((await customer.http.post(url, { name: 'Caio Teste' })).body.fieldErrors.acceptTerms).toBeTruthy();
    expect((await api.http(CARD).post(url, { name: 'Sem Sessão', acceptTerms: true })).status).toBe(401);
    const { cardId } = ok(await customer.http.post(url, { name: 'Caio Teste', acceptTerms: true, marketingOptIn: false }));
    const get = async () => ok(await customer.http.get(`/me/preferences?cardId=${cardId}`)).marketing;
    expect(await get()).toBe(false);
    for (const marketing of [true, true, false, true]) ok(await customer.http.patch('/me/preferences', { cardId, marketing }));
    expect(await get()).toBe(true);
    const rows = await api.sql(`SELECT revoked_at IS NULL AS active FROM consents WHERE tenant_customer_id = $1 AND purpose = 'marketing' ORDER BY granted_at`, [cardId]);
    expect(rows.map((r) => r.active)).toEqual([false, true]);
  });
  it('pedido de privacidade não duplica enquanto está aberto', async () => {
    const shop = await api.shop('Privacidade');
    const member = await api.member(shop.code);
    const request = () => member.http.post('/me/privacy-requests', { cardId: member.cardId, type: 'deletion' });
    expect(ok(await request()).id).toBe(ok(await request()).id);
  });
});

describe('listas e indicadores', () => {
  it('paginação estável, busca e filtro', async () => {
    const shop = await api.shop('Lista');
    const names = ['Ana Teste', 'Bruno Teste', 'Carla Teste', 'Davi Teste', 'Eva Teste'];
    for (const name of names) await api.member(shop.code, name);
    const seen: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const page: any = ok(await shop.http.get(`/tenant/customers?limit=2${cursor && `&cursor=${cursor}`}`));
      seen.push(...page.items.map((c: any) => c.name));
      cursor = page.nextCursor;
    }
    expect(seen).toEqual([...names].reverse());
    expect(ok(await shop.http.get('/tenant/customers?q=carla')).items.map((c: any) => c.name)).toEqual(['Carla Teste']);
    expect((await shop.http.get('/tenant/customers?cursor=xyz')).status).toBe(422);
    expect((await shop.http.get('/tenant/customers?limit=1000')).status).toBe(422);
  });

  it('extrato pagina sem repetir nem pular', async () => {
    const shop = await api.shop('Extrato', { target: 3 });
    const member = await api.member(shop.code);
    for (let i = 0; i < 4; i++) ok(await shop.http.post('/tenant/visits', { customerId: member.cardId, unitId: shop.unitId }));
    const all = ok(await member.http.get(`/me/cards/${member.cardId}/history`)).items.map((h: any) => h.id);
    expect(all).toHaveLength(9); // 4 visitas + 4 emissões + 1 cartão completo
    const paged: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const page: any = ok(await member.http.get(`/me/cards/${member.cardId}/history?limit=2${cursor && `&cursor=${cursor}`}`));
      paged.push(...page.items.map((h: any) => h.id));
      cursor = page.nextCursor;
    }
    expect(paged).toEqual(all);
  });

  it('indicadores seguem as fórmulas, o fuso da empresa e a unidade', async () => {
    const shop = await api.shop('Relatorio', { target: 2 });
    const north = ok(await shop.http.post('/tenant/units', { name: 'Norte' }));
    const sessionId = randomUUID();
    await api.http(CARD).post(`/public/establishments/${shop.code}/sessions`, { sessionId });
    await api.http(CARD).post(`/public/establishments/${shop.code}/sessions`, { sessionId: randomUUID() });
    const customer = await api.customer();
    const { cardId } = ok(await customer.http.post(`/public/establishments/${shop.code}/join`, { name: 'Via Link', acceptTerms: true, captureSessionId: sessionId }));
    const other = await api.member(shop.code);
    for (const [customerId, unitId] of [[cardId, shop.unitId], [cardId, shop.unitId], [other.cardId, north.id]]) ok(await shop.http.post('/tenant/visits', { customerId, unitId }));

    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
    const report = (extra = '') => shop.http.get(`/tenant/reports/overview?from=${today}&to=${today}${extra}`).then(ok);
    const all = await report();
    expect(all.current).toEqual({
      newCustomers: 2, activeCustomers: 2, recurringCustomers: 1, visits: 3, purchases: 0, salesCents: 0, refundsCents: 0, stampsIssued: 3, rewardsEarned: 1, rewardsRedeemed: 0, captureSessions: 2, captureConversions: 1,
    });
    expect(all.previous.visits).toBe(0);
    expect(all.daily).toEqual([{ day: today, visits: 3 }]);
    expect((await report(`&unitId=${north.id}`)).current).toMatchObject({ visits: 1, activeCustomers: 1, recurringCustomers: 0, rewardsEarned: 0 });

    // 23h30 em São Paulo já é o dia seguinte em UTC.
    await api.sql(`UPDATE visits SET occurred_at = '2026-03-11T02:30:00Z' WHERE tenant_id = $1`, [shop.tenantId]);
    const march = ok(await shop.http.get('/tenant/reports/overview?from=2026-03-10&to=2026-03-10'));
    expect(march.current.visits).toBe(3);
    expect(march.daily).toEqual([{ day: '2026-03-10', visits: 3 }]);
  });
});
