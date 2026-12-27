import type { Establishment } from '@club/contracts';
import { StampCard } from '@club/ui';
import type { Metadata } from 'next';
import { cache } from 'react';
import { Entry } from './entry';

type Props = { params: Promise<{ code: string }> };
type Result = { state: 'open'; data: Establishment } | { state: 'closed' | 'failed' };

const load = cache(async (code: string): Promise<Result> => {
  const base = process.env.API_INTERNAL_URL ?? process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
  try {
    const res = await fetch(`${base}/v1/public/establishments/${encodeURIComponent(code)}`, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (res.ok) return { state: 'open', data: (await res.json()) as Establishment };
    return { state: res.status < 500 ? 'closed' : 'failed' };
  } catch {
    return { state: 'failed' };
  }
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const result = await load((await params).code);
  if (result.state !== 'open') return { title: 'Página indisponível', robots: { index: false } };
  const { name, branding } = result.data;
  return { title: `Clube de ${name}`, description: branding.description || branding.headline };
}

export default async function EstablishmentPage({ params }: Props) {
  const result = await load((await params).code);
  if (result.state !== 'open') {
    return (
      <div className="py-10">
        <h1>{result.state === 'closed' ? 'Este clube não está disponível' : 'Não conseguimos abrir a página'}</h1>
        <p className="mt-3">{result.state === 'closed' ? 'O link pode estar incorreto ou o estabelecimento pausou novas entradas. Pergunte à equipe no local.' : 'Tente de novo em alguns instantes.'}</p>
        <p className="mt-5">Já participa? <a href="/cartoes">Ver meus cartões</a></p>
      </div>
    );
  }
  const { data } = result;
  const { branding, programs, benefits } = data;
  return (
    <div className="grid gap-7">
      <div>
        <h1 className="break-words text-3xl">{branding.headline}</h1>
        {branding.description && <p className="mt-2 text-lg">{branding.description}</p>}
      </div>
      {programs.map((p) => (
        <section key={p.id} aria-label={p.name} className="grid gap-3">
          <StampCard establishment={data.name} programName={p.name} rewardName={p.reward.name} logoUrl={branding.logoUrl} primaryColor={branding.primaryColor} secondaryColor={branding.secondaryColor} target={p.target} progress={0} />
          <details>
            <summary className="min-h-11 py-2 font-medium">Como funciona</summary>
            <ul className="grid list-disc gap-1 pl-5">{p.summary.map((l) => <li key={l}>{l}</li>)}</ul>
            {p.reward.terms && <p className="mt-2 whitespace-pre-line text-muted">{p.reward.terms}</p>}
          </details>
        </section>
      ))}
      {benefits.map((b) => (
        <section key={b.id} className="rounded-xl border-l-8 border-gold bg-paper p-5 ring-1 ring-line">
          <h2>{b.name}</h2>
          <p className="text-lg">{b.summary[0]}</p>
          <details>
            <summary className="min-h-11 py-2 font-medium">Como funciona</summary>
            <ul className="grid list-disc gap-1 pl-5">{b.summary.slice(1).map((l) => <li key={l}>{l}</li>)}</ul>
          </details>
        </section>
      ))}
      {data.referral && (
        <details>
          <summary className="min-h-11 py-2 font-medium">Como funcionam as indicações</summary>
          <ul className="grid list-disc gap-1 pl-5">{data.referral.summary.map((l) => <li key={l}>{l}</li>)}</ul>
          {data.referral.terms && <p className="mt-2 whitespace-pre-line text-muted">{data.referral.terms}</p>}
        </details>
      )}
      <Entry establishment={data} />
    </div>
  );
}
