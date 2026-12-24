import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module.js';
import { RENDER_TOOLS, RenderService } from './render.service.js';
import { TemplateSync } from './template-sync.js';
import { renderTools } from './typst.js';

@Module({
  imports: [JobsModule],
  providers: [
    { provide: RENDER_TOOLS, useFactory: () => renderTools() },
    RenderService,
    TemplateSync,
  ],
  exports: [RenderService],
})
export class RenderModule {}
