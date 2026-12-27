import { Module } from '@nestjs/common';
import { DraftsModule } from '../drafts/drafts.module.js';
import { FactsModule } from '../facts/facts.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { LlmModule } from '../llm/llm.module.js';
import { DoublesController } from './doubles.controller.js';
import { DoublesService } from './doubles.service.js';

@Module({
  imports: [JobsModule, FactsModule, LlmModule, DraftsModule],
  controllers: [DoublesController],
  providers: [DoublesService],
})
export class DoublesModule {}
