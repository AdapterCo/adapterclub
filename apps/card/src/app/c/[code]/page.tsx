import type { Establishment } from '@club/contracts';
import { StampRow } from '@club/ui';
import { BrandIntro, brandTheme } from '@club/ui/brand';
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
    <div style={brandTheme(branding.primaryColor)}>
      <BrandIntro name={data.name} branding={branding}>
        {programs.map((p) => (
          <section key={p.id} aria-label={p.name} className="mt-6">
            <StampRow target={p.target} progress={0} primaryColor={branding.primaryColor} secondaryColor={branding.secondaryColor} />
            <p className="mt-3">{programs.length > 1 ? `${p.name}: ` : ''}{p.target} carimbos para {p.reward.name}</p>
          </section>
        ))}
        {benefits.length > 0 && (
          <ul className="mt-6 divide-y divide-current/40 border-t border-current/40">
            {benefits.map((b) => <li key={b.id} className="py-3"><strong className="block font-display text-2xl">{b.name}</strong>{b.summary[0]}</li>)}
          </ul>
        )}
      </BrandIntro>
      <div className="grid gap-8 pt-7">
      <Entry establishment={data} />
      <div className="folds empty:hidden">
        {programs.map((p) => (
          <details key={p.id}>
            <summary className="min-h-11 py-2 font-medium">Como funciona: {p.name}</summary>
            <ul className="grid list-disc gap-1 pl-5">{p.summary.map((l) => <li key={l}>{l}</li>)}</ul>
            {p.reward.terms && <p className="mt-2 whitespace-pre-line text-muted">{p.reward.terms}</p>}
          </details>
        ))}
        {benefits.map((b) => (
          <details key={b.id}>
            <summary className="min-h-11 py-2 font-medium">Como funciona: {b.name}</summary>
            <ul className="grid list-disc gap-1 pl-5">{b.summary.slice(1).map((l) => <li key={l}>{l}</li>)}</ul>
          </details>
        ))}
      {data.referral && (
        <details>
          <summary className="min-h-11 py-2 font-medium">Como funcionam as indicações</summary>
          <ul className="grid list-disc gap-1 pl-5">{data.referral.summary.map((l) => <li key={l}>{l}</li>)}</ul>
          {data.referral.terms && <p className="mt-2 whitespace-pre-line text-muted">{data.referral.terms}</p>}
        </details>
      )}
      </div>
      </div>
    </div>
  );
}
