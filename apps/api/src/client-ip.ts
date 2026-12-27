/** IP real do visitante atrás do Cloudflare. Sem ele, os limites por IP contariam uma região inteira como uma pessoa. */
import { BlockList, isIP } from 'node:net';
import type { NextFunction, Request, Response } from 'express';

// https://www.cloudflare.com/ips/, conferido em 27/12/2026.
const V4 = '173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22';
const V6 = '2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32';
const cloudflare = new BlockList();
for (const [ranges, type] of [[V4, 'ipv4'], [V6, 'ipv6']] as const) {
  for (const range of ranges.split(' ')) {
    const [address, bits] = range.split('/');
    cloudflare.addSubnet(address!, Number(bits), type);
  }
}

/** Quem conecta direto na VPS pode mandar qualquer cabeçalho: ele só vale se a conexão veio do Cloudflare. */
export function cloudflareClientIp(req: Request, _res: Response, next: NextFunction) {
  const peer = (req.ip ?? '').replace(/^::ffff:/, '');
  const version = isIP(peer);
  const client = req.header('cf-connecting-ip') ?? '';
  if (version && cloudflare.check(peer, version === 4 ? 'ipv4' : 'ipv6') && isIP(client)) Object.defineProperty(req, 'ip', { value: client, configurable: true });
  next();
}
