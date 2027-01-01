import path from 'node:path';
import type { NextConfig } from 'next';

const dev = process.env.NODE_ENV !== 'production';
const api = new URL(process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000').origin;
// O Next injeta scripts em linha; sem nonce, eles precisam de 'unsafe-inline'. connect-src impede enviar dados a outro servidor.
const csp = `default-src 'self'; script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: ${api}; font-src 'self' data:; connect-src 'self' ${api}${dev ? ' ws:' : ''}; frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'`;

const config: NextConfig = {
  transpilePackages: ['@club/ui', '@club/contracts'],
  outputFileTracingRoot: path.resolve(import.meta.dirname, '../..'),
  turbopack: { root: path.resolve(import.meta.dirname, '../..') },
  poweredByHeader: false,
  // Painel e cartão dividem o domínio: sem isto, os dois disputariam /_next.
  ...(!dev && { assetPrefix: '/cartao-assets' }),
  ...(process.env.NEXT_OUTPUT === 'standalone' && { output: 'standalone' as const }),
  // O E2E compila em pasta própria: a URL da API entra no bundle.
  distDir: process.env.NEXT_DIST_DIR ?? '.next',
  headers: async () => [{
    source: '/:path*',
    headers: [
      { key: 'Content-Security-Policy', value: csp },
      // O mesmo valor da API. Em http, como no desenvolvimento, o navegador ignora.
      { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), nfc=()' },
    ],
  }],
};
export default config;
