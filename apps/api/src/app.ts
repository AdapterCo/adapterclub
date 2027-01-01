import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Module } from '@nestjs/common';
import { APP_GUARD, NestFactory, Reflector } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { ApiError } from '@club/contracts';
import { Db } from '@club/db';
import { channelFrom, DomainConflict, walletsFrom } from '@club/domain';
import cookieParser from 'cookie-parser';
import type { NextFunction, Response } from 'express';
import helmet from 'helmet';
import { type Logger, pino } from 'pino';
import { AccessGuard, type ClubRequest, Sessions } from './access.ts';
import { SmtpMessenger } from './email.ts';
import { DevController, DevMessenger, FilesController, LocalStorage, Messenger, Storage } from './adapters.ts';
import { AutomationsController } from './automations.ts';
import { AttendanceController, AttendanceService } from './attendance.ts';
import { CustomerAuthController, StaffAuthController } from './auth.ts';
import { CampaignsController, SendReportController } from './campaigns.ts';
import { CatalogItemsController, ProgramsController, RewardsController } from './catalog.ts';
import { cloudflareClientIp } from './client-ip.ts';
import { ApiException, ENV, type Env } from './core.ts';
import { CouponsController } from './coupons.ts';
import { AlertsController, CustomerCrmController, PrivacyController, SegmentsController, TagsController } from './crm.ts';
import { DevicesController } from './devices.ts';
import { MembersController } from './members.ts';
import { Metrics, MetricsController } from './metrics.ts';
import { Mfa } from './mfa.ts';
import { CHANNEL, CustomerMessagesController, MessagingController, TemplatesController, WebhooksController } from './messaging.ts';
import { HealthController, ReportsController } from './operations.ts';
import { IntegrationApiController, IntegrationsController, IntegrationsService, OutgoingWebhooksController } from './integrations.ts';
import { BillingController, billingProvider, BillingWebhookController, PlatformController } from './platform.ts';
import { MeController, PublicController } from './portal.ts';
import { PurchasesController, PurchasesService } from './purchases.ts';
import { ReferralsController } from './referrals.ts';
import { ExportsController, OperationalReportsController } from './reports.ts';
import { TenantsController } from './tenants.ts';
import { AppleWebServiceController, CardWalletsController, WALLETS, WalletsController } from './wallets.ts';

@Catch()
class ErrorFilter implements ExceptionFilter {
  constructor(private readonly log: Logger) {}
  catch(error: unknown, host: ArgumentsHost) {
    const http = host.switchToHttp();
    const { requestId } = http.getRequest<ClubRequest>();
    const res = http.getResponse<Response>();
    if (res.headersSent) return;
    let status = 500;
    let body: ApiError = { code: 'INTERNAL', message: 'Algo falhou do nosso lado. Tente de novo em instantes.', requestId };
    if (error instanceof ApiException) {
      status = error.getStatus();
      body = { code: error.code, message: error.message, requestId, ...(error.fieldErrors && { fieldErrors: error.fieldErrors }) };
    } else if (error instanceof DomainConflict) {
      status = 409;
      body = { code: error.code, message: error.message, requestId };
    } else if (error instanceof HttpException) {
      status = error.getStatus();
      const messages: Record<number, string> = { 404: 'Endereço não encontrado.', 413: 'Arquivo maior que o permitido.' };
      body = { code: `HTTP_${status}`, message: messages[status] ?? 'Requisição inválida.', requestId };
    } else {
      // Só tipo, código e pilha: mensagens do ORM podem carregar dados pessoais.
      const e = error as Error & { code?: string };
      this.log.error({ requestId, name: e?.name, code: e?.code, stack: e?.stack?.split('\n').filter((l) => l.trim().startsWith('at ')).slice(0, 12) }, 'erro não tratado');
    }
    res.status(status).json(body);
  }
}

export async function createApp(env: Env) {
  const log = pino({ level: env.LOG_LEVEL });
  const wallets = walletsFrom(env);
  for (const [wallet, problem] of Object.entries(wallets.problems)) if (problem) log.error({ wallet, problem }, 'carteira desligada: credencial com problema');
  const simulated = env.APP_ENV === 'development' || env.APP_ENV === 'test';

  @Module({
    controllers: [
      StaffAuthController, CustomerAuthController, TenantsController, MembersController, CatalogItemsController, RewardsController, ProgramsController,
      DevicesController, AttendanceController, PurchasesController, CouponsController, PublicController, MeController, ReportsController, OperationalReportsController, ExportsController,
      TagsController, SegmentsController, CustomerCrmController, PrivacyController, AlertsController, ReferralsController,
      MessagingController, TemplatesController, CustomerMessagesController, CampaignsController, AutomationsController, SendReportController, WebhooksController,
      CardWalletsController, WalletsController, AppleWebServiceController, PlatformController,
      IntegrationApiController, IntegrationsController, OutgoingWebhooksController, BillingController, BillingWebhookController, FilesController, HealthController, MetricsController,
      ...(simulated ? [DevController] : []),
    ],
    providers: [
      Reflector, Sessions, Mfa, Metrics, AccessGuard, AttendanceService, PurchasesService, IntegrationsService, billingProvider,
      { provide: ENV, useValue: env },
      { provide: Db, useFactory: () => new Db(env.DATABASE_URL) },
      { provide: CHANNEL, useValue: channelFrom(env) },
      { provide: WALLETS, useValue: wallets },
      { provide: Messenger, useFactory: () => (env.EMAIL_PROVIDER === 'smtp' ? new SmtpMessenger(env) : new DevMessenger()) },
      { provide: Storage, useClass: LocalStorage },
      { provide: APP_GUARD, useExisting: AccessGuard },
    ],
  })
  class AppModule {}

  const app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: env.LOG_LEVEL === 'silent' ? false : ['error', 'warn'], abortOnError: false });
  const metrics = app.get(Metrics);
  app.set('trust proxy', env.TRUST_PROXY_HOPS);
  if (env.TRUST_CLOUDFLARE) app.use(cloudflareClientIp);
  app.disable('x-powered-by');
  app.use(helmet());
  app.use((req: ClubRequest, res: Response, next: NextFunction) => {
    req.requestId = randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    res.setHeader('Cache-Control', 'no-store');
    const start = performance.now();
    res.on('finish', () => {
      const route = (req as { route?: { path?: unknown } }).route?.path;
      metrics.observe(req.method, typeof route === 'string' ? route : 'sem-rota', res.statusCode, (performance.now() - start) / 1000);
    });
    res.on('finish', () => log.info({
      // Caminho sem query string: pode conter busca por nome ou telefone.
      requestId: req.requestId, method: req.method, path: req.originalUrl.split('?')[0], status: res.statusCode, ms: Math.round(performance.now() - start),
    }, 'http'));
    next();
  });
  app.use(cookieParser());
  // Webhook: bytes originais, porque a assinatura cobre o corpo exato.
  app.useBodyParser('raw', { limit: '3mb', type: (req) => ((req as ClubRequest).originalUrl).startsWith('/v1/webhooks/') });
  app.useBodyParser('json', { limit: '100kb' });
  app.enableCors({ origin: [env.ADMIN_URL, env.CARD_URL], credentials: true, allowedHeaders: ['Content-Type', 'Idempotency-Key'], exposedHeaders: ['X-Request-Id'], maxAge: 600 });
  app.setGlobalPrefix('v1');
  app.useGlobalFilters(new ErrorFilter(log));
  app.enableShutdownHooks();

  const document = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('Adapter Club API').setVersion('1').addCookieAuth('club_staff').addCookieAuth('club_customer', undefined, 'club_customer').addBearerAuth().build());
  // Só no computador de quem desenvolve: staging também fica na internet.
  if (env.APP_ENV === 'development' || env.APP_ENV === 'test') SwaggerModule.setup('v1/docs', app, document);
  return { app, log, document };
}
