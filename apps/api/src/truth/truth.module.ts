import { Module } from '@nestjs/common';
import { DraftsModule } from '../drafts/drafts.module.js';
import { FactsModule } from '../facts/facts.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { LlmModule } from '../llm/llm.module.js';
import { TruthController } from './truth.controller.js';
import { TruthService } from './truth.service.js';

@Module({
  imports: [JobsModule, LlmModule, FactsModule, DraftsModule],
  controllers: [TruthController],
  providers: [TruthService],
  exports: [TruthService],
})
export class TruthModule {}
