import { Module } from '@nestjs/common';
import { FactsModule } from '../facts/facts.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { LlmModule } from '../llm/llm.module.js';
import { DraftService } from './draft.service.js';
import { DraftsController } from './drafts.controller.js';
import { TailorService } from './tailor.workflow.js';

@Module({
  imports: [JobsModule, FactsModule, LlmModule],
  controllers: [DraftsController],
  providers: [DraftService, TailorService],
  exports: [DraftService],
})
export class DraftsModule {}
