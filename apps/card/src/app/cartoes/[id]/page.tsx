'use client';
import type { CardDetail, HistoryItem, OwnMessage, OwnPrivacyRequest, Page } from '@club/contracts';
import { Badge, Button, Checkbox, Dialog, Failure, Loading, Notice, QrImage, SelectField, StampRow, TextArea } from '@club/ui';
import { BrandTop, brandTheme } from '@club/ui/brand';
import { api, formatDate, formatDateTime, useAction, useApi } from '@club/ui/client';
import { formatMovement } from '@club/ui/money';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { use, useEffect, useState } from 'react';
import { Balances, Catalog, Coupons, headline } from '@/lib/benefits';
import { Referral } from '@/lib/referral';
import { Wallets } from '@/lib/wallets';

type Identification = { code: string; expiresAt: string; svg: string };

function Identify({ id }: { id: string }) {
  const { data, error, reload } = useApi<Identification>(`/me/cards/${id}/identification`);
  const [left, setLeft] = useState<number | null>(null);
  useEffect(() => {
    if (!data) return;
    const tick = () => setLeft(Math.max(0, Math.round((Date.parse(data.expiresAt) - Date.now()) / 1000)));
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [data]);
  if (error) return <Failure error={error} retry={reload} />;
  if (!data) return <Loading label="Gerando código" />;
  return (
    <div className="grid gap-4 text-center">
      <p>Mostre para a equipe confirmar sua visita ou entregar a recompensa.</p>
      {left === 0
        ? <><Notice tone="warn">Este código venceu.</Notice><Button onClick={reload}>Gerar outro código</Button></>
        : (
          <>
            <QrImage svg={data.svg} label="QR Code do seu cartão para o atendimento" />
            <p data-testid="card-code" className="text-4xl font-bold tracking-wide">{data.code}</p>
            {left !== null && <p className="text-muted">Vale por {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}</p>}
          </>
        )}
    </div>
  );
}

function History({ id }: { id: string }) {
  const { data, error, reload } = useApi<Page<HistoryItem>>(`/me/cards/${id}/history`);
  const [more, setMore] = useState<{ items: HistoryItem[]; next: string | null } | null>(null);
  const action = useAction();
  if (error) return <Failure error={error} retry={reload} />;
  if (!data) return <Loading />;
  const items = [...data.items, ...(more?.items ?? [])];
  const cursor = more ? more.next : data.nextCursor;
  if (!items.length) return <p className="text-muted">Seu histórico começa na primeira visita confirmada.</p>;
  return (
    <>
      <ul>
        {items.map((h) => (
          <li key={h.id} className="flex items-baseline justify-between gap-4 border-b border-line py-3">
            <span className="min-w-0"><span className="font-semibold">{h.label}</span><span className="block text-sm text-muted">{h.unit && `${h.unit}, `}{formatDateTime(h.at)}</span></span>
            {h.quantity !== null && <span className="shrink-0 tabular-nums">{formatMovement(h)}</span>}
          </li>
        ))}
      </ul>
      <Failure error={action.error} />
      {cursor && <Button tone="secondary" className="mt-3" busy={action.busy} onClick={() => void action.run(async () => {
        const page = await api<Page<HistoryItem>>('GET', `/me/cards/${id}/history?cursor=${cursor}`);
        setMore({ items: [...(more?.items ?? []), ...page.items], next: page.nextCursor });
      })}>Mostrar mais</Button>}
    </>
  );
}

function Privacy({ card }: { card: CardDetail }) {
  const preferences = useApi<{ marketing: boolean; operational: boolean }>(`/me/preferences?cardId=${card.id}`);
  const messages = useApi<OwnMessage[]>(`/me/cards/${card.id}/messages`);
  const requests = useApi<OwnPrivacyRequest[]>(`/me/cards/${card.id}/privacy-requests`);
  const change = useAction();
  const request = useAction();
  const [sent, setSent] = useState(false);
  const { branding, name } = card.establishment;
  const save = (body: { marketing: boolean } | { operational: boolean }) => void change.run(async () => preferences.setData(await api('PATCH', '/me/preferences', { cardId: card.id, ...body })));
  return (
    <div className="grid gap-5">
      <Failure error={preferences.error ?? change.error} />
      {preferences.data && (
        <div>
          <Checkbox label={`Receber promoções de ${name} pelo WhatsApp`} checked={preferences.data.marketing} disabled={change.busy} hint="Não altera seus benefícios nem suas recompensas."
            onChange={(e) => save({ marketing: e.target.checked })} />
          <Checkbox label="Receber avisos sobre meus benefícios" checked={preferences.data.operational} disabled={change.busy} hint="Resgates, estornos e vencimentos. Não inclui promoções."
            onChange={(e) => save({ operational: e.target.checked })} />
        </div>
      )}
      <div className="folds">
      <details>
        <summary className="min-h-11 py-2 font-medium">Mensagens que recebi</summary>
        <Failure error={messages.error} />
        {messages.data && !messages.data.length && <p className="text-muted">Nenhuma mensagem ainda.</p>}
        <ul>{messages.data?.map((m) => <li key={m.id} className="border-b border-line py-3"><p className="whitespace-pre-line break-words">{m.text}</p><p className="text-sm text-muted">{m.purpose === 'marketing' ? 'Promoção' : 'Aviso'}, {formatDateTime(m.sentAt)}</p></li>)}</ul>
      </details>
      <details><summary className="min-h-11 py-2 font-medium">Termos do programa</summary><p className="whitespace-pre-line">{branding.terms}</p></details>
      <details><summary className="min-h-11 py-2 font-medium">Aviso de privacidade</summary><p className="whitespace-pre-line">{branding.privacyNotice}</p></details>
      <details>
        <summary className="min-h-11 py-2 font-medium">Fazer um pedido sobre meus dados</summary>
        <form className="grid gap-4 pt-2" noValidate onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          setSent(false);
          void request.run(async () => { await api('POST', '/me/privacy-requests', { cardId: card.id, type: f.get('type'), details: f.get('details') }); setSent(true); requests.reload(); });
        }}>
          <SelectField label="O que você precisa" name="type"><option value="access">Receber uma cópia dos meus dados</option><option value="correction">Corrigir meus dados</option><option value="deletion">Excluir meus dados</option></SelectField>
          <TextArea label="Detalhes (opcional)" name="details" rows={3} error={request.field('details')} />
          <Failure error={request.error} />
          {sent && <Notice tone="ok">Pedido registrado. {name} é responsável por responder.</Notice>}
          <Button type="submit" tone="secondary" busy={request.busy}>Enviar pedido</Button>
        </form>
      </details>
      </div>
      <Failure error={requests.error} />
      {requests.data && requests.data.length > 0 && (
        <div>
          <h3>Seus pedidos</h3>
          <ul>{requests.data.map((r) => (
            <li key={r.id} className="border-b border-line py-2">{REQUEST[r.type]} <Badge tone={r.status === 'done' ? 'ok' : 'neutral'}>{r.status === 'open' ? 'Em análise' : r.status === 'done' ? 'Atendido' : 'Recusado'}</Badge>
              <span className="block text-sm text-muted">{formatDate(r.createdAt)}{r.response && `. ${r.response}`}</span></li>
          ))}</ul>
        </div>
      )}
    </div>
  );
}

const REQUEST = { access: 'Cópia dos dados', correction: 'Correção', deletion: 'Exclusão' } as const;
const PAST = { redeemed: 'Usada', expired: 'Vencida', cancelled: 'Cancelada' } as const;

export default function CardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const { data: card, error, reload } = useApi<CardDetail>(`/me/cards/${id}`);
  const [identifying, setIdentifying] = useState(false);
  const signedOut = error?.status === 401;
  useEffect(() => { if (signedOut) router.replace('/cartoes'); }, [signedOut, router]);
  // Atualiza ao voltar para a tela: o carimbo é dado no aparelho da equipe.
  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') reload(); };
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
  }, [reload]);

  if (!card) return error && !signedOut ? <div className="grid gap-4"><Failure error={error} retry={reload} /><Link href="/cartoes">Ver meus cartões</Link></div> : <Loading />;
  const { branding, name } = card.establishment;
  const ready = card.grants.filter((g) => g.status === 'available' || g.status === 'reserved');
  const past = card.grants.filter((g) => g.status !== 'available' && g.status !== 'reserved');
  const { title, detail } = headline(card);
  const several = card.programs.length > 1;
  return (
    <div className="-mb-12" style={brandTheme(branding.primaryColor)}>
      <BrandTop color={branding.primaryColor}>
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            {branding.logoUrl && <img src={branding.logoUrl} alt="" className="size-12 shrink-0 rounded-lg bg-white object-contain" />}
            <div className="min-w-0 leading-tight">
              <p className="truncate font-semibold">{name}</p>
              <p className="truncate">Olá, {card.name.split(' ')[0]}</p>
            </div>
          </div>
          <Link href="/cartoes" className="inline-flex min-h-11 shrink-0 items-center underline underline-offset-4">Meus cartões</Link>
        </div>
        <h1 className="mt-7 text-[clamp(2.75rem,17vw,4.25rem)]! leading-[0.92]! text-balance break-words">{title}</h1>
        {detail && <p className="mt-3 text-lg">{detail}</p>}
        {card.programs.map((p) => (
          <section key={p.id} aria-label={p.name} className="mt-6">
            <StampRow target={p.target} progress={p.progress} primaryColor={branding.primaryColor} secondaryColor={branding.secondaryColor} />
            <p className="mt-3">{several ? `${p.name}: ` : ''}{p.progress} de {p.target} carimbos para {p.reward.name}{p.cycleExpiresAt && `. Vence em ${formatDate(p.cycleExpiresAt)}`}</p>
          </section>
        ))}
        <Balances card={card} />
      </BrandTop>
      <div className="grid gap-10 pt-6 pb-8">
      {(error || !card.confirmed || (!card.programs.length && !card.balances.length)) && (
        <div className="grid gap-3">
          <Failure error={error} retry={reload} />
          {!card.programs.length && !card.balances.length && <Notice>{name} não tem programa ativo no momento.</Notice>}
          {!card.confirmed && <Notice>Você já está juntando benefícios. Para poder usá-los, mostre seu código à equipe na próxima visita: ela confirma seu cadastro na hora.</Notice>}
        </div>
      )}
      {ready.length > 0 && (
        <section>
          <h2>Suas recompensas</h2>
          <ul>
            {ready.map((g) => (
              <li key={g.id} className="border-b border-line py-3">
                <strong className="block font-semibold">{g.rewardName}</strong>
                <span className="block text-muted">{g.expiresAt ? `Vale até ${formatDate(g.expiresAt)}` : 'Sem vencimento'}{g.status === 'reserved' && '. Resgate em andamento'}</span>
                {g.terms && <span className="block text-muted">{g.terms}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <Coupons card={card} />
      <Catalog card={card} />
      <Wallets cardId={id} />
      <Referral cardId={id} establishment={name} />
      <section>
        <h2>Histórico</h2>
        <History key={JSON.stringify([card.programs.map((p) => p.progress), card.balances.map((b) => [b.available, b.pending]), ready.length])} id={id} />
        {past.length > 0 && <ul className="mt-4 grid gap-2">{past.map((g) => <li key={g.id}>{g.rewardName} <Badge>{PAST[g.status as keyof typeof PAST]}</Badge></li>)}</ul>}
      </section>
      {card.programs.length + card.balances.length > 0 && <div className="folds">{[...card.programs, ...card.balances].map((p) => (
        <details key={p.id}><summary className="min-h-11 py-2 font-medium">Regras de {p.name}</summary><ul className="grid list-disc gap-1 pl-5">{p.summary.map((l) => <li key={l}>{l}</li>)}</ul></details>
      ))}</div>}
      <section><h2 className="mb-3">Preferências e privacidade</h2><Privacy card={card} /></section>
      </div>
      <div data-bar className="sticky bottom-0 -mx-4 border-t border-line bg-paper px-4 pt-3 pb-5">
        <Button className="min-h-14 w-full text-lg" onClick={() => setIdentifying(true)}>Mostrar código</Button>
      </div>
      <Dialog title="Código do cartão" open={identifying} onClose={() => { setIdentifying(false); reload(); }}><Identify id={id} /></Dialog>
    </div>
  );
}
