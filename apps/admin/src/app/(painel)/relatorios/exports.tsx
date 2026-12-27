'use client';
import { EXPORT_LIMIT, type ExportJob, type ExportParams, type Segment } from '@club/contracts';
import { Badge, Button, buttonClass, Failure, Loading, Panel, SelectField } from '@club/ui';
import { api, API_URL, formatDateTime, useAction, useApi } from '@club/ui/client';
import { useEffect, useState } from 'react';
import { useSession } from '@/lib/session';

const KIND: Record<ExportParams['kind'], string> = { customers: 'Clientes', purchases: 'Compras', referrals: 'Indicações' };
const STATUS = { pending: ['Na fila', 'warn'], running: ['Gerando', 'warn'], ready: ['Pronto', 'ok'], failed: ['Falhou', 'danger'], expired: ['Vencido', 'neutral'] } as const;

export function Exports({ range }: { range: { from: string; to: string } }) {
  const { active, can } = useSession();
  const jobs = useApi<ExportJob[]>('/tenant/exports');
  const segments = useApi<Segment[]>(can('customer.manage') ? '/tenant/segments' : null);
  const [kind, setKind] = useState<ExportParams['kind']>(can('customer.manage') ? 'customers' : 'purchases');
  const [segmentId, setSegment] = useState('');
  const action = useAction();
  const { reload } = jobs;
  const waiting = jobs.data?.some((j) => j.status === 'pending' || j.status === 'running');
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(reload, 2000);
    return () => clearInterval(timer);
  }, [waiting, reload]);
  return (
    <Panel title="Exportar CSV">
      <p className="text-muted">Abre em planilhas. Até {EXPORT_LIMIT.toLocaleString('pt-BR')} linhas por arquivo, disponível por 24 horas só para você. Cada pedido e download fica na auditoria.</p>
      <form className="mt-4 grid items-end gap-4 sm:grid-cols-3" onSubmit={(e) => {
        e.preventDefault();
        void action.run(async () => { await api('POST', '/tenant/exports', kind === 'customers' ? { kind, segmentId: segmentId || null } : { kind, ...range }); reload(); });
      }}>
        <SelectField label="O que exportar" value={kind} onChange={(e) => setKind(e.target.value as ExportParams['kind'])}>{(Object.keys(KIND) as ExportParams['kind'][]).filter((k) => k !== 'customers' || can('customer.manage')).map((k) => <option key={k} value={k}>{KIND[k]}</option>)}</SelectField>
        {kind === 'customers' && <SelectField label="Segmento" value={segmentId} onChange={(e) => setSegment(e.target.value)}><option value="">Todos os clientes</option>{segments.data?.filter((s) => s.status === 'active').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</SelectField>}
        <Button type="submit" busy={action.busy}>Gerar arquivo</Button>
      </form>
      {kind !== 'customers' && <p className="mt-2 text-sm text-muted">Usa o período escolhido no alto da página.</p>}
      <div className="mt-4"><Failure error={action.error ?? jobs.error ?? segments.error} /></div>
      {!jobs.data && !jobs.error && <Loading />}
      <ul aria-label="Arquivos pedidos">
        {jobs.data?.map((j) => (
          <li key={j.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-3">
            <span>{KIND[j.kind]} <Badge tone={STATUS[j.status][1]}>{STATUS[j.status][0]}</Badge>
              <span className="block text-sm text-muted">{formatDateTime(j.createdAt, active.timezone)}{j.rows !== null && `, ${j.rows.toLocaleString('pt-BR')} ${j.rows === 1 ? 'linha' : 'linhas'}`}{j.status === 'failed' && (j.error === 'too_many_rows' ? '. Passou do limite de linhas. Reduza o período ou use um segmento.' : '. Peça de novo; se repetir, acione o suporte.')}</span></span>
            {j.status === 'ready' && <a className={buttonClass('secondary')} href={`${API_URL}/v1/tenant/exports/${j.id}/download`}>Baixar</a>}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
