import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module.js';
import { FactsController } from './facts.controller.js';
import { FactService } from './facts.service.js';

@Module({
  imports: [JobsModule],
  controllers: [FactsController],
  providers: [FactService],
  exports: [FactService],
})
export class FactsModule {}
