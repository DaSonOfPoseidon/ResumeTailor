import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';

// Shared by main.ts and the e2e tests so both run the same setup
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix('api');
  app.use(cookieParser());
  // a pasted posting can be longer than the default of 100 kB
  (app as NestExpressApplication).useBodyParser('json', { limit: '1mb' });
}
