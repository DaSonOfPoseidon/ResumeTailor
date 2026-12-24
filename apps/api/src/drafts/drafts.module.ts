import { Module } from '@nestjs/common';
import { FactsModule } from '../facts/facts.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { DraftService } from './draft.service.js';
import { DraftsController } from './drafts.controller.js';

@Module({
  imports: [JobsModule, FactsModule],
  controllers: [DraftsController],
  providers: [DraftService],
  exports: [DraftService],
})
export class DraftsModule {}
