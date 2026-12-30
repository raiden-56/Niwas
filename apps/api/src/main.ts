import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { config } from './config.js';
import { ALLOWED_MIME_TYPES } from './modules/files/files.module.js';

async function bootstrap() {
  const cfg = config();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });

  app.setGlobalPrefix('api/v1');
  app.disable('x-powered-by');
  // The web app proxies API calls from the same machine; trust its forwarded client address only.
  app.set('trust proxy', 'loopback');
  app.use(helmet());
  app.useBodyParser('json', { limit: '200kb' });
  // File uploads arrive as raw bytes on the signed upload URL.
  app.useBodyParser('raw', { type: ALLOWED_MIME_TYPES, limit: '10mb' });
  app.enableShutdownHooks();

  const host = process.env.HOST ?? '127.0.0.1';
  await app.listen(cfg.port, host);
  // The web app (and later a load balancer) keeps connections to this server open and reuses them.
  // Node closes an idle connection after 5 seconds by default; a request sent just as that happens
  // fails with a connection reset. Keeping idle connections longer than the proxy does avoids it.
  const server = app.getHttpServer();
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  new Logger('Bootstrap').log(`API listening on http://${host}:${cfg.port}/api/v1 (${cfg.nodeEnv}, role ${cfg.processRole})`);
}

bootstrap().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
