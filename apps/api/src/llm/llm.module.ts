import { Inject, Injectable, Module, type OnModuleInit } from '@nestjs/common';
import type { z } from 'zod';
import { ENV, loadEnv, type Env } from '../config/env.js';
import type { Db } from '../db/client.js';
import { DB, JobsModule } from '../jobs/jobs.module.js';
import { runTask, type RunTaskOptions, type RunTaskResult } from './run-task.js';
import { syncPromptVersions, type TaskDef } from './tasks.js';
import { connectionTestTask } from './tasks/connection-test.js';
import { findDetailsTask } from './tasks/find-details.js';
import { findDoublesTask } from './tasks/find-doubles.js';
import { fitAssessmentTask } from './tasks/fit-assessment.js';
import { importResumeTask } from './tasks/import-resume.js';
import { postingAnalysisTask } from './tasks/posting-analysis.js';
import { requirementSortingTask } from './tasks/requirement-sorting.js';
import { truthCheckTask } from './tasks/truth-check.js';
import { tailorEntryTask } from './tasks/tailor-entry.js';

// Every task the app can run. Each one is recorded in prompt_version when the app starts.
export const TASKS: readonly TaskDef<never>[] = [
  connectionTestTask,
  importResumeTask,
  postingAnalysisTask,
  requirementSortingTask,
  fitAssessmentTask,
  truthCheckTask,
  tailorEntryTask,
  findDetailsTask,
  findDoublesTask,
];

// The single way for the rest of the app to call a model
@Injectable()
export class LlmService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(DB) private readonly db: Db,
  ) {}

  run<I, O extends z.ZodTypeAny>(
    task: TaskDef<I, O>,
    input: I,
    opts: RunTaskOptions = {},
  ): Promise<RunTaskResult<O>> {
    return runTask({ db: this.db, env: this.env }, task, input, opts);
  }
}

// A prompt that changed without a version bump stops the app from starting. It is checked on module init,
// which Nest finishes for all modules before the bootstrap that starts the workflow workers.
@Injectable()
export class PromptVersionSync implements OnModuleInit {
  constructor(@Inject(DB) private readonly db: Db) {}

  async onModuleInit(): Promise<void> {
    await syncPromptVersions(this.db, TASKS);
  }
}

@Module({
  imports: [JobsModule],
  providers: [
    { provide: ENV, useFactory: () => loadEnv(process.env) },
    LlmService,
    PromptVersionSync,
  ],
  exports: [LlmService],
})
export class LlmModule {}
