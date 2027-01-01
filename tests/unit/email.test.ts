import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { loadEnv } from '@club/config';
import { afterAll, describe, expect, it } from 'vitest';
import { smtpProblem, SmtpMessenger } from '../../apps/api/src/email.ts';

const openssl = ['openssl', 'C:/Program Files/Git/mingw64/bin/openssl.exe'].find((bin) => {
  try { execFileSync(bin, ['version'], { stdio: 'ignore' }); return true; } catch { return false; }
});
const dir = mkdtempSync(path.join(os.tmpdir(), 'adapter-club-smtp-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Servidor SMTP mínimo: aceita STARTTLS, um usuário e uma mensagem, e anota o que chegou às claras. */
async function server({ starttls = true, reject = false } = {}) {
  const file = (name: string) => path.join(dir, name);
  execFileSync(openssl!, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', file('k.pem'), '-out', file('c.pem')], { stdio: 'ignore' });
  const [key, cert] = [readFileSync(file('k.pem')), readFileSync(file('c.pem'), 'utf8')];
  const seen = { clear: [] as string[], secure: [] as string[], mail: '' };
  const talk = (socket: net.Socket, log: string[], secure: boolean) => {
    let buffer = '';
    let data = false;
    const say = (line: string) => socket.write(`${line}\r\n`);
    socket.on('error', () => undefined);
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      for (;;) {
        const end = buffer.indexOf(data ? '\r\n.\r\n' : '\r\n');
        if (end < 0) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + (data ? 5 : 2));
        if (data) { seen.mail = line; data = false; say('250 ok'); continue; }
        log.push(line);
        const verb = line.split(' ')[0]!.toUpperCase();
        if (verb === 'EHLO') say(!secure && starttls ? '250-teste\r\n250 STARTTLS' : '250-teste\r\n250 AUTH PLAIN');
        else if (verb === 'STARTTLS' && !starttls) say('502 nao');
        else if (verb === 'STARTTLS') {
          say('220 pronto');
          socket.removeAllListeners('data');
          talk(new tls.TLSSocket(socket, { isServer: true, key, cert }), seen.secure, true);
          return;
        } else if (verb === 'AUTH') say('235 ok');
        else if (verb === 'RCPT' && reject) say('554 Email address is not verified: pessoa@exemplo.test');
        else if (verb === 'DATA') { data = true; say('354 envie'); }
        else say('250 ok');
      }
    });
  };
  const listener = net.createServer((socket) => { socket.write('220 teste\r\n'); talk(socket, seen.clear, false); });
  await new Promise<void>((resolve) => listener.listen(0, 'localhost', resolve));
  const messenger = new SmtpMessenger({
    SMTP_HOST: 'localhost', SMTP_PORT: (listener.address() as AddressInfo).port, SMTP_SECURE: false, SMTP_USER: 'usuario', SMTP_PASSWORD: 'segredo-ficticio', EMAIL_FROM: 'Adapter Club <nao-responda@exemplo.test>',
  }, cert);
  return { seen, messenger, close: () => listener.close() };
}
const link = 'https://club.test/redefinir-senha#token-ficticio';
const message = { channel: 'email', to: 'pessoa@exemplo.test', purpose: 'password_reset', link } as const;

describe.skipIf(!openssl)('envio por SMTP', () => {
  it('só autentica e envia depois de cifrar a conexão', async () => {
    const s = await server();
    await s.messenger.send(message);
    s.close();
    expect(s.seen.clear.map((l) => l.split(' ')[0])).toEqual(['EHLO', 'STARTTLS']);
    expect(s.seen.secure.join('\n')).toMatch(/AUTH PLAIN[\s\S]*MAIL FROM:<nao-responda@exemplo.test>[\s\S]*RCPT TO:<pessoa@exemplo.test>/);
    expect(s.seen.mail).toMatch(/^From: Adapter Club <nao-responda@exemplo\.test>/m);
    expect(s.seen.mail).toMatch(/^Subject: /m);
    // Junta as linhas quebradas do quoted-printable: o link aparece no texto, no botão e por extenso.
    expect(s.seen.mail.replace(/=\r\n/g, '').split(link)).toHaveLength(4);
    expect(s.messenger.last(message.to)).toBeUndefined();
  });
  it('confirmação de e-mail tem texto próprio', async () => {
    const s = await server();
    await s.messenger.send({ ...message, purpose: 'email_confirm', link: 'https://club.test/confirmar-email#token-ficticio' });
    s.close();
    const mail = s.seen.mail.replace(/=\r\n/g, '');
    expect(mail.split('https://club.test/confirmar-email#token-ficticio')).toHaveLength(4);
    expect(mail).toContain('24 horas');
    expect(mail).not.toContain('Criar nova senha');
  });
  it('não envia a senha nem o link se o servidor não cifra', async () => {
    const s = await server({ starttls: false });
    await expect(s.messenger.send(message)).rejects.toThrow();
    expect(await s.messenger.check()).toBe(false);
    s.close();
    expect(s.seen.clear.join('\n')).not.toMatch(/AUTH|MAIL|token/);
  });
  it('recusa vira código, sem o endereço de quem receberia', async () => {
    const s = await server({ reject: true });
    const error = await s.messenger.send(message).catch((e: unknown) => e);
    s.close();
    expect(smtpProblem(error)).toContain('554');
    expect(smtpProblem(error)).not.toContain('@');
  });
});

it('configuração incompleta impede a API de iniciar, sem mostrar a senha', () => {
  const env = {
    APP_ENV: 'production', DATABASE_URL: 'postgres://x', REDIS_URL: 'redis://x', API_URL: 'https://a.test', ADMIN_URL: 'https://a.test', CARD_URL: 'https://a.test', SESSION_SECRET: 's'.repeat(40), CREDENTIALS_KEY: 'c'.repeat(40),
    EMAIL_PROVIDER: 'smtp', SMTP_HOST: 'smtp.exemplo.test', SMTP_PORT: '', SMTP_SECURE: '', SMTP_USER: 'usuario', SMTP_PASSWORD: 'segredo-ficticio', EMAIL_FROM: 'Adapter Club <nao-responda@exemplo.test>',
  };
  expect(loadEnv(env)).toMatchObject({ SMTP_PORT: 587, SMTP_SECURE: false });
  expect(() => loadEnv({ ...env, SMTP_PASSWORD: '' })).toThrow(/SMTP_PASSWORD/);
  expect(() => loadEnv({ ...env, EMAIL_FROM: 'Adapter Club' })).toThrow(/EMAIL_FROM/);
  expect(() => loadEnv({ ...env, SMTP_USER: '' })).not.toThrow(/segredo-ficticio/);
});
