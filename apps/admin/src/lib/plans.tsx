'use client';
import { FEATURE_LABEL, type Feature, formatCents, LIMIT_LABEL, LIMITS, type PlanLimits, type SubscriptionStatus, type Usage } from '@club/contracts';

export const SUBSCRIPTION_TONE: Record<SubscriptionStatus, 'ok' | 'warn' | 'danger' | 'neutral'> = { trial: 'neutral', active: 'ok', pending: 'warn', overdue: 'warn', cancelled: 'danger', suspended: 'danger' };
export const planPrice = (cents: number | null) => (cents === null ? 'Preço a combinar' : cents === 0 ? 'Sem custo' : `${formatCents(cents)} por mês`);

export const Limits = ({ limits }: { limits: PlanLimits }) => (
  <ul className="list-disc pl-5">{LIMITS.map((l) => <li key={l}>{LIMIT_LABEL[l]}: {limits[l]?.toLocaleString('pt-BR') ?? 'sem limite'}</li>)}</ul>
);
export const Features = ({ features }: { features: Feature[] }) => <p>{features.length ? features.map((f) => FEATURE_LABEL[f]).join(', ') : 'Só carimbos, clientes e relatórios.'}</p>;

export const UsageList = ({ usage }: { usage: Usage[] }) => (
  <ul className="grid gap-3">
    {usage.map((u) => {
      const over = u.max !== null && u.used > u.max;
      return (
        <li key={u.limit}>
          <div className="flex justify-between gap-4"><span>{LIMIT_LABEL[u.limit]}</span><span className="font-semibold tabular-nums">{u.used.toLocaleString('pt-BR')}{u.max === null ? ', sem limite' : ` de ${u.max.toLocaleString('pt-BR')}`}</span></div>
          {u.max !== null && <div aria-hidden className="mt-1 h-2 rounded bg-wash"><div className={`h-2 rounded ${over ? 'bg-danger' : 'bg-pad'}`} style={{ width: `${Math.min(100, u.max ? (u.used / u.max) * 100 : u.used ? 100 : 0)}%` }} /></div>}
          {over && <p className="text-sm font-medium text-danger">Acima do limite. O que existe continua, mas não dá para acrescentar.</p>}
        </li>
      );
    })}
  </ul>
);
