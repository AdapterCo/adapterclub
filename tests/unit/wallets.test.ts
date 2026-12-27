import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, verify } from 'node:crypto';
import { rmSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type ServerHttp2Stream } from 'node:http2';
import os from 'node:os';
import path from 'node:path';
import { loadEnv } from '@club/config';
import { AppleWallet, buildPkpass, GoogleWallet, loadSigner, type PassContent, testSigner, walletsFrom } from '@club/domain';
import { crc32 } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';

const openssl = ['openssl', 'C:/Program Files/Git/mingw64/bin/openssl.exe'].find((bin) => {
  try { execFileSync(bin, ['version'], { stdio: 'ignore' }); return true; } catch { return false; }
});
/** Leitor independente do escritor: parte do diretório central, como fazem os descompactadores. */
function unzip(file: Buffer): Record<string, Buffer> {
  const end = file.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  let at = file.readUInt32LE(end + 16);
  const files: Record<string, Buffer> = {};
  for (let i = 0; i < file.readUInt16LE(end + 10); i++) {
    const [crc, size, nameLength, local] = [file.readUInt32LE(at + 16), file.readUInt32LE(at + 24), file.readUInt16LE(at + 28), file.readUInt32LE(at + 42)];
    const name = file.toString('utf8', at + 46, at + 46 + nameLength);
    const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
    files[name] = file.subarray(start, start + size);
    expect(crc32(files[name])).toBe(crc);
    at += 46 + nameLength;
  }
  return files;
}
const dir = mkdtempSync(path.join(os.tmpdir(), 'adapter-club-pass-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const save = (name: string, data: Buffer | string) => { const file = path.join(dir, name); writeFileSync(file, data); return file; };
const signer = testSigner('pass.test.unidade', 'EQUIPE1234');
const content: PassContent = {
  void: false, establishment: 'Barbearia Ação', publicCode: 'ABCDEFGHJKMN', brandingVersion: 2, logoKey: null, primaryColor: '#3b2a8c', programId: null, programName: 'Fidelidade',
  fields: [{ label: 'Fidelidade', value: '3 de 10' }, { label: 'Pontos', value: '120 pontos' }], rewards: 1, code: 'ABCDEFGHJKMN', rules: 'Regras', cardUrl: 'https://card.test/cartoes/1',
};
const apple = (apnsUrl = 'http://127.0.0.1:1', simulated = false) => new AppleWallet({ passTypeId: 'pass.test.unidade', teamId: 'EQUIPE1234', signer, tokenKey: 'k'.repeat(32), apiUrl: 'https://api.test', apnsUrl }, simulated);

describe('arquivo .pkpass', () => {
  it('traz manifesto com o resumo de cada arquivo', () => {
    const files = unzip(buildPkpass({ a: 'ação' }, { 'icon.png': Buffer.from([1, 2, 3]) }, signer));
    expect(Object.keys(files).sort()).toEqual(['icon.png', 'manifest.json', 'pass.json', 'signature']);
    const manifest = JSON.parse(files['manifest.json']!.toString()) as Record<string, string>;
    expect(manifest).toEqual(Object.fromEntries(['pass.json', 'icon.png'].map((n) => [n, createHash('sha1').update(files[n]!).digest('hex')])));
  });
  it.skipIf(!openssl)('tem assinatura separada que o OpenSSL aceita, e recusa manifesto alterado', () => {
    const files = unzip(buildPkpass({ a: 1 }, {}, signer));
    const [signature, certificate, good, bad] = [save('signature', files.signature!), save('cert.pem', signer.cert.toString()), save('manifest', files['manifest.json']!), save('changed', `${files['manifest.json']!.toString()} `)];
    const check = (manifest: string) => execFileSync(openssl!, ['cms', '-verify', '-binary', '-inform', 'DER', '-in', signature, '-content', manifest, '-CAfile', certificate, '-purpose', 'any', '-out', path.join(dir, 'out')], { stdio: 'pipe' });
    expect(() => check(good)).not.toThrow();
    expect(() => check(bad)).toThrow();
  });
});

describe('conteúdo na Apple', () => {
  it('usa cartão de loja, QR de identificação e serviço de atualização, sem NFC', () => {
    const pass = apple().json('serie', content, new Date('2026-12-27T12:00:00Z'));
    expect(pass).toMatchObject({
      formatVersion: 1, passTypeIdentifier: 'pass.test.unidade', teamIdentifier: 'EQUIPE1234', serialNumber: 'serie', voided: false, sharingProhibited: true,
      backgroundColor: 'rgb(59, 42, 140)', foregroundColor: 'rgb(255, 255, 255)', webServiceURL: 'https://api.test/v1/wallet/apple',
      barcodes: [{ format: 'PKBarcodeFormatQR', message: 'ACLUB:ABCDEFGHJKMN', altText: 'ABCD-EFGH-JKMN' }],
    });
    expect(pass).not.toHaveProperty('nfc');
    expect(pass.authenticationToken).toMatch(/^[0-9a-f]{64}$/);
    expect(pass.authenticationToken).not.toBe(apple().token('outra'));
  });
  it('sem validade, não leva código nem saldo', () => {
    const pass = apple().json('serie', { ...content, void: true, code: null, fields: [], rewards: 0, rules: '' }, new Date());
    expect(pass.voided).toBe(true);
    expect(pass).not.toHaveProperty('barcodes');
    expect(pass.storeCard.primaryFields).toEqual([]);
  });
});

describe('avisos da Apple (APNs)', () => {
  it('separa entregue, aparelho removido e falha temporária', async () => {
    const seen: Record<string, unknown>[] = [];
    const server = createServer();
    server.on('stream', (stream: ServerHttp2Stream, headers) => {
      let body = '';
      stream.on('data', (d: Buffer) => { body += d.toString(); });
      stream.on('end', () => {
        const token = headers[':path']!.split('/').pop()!;
        seen.push({ token, topic: headers['apns-topic'], body });
        const [status, reason] = ({ gone: [410, 'Unregistered'], bad: [400, 'BadDeviceToken'], busy: [503, 'ServiceUnavailable'] } as Record<string, [number, string]>)[token] ?? [200, ''];
        stream.respond({ ':status': status });
        stream.end(reason && JSON.stringify({ reason }));
      });
    });
    await new Promise<void>((r) => { server.listen(0, '127.0.0.1', r); });
    const { port } = server.address() as { port: number };
    const results = await apple(`http://127.0.0.1:${port}`).push(['fine', 'gone', 'bad', 'busy']);
    expect(Object.fromEntries(results)).toEqual({ fine: 'ok', gone: 'gone', bad: 'gone', busy: { error: 'apns_503' } });
    expect(seen[0]).toMatchObject({ topic: 'pass.test.unidade', body: '{}' });
    server.close();
  });
  it('sem conexão, pede nova tentativa', async () => {
    expect(Object.fromEntries(await apple().push(['x']))).toEqual({ x: { error: 'apns_unavailable' } });
  });
});

describe('Google Wallet', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const account = { client_email: 'conta@exemplo.test', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
  const fake = (statuses: number[]) => {
    const calls: { method: string; url: string; body: string }[] = [];
    const request = (async (url: string, init: RequestInit) => {
      if (url.includes('oauth2')) return Response.json({ access_token: 'token', expires_in: 3600 });
      calls.push({ method: init.method!, url, body: init.body as string });
      const status = statuses.shift() ?? 200;
      return Response.json(status === 200 ? { hasUsers: true } : { error: { message: 'texto do provedor' } }, { status });
    }) as typeof fetch;
    return { calls, wallet: new GoogleWallet('123456', account, request) };
  };
  const object = { id: '123456.a', classId: '123456.c', state: 'ACTIVE' as const };

  it('atualiza, e cria quando ainda não existe', async () => {
    const { calls, wallet } = fake([200, 404, 200]);
    expect(await wallet.putObject(object)).toEqual({ saved: true });
    await wallet.putObject(object);
    expect(calls.map((c) => [c.method, new URL(c.url).pathname])).toEqual([
      ['PUT', '/walletobjects/v1/loyaltyObject/123456.a'], ['PUT', '/walletobjects/v1/loyaltyObject/123456.a'], ['POST', '/walletobjects/v1/loyaltyObject'],
    ]);
  });
  it('guarda só o código da falha', async () => {
    await expect(fake([500]).wallet.putObject(object)).rejects.toMatchObject({ code: 'google_500', message: 'google_500' });
  });
  it('assina um link curto só com a referência do cartão', () => {
    const jwt = fake([]).wallet.saveUrl('123456.a').replace('https://pay.google.com/gp/v/save/', '');
    const [header, claims, signature] = jwt.split('.') as [string, string, string];
    expect(verify('sha256', Buffer.from(`${header}.${claims}`), publicKey, Buffer.from(signature, 'base64url'))).toBe(true);
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toMatchObject({ iss: account.client_email, aud: 'google', typ: 'savetowallet', payload: { loyaltyObjects: [{ id: '123456.a' }] } });
    expect(jwt.length).toBeLessThan(1800);
  });
});

describe('credenciais', () => {
  const files = { cert: save('c.pem', signer.cert.toString()), key: save('k.pem', signer.key.export({ type: 'pkcs8', format: 'pem' })), wwdr: save('w.pem', signer.cert.toString()) };
  const other = testSigner('pass.test.unidade', 'EQUIPE1234');
  const load = (change: Partial<typeof files> = {}, id = 'pass.test.unidade', now?: Date) => () => loadSigner({ ...files, ...change }, id, 'EQUIPE1234', now);
  it('aceita o conjunto certo e diz o que está errado nos demais', () => {
    expect(load()).not.toThrow();
    expect(load({ cert: path.join(dir, 'nada.pem') })).toThrow('files');
    expect(load({ key: save('k2.pem', other.key.export({ type: 'pkcs8', format: 'pem' })) })).toThrow('key');
    expect(load({}, 'pass.test.outro')).toThrow('identity');
    expect(load({ wwdr: save('w2.pem', testSigner('pass.x', 'OUTRA').cert.toString()) })).toThrow('chain');
    expect(load({}, undefined, new Date('2040-01-01'))).toThrow('expired');
  });
  const base = {
    APP_ENV: 'production', DATABASE_URL: 'postgresql://x', REDIS_URL: 'redis://x', API_URL: 'https://api.test', ADMIN_URL: 'https://a.test', CARD_URL: 'https://c.test', SESSION_SECRET: 's'.repeat(40), OTP_PROVIDER: 'dev', EMAIL_PROVIDER: 'dev',
  };
  const problems = (env: Record<string, string>) => { try { loadEnv({ ...base, ...env }); return ''; } catch (e) { return (e as Error).message; } };
  it('simuladores são proibidos em produção e o serviço real exige as credenciais', () => {
    expect(problems({ APPLE_WALLET_PROVIDER: 'dev', GOOGLE_WALLET_PROVIDER: 'dev' })).toMatch(/APPLE_WALLET_PROVIDER: simulador[\s\S]*GOOGLE_WALLET_PROVIDER: simulador/);
    expect(problems({ APPLE_WALLET_PROVIDER: 'apple', GOOGLE_WALLET_PROVIDER: 'google' })).toMatch(/APPLE_PASS_CERT_FILE[\s\S]*APPLE_PASS_TYPE_ID[\s\S]*CREDENTIALS_KEY[\s\S]*GOOGLE_WALLET_ISSUER_ID/);
    expect(problems({})).not.toMatch(/WALLET/);
  });
  it('credencial com problema desliga só a carteira', () => {
    const w = walletsFrom({
      API_URL: 'https://api.test', CARD_URL: 'https://c.test', SESSION_SECRET: 's'.repeat(40), CREDENTIALS_KEY: 'k'.repeat(32), APPLE_WALLET_PROVIDER: 'apple', APPLE_PASS_TYPE_ID: 'pass.outro', APPLE_TEAM_ID: 'EQUIPE1234',
      APPLE_PASS_CERT_FILE: files.cert, APPLE_PASS_KEY_FILE: files.key, APPLE_WWDR_CERT_FILE: files.wwdr, GOOGLE_WALLET_PROVIDER: 'google', GOOGLE_WALLET_ISSUER_ID: '123456', GOOGLE_WALLET_CREDENTIALS_FILE: save('conta.json', '{}'),
    });
    expect(w).toMatchObject({ apple: null, google: null, problems: { apple: 'identity', google: 'account' } });
  });
});
