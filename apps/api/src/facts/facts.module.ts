import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module.js';
import { LlmModule } from '../llm/llm.module.js';
import { FactsController } from './facts.controller.js';
import { FactService } from './facts.service.js';
import { GapsService } from './gaps.service.js';

@Module({
  imports: [JobsModule, LlmModule],
  controllers: [FactsController],
  providers: [FactService, GapsService],
  exports: [FactService],
})
export class FactsModule {}
