'use client';
import type { CardReferral } from '@club/contracts';
import { Button, Notice } from '@club/ui';
import { useApi } from '@club/ui/client';
import { useState } from 'react';

type Saved = { code: string; sessionId?: string };
const key = (code: string) => `indicacao:${code}`;

/** Guarda o último link de indicação aberto neste aparelho até o cadastro. Só o código e o identificador aleatório do acesso. */
export function rememberReferral(establishment: string, referral: Saved) {
  try { localStorage.setItem(key(establishment), JSON.stringify(referral)); } catch { /* Sem armazenamento, o convite vale nesta página. */ }
}
export function savedReferral(establishment: string): Saved | null {
  try { return JSON.parse(localStorage.getItem(key(establishment)) ?? 'null') as Saved | null; } catch { return null; }
}
export function forgetReferral(establishment: string) {
  try { localStorage.removeItem(key(establishment)); } catch { /* Nada guardado. */ }
}

export function Referral({ cardId, establishment }: { cardId: string; establishment: string }) {
  const { data: r } = useApi<CardReferral | null>(`/me/cards/${cardId}/referral`);
  const [copied, setCopied] = useState<boolean | null>(null);
  if (!r) return null;
  return (
    <section>
      <h2 className="mb-3">Indique amigos</h2>
      <div className="grid gap-4 rounded-xl bg-paper p-5 ring-1 ring-line">
        <p>{r.summary[0]}</p>
        <label className="grid gap-1 font-medium">Seu link<input readOnly value={r.url} onFocus={(e) => e.target.select()} className="min-h-11 w-full rounded-lg border border-field bg-wash px-3 text-base font-normal text-ink" /></label>
        <div className="flex flex-wrap gap-3">
          <Button onClick={() => void navigator.clipboard.writeText(r.url).then(() => setCopied(true), () => setCopied(false))}>Copiar link</Button>
          {typeof navigator.share === 'function' && <Button tone="secondary" onClick={() => void navigator.share({ title: `Clube de ${establishment}`, url: r.url }).catch(() => {})}>Compartilhar</Button>}
        </div>
        {copied !== null && <Notice tone={copied ? 'ok' : 'warn'}>{copied ? 'Link copiado.' : 'Não foi possível copiar. Selecione o link acima.'}</Notice>}
        <p>{r.joined === 0 ? 'Ninguém se cadastrou pelo seu link ainda.' : `${r.joined} ${r.joined === 1 ? 'pessoa se cadastrou' : 'pessoas se cadastraram'} pelo seu link, ${r.rewarded} com benefício liberado.`}</p>
        <details><summary className="min-h-11 py-2 font-medium">Regras das indicações</summary><ul className="grid list-disc gap-1 pl-5">{r.summary.map((l) => <li key={l}>{l}</li>)}</ul>{r.terms && <p className="mt-2 whitespace-pre-line text-muted">{r.terms}</p>}</details>
      </div>
    </section>
  );
}
