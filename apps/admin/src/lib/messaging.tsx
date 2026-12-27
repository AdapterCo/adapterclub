'use client';
import { formatCents, MARKETING_FOOTER, type MessageStatus, type MessagingChannel, reasonLabel, type SendStats } from '@club/contracts';
import { Badge, Notice } from '@club/ui';
import { useEffect } from 'react';
import { MESSAGE_STATUS } from './options';

/** Sempre visível: ninguém pode achar que uma mensagem simulada chegou. */
export function ChannelNotice({ channel }: { channel: MessagingChannel }) {
  const { connection } = channel;
  const state = !connection ? 'O WhatsApp ainda não está conectado.' : connection.status === 'error' ? `O WhatsApp recusou a conta (código ${connection.lastError}). A fila está parada até reconectar.` : connection.status === 'disabled' ? 'O WhatsApp está desligado. A fila está parada.' : null;
  return (
    <>
      {channel.provider === 'off' ? <Notice tone="warn">O WhatsApp não está ligado neste ambiente. Você pode preparar modelos e campanhas, mas nada será enviado.</Notice>
        : <Notice tone="warn">{channel.simulated ? 'Simulador de WhatsApp: nenhuma mensagem chega a um telefone. A integração oficial ainda não foi homologada.' : 'A integração com o WhatsApp ainda não foi homologada. Teste com um número seu antes de enviar a clientes.'}</Notice>}
      {channel.provider !== 'off' && state && <Notice tone={connection ? 'danger' : 'info'}>{state} Resolva em Campanhas, na parte WhatsApp e regras.</Notice>}
    </>
  );
}

export const Bubble = ({ text, footer }: { text: string; footer?: boolean }) => (
  <div className="max-w-md rounded-xl rounded-tl-none bg-ok-soft p-4 text-ink">
    <p className="whitespace-pre-line break-words">{text}</p>
    {footer && <p className="mt-2 text-sm text-muted">{MARKETING_FOOTER}</p>}
  </div>
);

export const MessageBadge = ({ status, reason }: { status: MessageStatus; reason: string | null }) => (
  <span className="flex flex-wrap items-center gap-2"><Badge tone={MESSAGE_STATUS[status].tone}>{MESSAGE_STATUS[status].label}</Badge>{reason && <span className="text-sm text-muted">{reasonLabel(reason)}</span>}</span>
);

const count = (n: number) => n.toLocaleString('pt-BR');
export const people = (n: number) => `${count(n)} ${n === 1 ? 'cliente' : 'clientes'}`;
/** Entrega e resultado. O segundo grupo é correlação, e o texto diz isso. */
export function Stats({ stats: s, days }: { stats: SendStats; days?: number }) {
  const part = (n: number) => (s.sent ? `${count(n)} (${Math.round((n / s.sent) * 100)}%)` : count(n));
  const groups: [string, [string, string][]][] = [
    ['Entrega', [['Na fila', count(s.pending)], ['Enviadas', count(s.sent)], ['Entregues', part(s.delivered)], ['Lidas', part(s.read)], ['Falharam', count(s.failed)], ['Não enviadas por regra', count(s.suppressed)]]],
    [days ? `Nos ${days} dias seguintes` : 'Depois do envio', [['Voltaram', part(s.returned)], ['Valor em compras', formatCents(s.salesCents)], ['Usos do cupom', count(s.couponUses)], ['Descontos do cupom', formatCents(s.discountCents)], ['Deixaram de aceitar ofertas', count(s.optOuts)]]],
  ];
  return (
    <div>
      <div className="grid gap-x-10 gap-y-4 md:grid-cols-2">
        {groups.map(([title, rows]) => (
          <table key={title} className="w-full self-start text-left">
            <caption className="mb-1 text-left font-semibold">{title}</caption>
            <tbody>{rows.map(([label, n]) => <tr key={label} className="border-t border-line"><th scope="row" className="py-1.5 pr-4 font-normal">{label}</th><td className="py-1.5 text-right font-semibold tabular-nums">{n}</td></tr>)}</tbody>
          </table>
        ))}
      </div>
      <p className="mt-2 text-sm text-muted">Conta só a última mensagem recebida antes da visita. Parte desses clientes voltaria sem ela.</p>
    </div>
  );
}

/** Atualiza enquanto houver envio em curso. */
export function useRefresh(on: boolean, reload: () => void) {
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(reload, 4000);
    return () => clearInterval(timer);
  }, [on, reload]);
}

/** Data e hora digitadas no fuso da empresa, qualquer que seja o do navegador. */
export function toInstant(local: string, timeZone: string): string {
  const wall = Date.parse(`${local}:00Z`);
  const offset = (t: number) => Date.parse(`${new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'medium' }).format(t).replace(' ', 'T')}Z`) - t;
  return new Date(wall - offset(wall - offset(wall))).toISOString();
}
