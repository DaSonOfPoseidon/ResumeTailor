import { Module } from '@nestjs/common';
import { FactsModule } from '../facts/facts.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { LlmModule } from '../llm/llm.module.js';
import { RenderModule } from '../render/render.module.js';
import { DraftService } from './draft.service.js';
import { DraftsController } from './drafts.controller.js';
import { PreviewService } from './preview.service.js';
import { TailorService } from './tailor.workflow.js';

@Module({
  imports: [JobsModule, FactsModule, LlmModule, RenderModule],
  controllers: [DraftsController],
  providers: [DraftService, TailorService, PreviewService],
  exports: [DraftService],
})
export class DraftsModule {}
