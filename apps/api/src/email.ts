/** E-mail transacional por SMTP. Recuperação de senha e confirmação do e-mail de quem cria a conta; nunca marketing. */
import { Logger } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { DevMessenger, type OutgoingMessage } from './adapters.ts';
import type { Env } from './core.ts';

type SmtpSettings = Pick<Env, 'SMTP_HOST' | 'SMTP_PORT' | 'SMTP_SECURE' | 'SMTP_USER' | 'SMTP_PASSWORD' | 'EMAIL_FROM'>;

/** Só códigos: o texto do erro pode trazer o endereço de quem receberia. */
export function smtpProblem(error: unknown): string {
  const e = error as { code?: string; responseCode?: number; command?: string };
  return [e?.code ?? 'SEM_CODIGO', e?.responseCode, e?.command].filter(Boolean).join(' ');
}

const CONTENT = {
  password_reset: {
    subject: 'Crie uma nova senha no Adapter Club', intro: 'Recebemos um pedido para trocar a sua senha do Adapter Club.',
    action: 'Criar nova senha', validity: '1 hora', ignore: 'Se não foi você, ignore este e-mail. A sua senha continua a mesma.',
  },
  email_confirm: {
    subject: 'Confirme o seu e-mail no Adapter Club', intro: 'Este endereço foi usado para criar uma conta no Adapter Club.',
    action: 'Confirmar e-mail', validity: '24 horas', ignore: 'Se não foi você, ignore este e-mail e não confirme. Quem criou a conta não consegue publicar um clube com o seu endereço.',
  },
};

function compose({ purpose, link }: Extract<OutgoingMessage, { channel: 'email' }>) {
  const c = CONTENT[purpose];
  return {
    subject: c.subject,
    text: `${c.intro}\n\n${c.action}: abra este link, que vale por ${c.validity}:\n${link}\n\n${c.ignore}`,
    html: `<!doctype html><html lang="pt-BR"><body style="margin:0;padding:24px;font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#1c1c1c">
<p>${c.intro}</p>
<p><a href="${link}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#1c1c1c;color:#ffffff;text-decoration:none">${c.action}</a></p>
<p>O link vale por ${c.validity}. Se o botão não abrir, copie este endereço no navegador:<br>${link}</p>
<p>${c.ignore}</p>
</body></html>`,
  };
}

/** O canal de celular continua no simulador, que só recebe algo com OTP_PROVIDER=dev. */
export class SmtpMessenger extends DevMessenger {
  private readonly log = new Logger('Email');
  private readonly transport: Transporter;
  constructor(private readonly settings: SmtpSettings, ca?: string) {
    super();
    this.transport = nodemailer.createTransport({
      host: settings.SMTP_HOST, port: settings.SMTP_PORT, secure: settings.SMTP_SECURE,
      // Porta que começa aberta: sem cifra, a senha e o link não saem.
      requireTLS: !settings.SMTP_SECURE,
      auth: { user: settings.SMTP_USER!, pass: settings.SMTP_PASSWORD! },
      tls: { minVersion: 'TLSv1.2', ...(ca && { ca }) },
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
      disableFileAccess: true, disableUrlAccess: true,
    });
  }
  override async send(message: OutgoingMessage) {
    if (message.channel === 'phone') return super.send(message);
    await this.transport.sendMail({ from: this.settings.EMAIL_FROM, to: message.to, ...compose(message) });
  }
  /** Conecta e autentica sem enviar nada, para a falha aparecer ao subir e não no primeiro pedido. */
  async check(): Promise<boolean> {
    try {
      await this.transport.verify();
      return true;
    } catch (error) {
      this.log.error(`Servidor de e-mail recusou a conexão: ${smtpProblem(error)}`);
      return false;
    }
  }
}
