import { Module } from '@nestjs/common';
import { ENV, loadEnv } from '../config/env.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { LlmModule } from '../llm/llm.module.js';
import { BackupsController, SettingsController } from './settings.controller.js';
import { SettingsService } from './settings.service.js';

@Module({
  imports: [JobsModule, LlmModule],
  controllers: [SettingsController, BackupsController],
  providers: [{ provide: ENV, useFactory: () => loadEnv(process.env) }, SettingsService],
})
export class SettingsModule {}
