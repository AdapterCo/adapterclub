import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { integrationEvent, SUBSCRIPTION_TRANSITIONS } from '@club/contracts';
import { entitlements, isPublicAddress, postWebhook, signPayload, verifyPayload, webhookUrlProblem } from '@club/domain';
import { describe, expect, it } from 'vitest';

describe('assinatura', () => {
  const now = Date.parse('2026-12-27T12:00:00Z');
  const secret = 'segredo-ficticio';
  it('confere conteúdo, segredo e instante', () => {
    const header = signPayload([secret], '{"a":1}', now);
    expect(verifyPayload(secret, '{"a":1}', header, now)).toBe(true);
    expect(verifyPayload(secret, '{"a":1}', header, now + 299_000)).toBe(true);
    expect(verifyPayload(secret, '{"a":1}', header, now + 301_000)).toBe(false);
    expect(verifyPayload(secret, '{"a":1}', header, now - 301_000)).toBe(false);
    expect(verifyPayload(secret, '{"a":2}', header, now)).toBe(false);
    expect(verifyPayload('outro', '{"a":1}', header, now)).toBe(false);
    // Trocar só o instante invalida: ele faz parte do que é assinado.
    expect(verifyPayload(secret, '{"a":1}', header.replace(/t=\d+/, `t=${now / 1000 + 10}`), now)).toBe(false);
    for (const bad of [undefined, '', 'v1=', 't=1', `t=${now / 1000}`, `t=${now / 1000},v1=zz`]) expect(verifyPayload(secret, '{"a":1}', bad, now)).toBe(false);
  });
  it('na troca de segredo os dois valem', () => {
    const header = signPayload(['novo', 'antigo'], 'x', now);
    expect(verifyPayload('novo', 'x', header, now)).toBe(true);
    expect(verifyPayload('antigo', 'x', header, now)).toBe(true);
  });
});

describe('destino do webhook', () => {
  it('só aceita endereço público', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', '2002:7f00:1::', 'ff02::1', 'x']) expect(isPublicAddress(ip), ip).toBe(false);
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111']) expect(isPublicAddress(ip), ip).toBe(true);
  });
  it('recusa endereços internos, sem https ou com credencial', () => {
    for (const url of ['http://loja.exemplo.com', 'https://localhost', 'https://127.0.0.1', 'https://2130706433', 'https://0x7f.1', 'https://[::1]/', 'https://redis', 'https://db.internal', 'https://a:b@loja.exemplo.com', 'ftp://loja.exemplo.com', 'nada']) expect(webhookUrlProblem(url, false), url).not.toBeNull();
    expect(webhookUrlProblem('https://loja.exemplo.com/aviso?x=1', false)).toBeNull();
    expect(webhookUrlProblem('http://localhost:9000', true)).toBeNull();
    expect(webhookUrlProblem('https://10.0.0.1', true)).not.toBeNull();
  });
  it('não segue redirecionamento e barra nome que aponta para dentro', async () => {
    let hits = 0;
    const server = http.createServer((_, res) => { hits++; res.writeHead(302, { Location: '/outro' }).end(); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as AddressInfo;
    expect(await postWebhook(`http://127.0.0.1:${port}/`, '{}', {}, true)).toEqual({ ok: false, status: 302, error: 'http_status' });
    expect(hits).toBe(1);
    expect(await postWebhook(`http://127.0.0.1:${port}/`, '{}', {}, false)).toMatchObject({ ok: false, error: 'blocked_address' });
    expect(hits).toBe(1);
    server.close();
  });
});

describe('contrato de eventos v1', () => {
  const sale = { version: '1', id: 'e1', type: 'purchase.confirmed', occurredAt: '2026-12-27T12:00:00-03:00', customer: { phone: '11999990000' }, data: { externalId: 'v1', currency: 'BRL', amountCents: 1000 } };
  const accepts = (e: unknown) => integrationEvent.safeParse(e).success;
  it('aceita o mínimo e aplica padrões', () => {
    expect(integrationEvent.parse(sale).data).toMatchObject({ ineligibleCents: 0, registerVisit: false });
    expect(accepts({ ...sale, customer: undefined })).toBe(true);
  });
  it('recusa versão, moeda, valor, data sem fuso e campos desconhecidos', () => {
    expect(accepts({ ...sale, version: '2' })).toBe(false);
    expect(accepts({ ...sale, type: 'purchase.outro' })).toBe(false);
    expect(accepts({ ...sale, occurredAt: '2026-12-27T12:00:00' })).toBe(false);
    for (const data of [{ currency: 'USD' }, { amountCents: 0 }, { amountCents: 10.5 }, { amountCents: '1000' }, { cardNumber: '4111111111111111' }, { ineligibleCents: 1001 }]) expect(accepts({ ...sale, data: { ...sale.data, ...data } }), JSON.stringify(data)).toBe(false);
    expect(accepts({ ...sale, customer: { phone: '11999990000', id: crypto.randomUUID() } })).toBe(false);
  });
  it('itens precisam somar o total', () => {
    const items = [{ name: 'Corte', quantity: 2, unitCents: 500 }];
    expect(accepts({ ...sale, data: { ...sale.data, items } })).toBe(true);
    expect(accepts({ ...sale, data: { ...sale.data, amountCents: 999, items } })).toBe(false);
  });
});

describe('plano', () => {
  it('ajuste da empresa vence o plano, nos dois sentidos', () => {
    const e = entitlements({ overrides: { features: { points: false, coupons: true }, limits: { units: null } }, plan: { features: ['points', 'wallets'], limits: { units: 1, members: 3 } } });
    expect([...e.features]).toEqual(['coupons', 'wallets']);
    expect(e.limits).toEqual({ units: null, members: 3 });
  });
  it('cancelada ou suspensa só volta por pagamento', () => {
    for (const s of ['cancelled', 'suspended'] as const) expect(SUBSCRIPTION_TRANSITIONS[s]).not.toContain('trial');
  });
});
