/** Métricas no formato do Prometheus. Sem empresa, cliente ou telefone nos rótulos. */
import { Controller, Get, Inject, Injectable, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Db } from '@club/db';
import { queueStates, type Wallets } from '@club/domain';
import type { Request, Response } from 'express';
import { Public } from './access.ts';
import { ApiException, Doc, ENV, type Env, notFound, sameHash, sha256 } from './core.ts';
import { WALLETS } from './wallets.ts';

const BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5];

@Injectable()
export class Metrics {
  private readonly routes = new Map<string, { labels: string; count: number; sum: number; buckets: number[] }>();

  /** `route` é o padrão declarado (`/v1/tenant/customers/:id`), nunca o caminho pedido. */
  observe(method: string, route: string, status: number, seconds: number) {
    const labels = `method="${method}",route="${route}",status="${status}"`;
    let row = this.routes.get(labels);
    if (!row) this.routes.set(labels, row = { labels, count: 0, sum: 0, buckets: BUCKETS.map(() => 0) });
    row.count++;
    row.sum += seconds;
    BUCKETS.forEach((limit, i) => { if (seconds <= limit) row.buckets[i]!++; });
  }
  render(): string[] {
    const lines = ['# TYPE club_http_request_seconds histogram'];
    for (const r of this.routes.values()) {
      BUCKETS.forEach((limit, i) => lines.push(`club_http_request_seconds_bucket{${r.labels},le="${limit}"} ${r.buckets[i]}`));
      lines.push(`club_http_request_seconds_bucket{${r.labels},le="+Inf"} ${r.count}`, `club_http_request_seconds_sum{${r.labels}} ${r.sum.toFixed(4)}`, `club_http_request_seconds_count{${r.labels}} ${r.count}`);
    }
    return lines;
  }
}

const seconds = (d: Date) => Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));

@ApiTags('Saúde')
@Controller('health')
export class MetricsController {
  constructor(@Inject(Metrics) private readonly metrics: Metrics, @Inject(Db) private readonly db: Db, @Inject(ENV) private readonly env: Env, @Inject(WALLETS) private readonly wallets: Wallets) {}

  @Public() @Doc('Métricas para o monitoramento. Exige Authorization: Bearer com METRICS_TOKEN.')
  @Get('metrics')
  async get(@Req() req: Request, @Res() res: Response) {
    const token = this.env.METRICS_TOKEN;
    if (!token) throw notFound('Endereço');
    if (!sameHash(sha256(`Bearer ${token}`), sha256(req.header('authorization') ?? ''))) throw new ApiException(401, 'INVALID_KEY', 'Chave de monitoramento inválida.');
    const lines = this.metrics.render();
    const gauge = (name: string, rows: [labels: string, value: number][]) => {
      lines.push(`# TYPE ${name} gauge`, ...rows.map(([labels, value]) => `${name}${labels && `{${labels}}`} ${value}`));
    };
    const { queues, jobs, channels } = await this.db.system(async (tx) => ({
      queues: await queueStates(tx), jobs: await tx.worker_heartbeats.findMany({ orderBy: { job: 'asc' } }),
      channels: await tx.messaging_connections.count({ where: { status: 'active', last_error: { not: null } } }),
    }));
    gauge('club_queue_pending', queues.map((q) => [`queue="${q.name}"`, q.pending]));
    gauge('club_queue_failed', queues.map((q) => [`queue="${q.name}"`, q.failed]));
    gauge('club_queue_oldest_seconds', queues.map((q) => [`queue="${q.name}"`, q.oldest ? seconds(q.oldest) : 0]));
    gauge('club_worker_last_success_age_seconds', jobs.flatMap((j) => (j.last_success_at ? [[`job="${j.job}"`, seconds(j.last_success_at)]] : [])));
    gauge('club_worker_failing', jobs.map((j) => [`job="${j.job}"`, j.last_failure_at && (!j.last_success_at || j.last_failure_at > j.last_success_at) ? 1 : 0]));
    gauge('club_whatsapp_connections_with_error', [['', channels]]);
    gauge('club_wallet_problem', Object.entries(this.wallets.problems).map(([wallet, problem]) => [`wallet="${wallet}"`, problem ? 1 : 0]));
    if (this.wallets.certificateExpiresAt) gauge('club_apple_certificate_expires_in_seconds', [['', Math.round((this.wallets.certificateExpiresAt.getTime() - Date.now()) / 1000)]]);
    gauge('process_resident_memory_bytes', [['', process.memoryUsage().rss]]);
    gauge('process_uptime_seconds', [['', Math.round(process.uptime())]]);
    res.type('text/plain; version=0.0.4').send(`${lines.join('\n')}\n`);
  }
}
