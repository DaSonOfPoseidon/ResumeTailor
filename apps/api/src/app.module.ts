import { join } from 'node:path';
import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ServeStaticModule } from '@nestjs/serve-static';
import { ENV, loadEnv } from './config/env.js';
import { DoublesModule } from './doubles/doubles.module.js';
import { DraftsModule } from './drafts/drafts.module.js';
import { FactsModule } from './facts/facts.module.js';
import { HealthController } from './health/health.controller.js';
import { ImportModule } from './import/import.module.js';
import { JobsModule } from './jobs/jobs.module.js';
import { LlmModule } from './llm/llm.module.js';
import { SettingsModule } from './settings/settings.module.js';
import { PostingsModule } from './postings/postings.module.js';
import { RenderModule } from './render/render.module.js';
import { TruthModule } from './truth/truth.module.js';
import { VersionsModule } from './versions/versions.module.js';
import { AccessGuard, accessJwksProvider } from './security/access.guard.js';
import { CsrfMiddleware } from './security/csrf.middleware.js';

@Module({
  imports: [
    JobsModule,
    LlmModule,
    SettingsModule,
    FactsModule,
    ImportModule,
    DoublesModule,
    PostingsModule,
    DraftsModule,
    RenderModule,
    TruthModule,
    VersionsModule,
    ServeStaticModule.forRoot({
      // apps/web/dist/web/browser, relative to apps/api/{src,dist}
      rootPath: join(import.meta.dirname, '..', '..', 'web', 'dist', 'web', 'browser'),
      exclude: ['/api/{*path}'],
    }),
  ],
  controllers: [HealthController],
  providers: [
    { provide: ENV, useFactory: () => loadEnv(process.env) },
    accessJwksProvider,
    { provide: APP_GUARD, useClass: AccessGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // The global prefix puts this under /api
    consumer.apply(CsrfMiddleware).forRoutes('*splat');
  }
}
