import { Module } from '@nestjs/common';
import { DraftsModule } from '../drafts/drafts.module.js';
import { FactsModule } from '../facts/facts.module.js';
import { JobsModule } from '../jobs/jobs.module.js';
import { RenderModule } from '../render/render.module.js';
import { FinalizeService } from './finalize.service.js';
import { VersionService } from './version.service.js';
import { VersionsController } from './versions.controller.js';

@Module({
  imports: [JobsModule, FactsModule, DraftsModule, RenderModule],
  controllers: [VersionsController],
  providers: [FinalizeService, VersionService],
})
export class VersionsModule {}
