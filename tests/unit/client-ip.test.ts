import { describe, expect, it } from 'vitest';
import { cloudflareClientIp } from '../../apps/api/src/client-ip.ts';

type Args = Parameters<typeof cloudflareClientIp>;
function resolve(ip: string, header?: string) {
  const req = { ip, header: () => header } as unknown as Args[0];
  let called = 0;
  cloudflareClientIp(req, {} as Args[1], () => { called++; });
  expect(called).toBe(1);
  return req.ip;
}

describe('IP do visitante atrás do Cloudflare', () => {
  it('usa o IP informado quando a conexão veio do Cloudflare', () => {
    expect(resolve('172.67.213.146', '203.0.113.7')).toBe('203.0.113.7');
    expect(resolve('::ffff:104.21.45.113', '2001:db8::7')).toBe('2001:db8::7');
    expect(resolve('2606:4700:3036::1', '203.0.113.7')).toBe('203.0.113.7');
  });
  it('ignora o cabeçalho de quem conecta direto, e valores inválidos', () => {
    expect(resolve('198.51.100.9', '203.0.113.7')).toBe('198.51.100.9');
    expect(resolve('172.18.0.5', '203.0.113.7')).toBe('172.18.0.5');
    expect(resolve('172.67.213.146', 'x, y')).toBe('172.67.213.146');
    expect(resolve('172.67.213.146')).toBe('172.67.213.146');
  });
});
