'use client';
import type { ApiError } from '@club/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';

export class ApiFailure extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly fieldErrors: Record<string, string> = {}) {
    super(message);
  }
}

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

export async function api<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
  let res: Response;
  const form = body instanceof FormData;
  try {
    res = await fetch(`${API_URL}/v1${path}`, {
      method, credentials: 'include',
      headers: { ...(body !== undefined && !form && { 'Content-Type': 'application/json' }), ...(idempotencyKey && { 'Idempotency-Key': idempotencyKey }) },
      ...(body !== undefined && { body: form ? body : JSON.stringify(body) }),
    });
  } catch {
    throw new ApiFailure(0, 'OFFLINE', 'Sem conexão. Verifique a internet e tente de novo.');
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new ApiFailure(res.status, 'BAD_RESPONSE', 'Resposta inesperada do servidor. Tente de novo.');
  }
  if (res.ok) return data as T;
  const error = data as Partial<ApiError> | null;
  throw new ApiFailure(res.status, error?.code ?? 'UNKNOWN', error?.message ?? 'Não foi possível concluir. Tente de novo.', error?.fieldErrors);
}

const asFailure = (e: unknown) => (e instanceof ApiFailure ? e : new ApiFailure(0, 'UNKNOWN', 'Algo falhou. Tente de novo.'));

/** Leitura com estados de carregamento e erro. `path` nulo adia a busca. */
export function useApi<T>(path: string | null) {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: ApiFailure | null }>({ path: null, data: null, error: null });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (path === null) return;
    let live = true;
    api<T>('GET', path).then(
      (data) => live && setState({ path, data, error: null }),
      (e) => live && setState((s) => ({ path, data: s.path === path ? s.data : null, error: asFailure(e) })),
    );
    return () => { live = false; };
  }, [path, version]);
  const current = state.path === path;
  // Leitura cortada pela queda da rede: tenta de novo sozinha, para o erro não ficar preso depois que ela volta.
  const failed = current ? state.error : null;
  useEffect(() => {
    if (failed?.code !== 'OFFLINE') return;
    const timer = setTimeout(() => setVersion((v) => v + 1), 3000);
    return () => clearTimeout(timer);
  }, [failed]);
  return {
    data: current ? state.data : null, error: current ? state.error : null, loading: path !== null && !current,
    reload: useCallback(() => setVersion((v) => v + 1), []),
    setData: (data: T) => setState({ path, data, error: null }),
  };
}

/** Envio com bloqueio de clique duplo, erro geral e erros por campo. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiFailure | null>(null);
  const running = useRef(false);
  const run = async (fn: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(asFailure(e));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, error, run, clear: () => setError(null), field: (name: string) => error?.fieldErrors[name] };
}

/**
 * Chave estável enquanto a operação é a mesma: se a rede cair depois do servidor gravar,
 * tentar de novo devolve o resultado original em vez de duplicar. Chamar `done` após o sucesso.
 */
export function useIdempotencyKey() {
  const ref = useRef<{ signature: string; key: string } | null>(null);
  return {
    keyFor(signature: string) {
      if (ref.current?.signature !== signature) ref.current = { signature, key: crypto.randomUUID() };
      return ref.current.key;
    },
    done() { ref.current = null; },
  };
}

export const formatDate = (value: string, timeZone?: string) => new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone }).format(new Date(value));
export const formatDateTime = (value: string, timeZone?: string) =>
  new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone }).format(new Date(value));
