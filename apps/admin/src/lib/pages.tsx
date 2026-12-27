'use client';
import type { Page } from '@club/contracts';
import { api, type ApiFailure } from '@club/ui/client';
import { useApi } from '@club/ui/client';
import { useState } from 'react';

/** Lista com cursor: a primeira página vem de useApi e as demais se acrescentam. */
export function usePages<T>(path: string) {
  const { data, error, reload } = useApi<Page<T>>(path);
  const [rest, setRest] = useState<{ first: Page<T>; items: T[]; next: string | null } | null>(null);
  const [failure, setFailure] = useState<ApiFailure | null>(null);
  // Páginas extras só valem para a primeira página de que partiram.
  const extra = rest && rest.first === data ? rest : null;
  const next = extra ? extra.next : (data?.nextCursor ?? null);
  const more = () => {
    if (!data || !next) return;
    api<Page<T>>('GET', `${path}${path.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(next)}`).then(
      (p) => { setFailure(null); setRest({ first: data, items: [...(extra?.items ?? []), ...p.items], next: p.nextCursor }); }, (e: ApiFailure) => setFailure(e),
    );
  };
  return { items: data && [...data.items, ...(extra?.items ?? [])], error: error ?? failure, next, more, reload };
}
