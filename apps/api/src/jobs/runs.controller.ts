import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ResumeRunRequest, type RunResponse } from '@resumetailor/shared';
import { asc, eq } from 'drizzle-orm';
import { parseBody } from '../common/parse-body.js';
import type { Db } from '../db/client.js';
import { jobStep, workflowRun } from '../db/schema/workflow.js';
import { DB } from './tokens.js';
import { WorkflowService } from './workflow.service.js';

// Shows a workflow run and lets the user answer or cancel it. Behind the global AccessGuard.
@Controller('runs')
export class RunsController {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly workflows: WorkflowService,
  ) {}

  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string): Promise<RunResponse> {
    const [run] = await this.db.select().from(workflowRun).where(eq(workflowRun.id, id));
    if (!run) {
      throw new NotFoundException(`No run ${id}`);
    }
    const steps = await this.db
      .select({ name: jobStep.name, status: jobStep.status, error: jobStep.error })
      .from(jobStep)
      .where(eq(jobStep.workflowRunId, id))
      .orderBy(asc(jobStep.idx));
    return {
      id: run.id,
      kind: run.kind,
      subjectId: run.subjectId,
      status: run.status,
      awaiting: run.awaiting,
      steps: steps.map((step) => ({ ...step, error: step.error?.message ?? null })),
    };
  }

  // Runs the waiting step again. A step that waits for an external model goes on only with an approval of
  // exactly the model revision whose prompt the user was shown. A run parked before approvals named a
  // revision takes none: its step runs again and asks.
  @Post(':id/resume')
  @HttpCode(204)
  async resume(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown): Promise<void> {
    const { approveExternalRevisionId: approved } = parseBody(ResumeRunRequest, body ?? {});
    const { status, awaiting } = await this.get(id);
    if (status !== 'awaiting_user' || awaiting === null) {
      throw new ConflictException('This run is not waiting for you');
    }
    const asked =
      awaiting.kind === 'external_fallback_approval' ? awaiting.toModelConfigRevisionId : undefined;
    if (approved !== asked) {
      throw new ConflictException(
        asked === undefined
          ? 'This run is not waiting for the approval of a model'
          : 'This run is waiting for the approval of another model',
      );
    }
    await this.workflows.resumeRun(
      id,
      approved === undefined ? {} : { approveExternalRevisionId: approved },
    );
  }

  @Post(':id/cancel')
  @HttpCode(204)
  async cancel(@Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.get(id);
    await this.workflows.cancelRun(id);
  }
}
