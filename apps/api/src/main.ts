import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { loadEnv } from './config/env.js';
import { configureApp } from './configure-app.js';

async function bootstrap(): Promise<void> {
  const env = loadEnv(process.env);
  const app = await NestFactory.create(AppModule);
  configureApp(app);
  // SIGTERM/SIGINT run the modules' shutdown hooks (pg-boss stops, the pool closes)
  app.enableShutdownHooks();
  await app.listen(env.PORT);
}

void bootstrap();
