import 'reflect-metadata';
import { join } from 'node:path';
import { ClassSerializerInterceptor, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory, Reflector } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { DataSource } from 'typeorm';
import { AppModule } from './app.module';
import type { EnvConfig } from './config/app.config';
import { buildCorsOriginValidator } from './common/cors.helper';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { sanitizeRequestBodyError } from './common/middleware/sanitize-request-body-error.middleware';
import { uploadChunkBodyBoundary } from './common/middleware/upload-chunk-body-boundary.middleware';
import { LoggingInterceptor } from './common/interceptors/logging.interceptor';
import { createValidationPipe } from './common/pipes/validation.pipe';
import { initSentry } from './config/sentry';
import { RedisIoAdapter } from './websocket/redis-io.adapter';

async function bootstrap(): Promise<void> {
  // Optional API diagnostics use a minimal manual-only envelope. Automatic
  // integrations, sessions, breadcrumbs and performance telemetry are off.
  // ConfigService is not available yet; AppModule still validates the env.
  await initSentry({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? 'development',
    tracesSampleRate: Number.parseFloat(process.env.SENTRY_TRACES_SAMPLE_RATE ?? '0.1'),
    release: process.env.APP_VERSION,
  });

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
    // rawBody is required for Stripe webhook signature verification
    // (apps/api/src/modules/billing/billing.controller.ts). Without this
    // flag NestJS strips the raw buffer and we can only access the parsed
    // JSON, which breaks HMAC comparison.
    rawBody: true,
  });

  const config = app.get(ConfigService<EnvConfig, true>);
  const logger = new Logger('Bootstrap');

  const nodeEnv = config.get('NODE_ENV', { infer: true });
  const port = config.get('PORT', { infer: true });
  const apiPrefix = config.get('API_PREFIX', { infer: true });
  const corsOrigins = config.get('CORS_ORIGINS', { infer: true });
  const logLevel = config.get('LOG_LEVEL', { infer: true });
  const runMigrationsOnBoot = config.get('RUN_MIGRATIONS_ON_BOOT', { infer: true });
  const trustProxyHops = config.get('TRUST_PROXY_HOPS', { infer: true });

  // Direct ingress defaults to zero. A proxied deployment must set the exact
  // trusted hop count and make the API unreachable by a shorter/direct path.
  // Express resolves XFF from the trusted end; no raw CF/XFF fallback overrides
  // req.ip in request limiting, session/device context or admin audit identity.
  app.set('trust proxy', trustProxyHops);
  logger.log(`Express 'trust proxy' set to ${trustProxyHops} hop(s)`);

  const levelMap: Record<
    EnvConfig['LOG_LEVEL'],
    ('error' | 'warn' | 'log' | 'debug' | 'verbose')[]
  > = {
    error: ['error'],
    warn: ['error', 'warn'],
    log: ['error', 'warn', 'log'],
    debug: ['error', 'warn', 'log', 'debug'],
    verbose: ['error', 'warn', 'log', 'debug', 'verbose'],
  };
  app.useLogger(levelMap[logLevel]);

  // Optional pre-listen migration step. Gated by RUN_MIGRATIONS_ON_BOOT
  // so dev containers don't accidentally apply destructive schema
  // changes and so CI/test runners can keep migrations out of the
  // hot path. Failures rethrow — a broken DB must not serve traffic.
  if (runMigrationsOnBoot) {
    const dataSource = app.get(DataSource);
    try {
      logger.log('RUN_MIGRATIONS_ON_BOOT=true — applying pending migrations');
      // Use the configured per-migration transaction boundary. A single global
      // transaction cannot consume enum values introduced earlier in the chain.
      const applied = await dataSource.runMigrations();
      logger.log(
        `Applied ${applied.length} migration(s): ${applied.map((m) => m.name).join(', ') || '(none pending)'}`,
      );
    } catch (error: unknown) {
      const failure = new Error('Database migration failed before the API could listen');
      logger.error(failure.message, failure.stack);
      try {
        await app.close();
      } catch (_closeError: unknown) {
        logger.error(
          'API shutdown after migration failure failed',
          new Error('Sanitized migration shutdown failure').stack,
        );
      }
      // Driver messages/parameters from backfills may contain customer data.
      // Fail closed without rethrowing that raw error into the bootstrap handler.
      throw failure;
    }
  }

  app.use(
    helmet({
      contentSecurityPolicy: nodeEnv === 'production' ? undefined : false,
      crossOriginEmbedderPolicy: false,
    }),
  );

  app.use(uploadChunkBodyBoundary(apiPrefix));
  app.useBodyParser('json', { limit: '16mb' });
  app.useBodyParser('urlencoded', { limit: '16mb', extended: true });
  app.use(sanitizeRequestBodyError);

  app.useStaticAssets(join(process.cwd(), 'uploads'), {
    prefix: '/uploads/',
    fallthrough: true,
    index: false,
    // Thumbnails (design/composition/video-wall previews) are served from here
    // and loaded as <img> by the dashboard, which in production is a DIFFERENT
    // origin than the API. Helmet sets a restrictive default CORP that would
    // make the browser block the cross-origin image; relax it for these public
    // preview assets so the fast thumbnail tier displays directly.
    setHeaders: (res) => {
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    },
  });

  // Phase 6 hardening: route every Origin through the shared allowlist
  // validator so the REST app and WS gateways apply identical rules.
  // `corsOrigins` is already the parsed `string[]` (Zod transform); the
  // validator handles wildcard ('*'), single, and multi-origin shapes.
  app.enableCors({
    origin: buildCorsOriginValidator(corsOrigins),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // `X-Screen-Slug` is sent by the player on every REST call (config,
    // diagnostics, snapshot upload-url) so the server can bind the request to
    // the screen the kiosk URL claims to render. The player runs cross-origin
    // (play.* → api.*), so omitting it here fails the CORS preflight and
    // silently breaks player config + snapshot uploads (the screen-preview
    // pipeline). Keep this in sync with `SCREEN_SLUG_HEADER` in shared-types.
    //
    // `X-Site-Id` is the active-site selector the dashboard attaches to every
    // site-scoped request (mirrors `X-Org-Id`). The web app runs cross-origin
    // (app.* → api.*), so it MUST be allowlisted here or the CORS preflight
    // fails and every site-scoped read/write silently breaks. Keep in sync with
    // `SITE_HEADER` in shared-types.
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Org-Id', 'X-Site-Id', 'X-Screen-Slug'],
  });

  app.setGlobalPrefix(apiPrefix, { exclude: ['health'] });
  app.enableShutdownHooks();

  const wsAdapter = new RedisIoAdapter(app);
  await wsAdapter.connectToRedis();
  app.useWebSocketAdapter(wsAdapter);

  app.useGlobalPipes(createValidationPipe());
  // GlobalExceptionFilter captures 5xx into Sentry internally (see its
  // `captureException` call). A second filter would shadow this one —
  // NestJS filters don't chain; the first matching `@Catch()` wins.
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.useGlobalInterceptors(
    new LoggingInterceptor(),
    new ClassSerializerInterceptor(app.get(Reflector)),
  );

  const swaggerConfig = new DocumentBuilder()
    .setTitle('Vewport API')
    .setDescription('REST API for the Vewport digital signage platform')
    .setVersion('1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'bearer')
    .addApiKey({ type: 'apiKey', in: 'header', name: 'X-Org-Id' }, 'org')
    // P3 — the Agent API (`/v1/agent/*`) authenticates via an X-API-Key. An
    // external AI agent mints a scoped key and drives content creation through it.
    .addApiKey({ type: 'apiKey', in: 'header', name: 'X-API-Key' }, 'apiKey')
    .build();
  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('docs', app, document, {
    swaggerOptions: { persistAuthorization: true },
  });

  await app.listen(port);
  logger.log(`Vewport API listening on port ${port} (${nodeEnv})`);
  logger.log(`Swagger docs: http://localhost:${port}/docs`);
  logger.log(`Health check: http://localhost:${port}/health`);
}

bootstrap().catch((error: unknown) => {
  const err = error instanceof Error ? error : new Error(String(error));
  // eslint-disable-next-line no-console
  console.error('Failed to bootstrap Vewport API:', err);
  process.exit(1);
});
