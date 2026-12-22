import { Module } from '@nestjs/common';
import { FactsModule } from '../facts/facts.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { LlmModule } from '../llm/llm.module.js';
import { ApplicationsController } from './applications.controller.js';
import { ApplicationsService } from './applications.service.js';

@Module({
  imports: [JobsModule, LlmModule, FactsModule],
  controllers: [ApplicationsController],
  providers: [ApplicationsService],
})
export class PostingsModule {}
