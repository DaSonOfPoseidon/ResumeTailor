import type { AwaitingUserReason } from '@resumetailor/shared';
import { Logger } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  fromDrizzle,
  type Job,
  type JobWithMetadata,
  type PgBoss,
  type SendOptions,
} from 'pg-boss';
import { z } from 'zod';
import type { Db, Tx } from '../db/client.js';
import { jobStep, workflowRun } from '../db/schema/workflow.js';
import { storableJson, storableText } from '../db/storable.js';
import { AwaitingUserError, PermanentTaskError } from '../llm/errors.js';
import { markPossiblyBilled } from '../llm/run-task.js';
import { QUEUES } from './boss.js';
import type { StepContext, StepDefinition, WorkflowRegistry } from './step-registry.js';

// An advance job runs step `idx` of a run. Carrying the index lets a duplicate job (a retry of a job
// whose step was already saved) see that its step is done and do nothing.
const AdvanceData = z.object({ runId: z.uuid(), idx: z.number().int().min(0) });
type AdvanceData = z.infer<typeof AdvanceData>;

// The run states in which the engine may still move a run
const LIVE_RUN = ['queued', 'running'] as const;

// How often a worker refreshes its heartbeat, in seconds. The heartbeat is also how a cancelled job
// finds out that its signal must fire, so a short interval limits the model calls running on after
// a cancel. pg-boss's default is half the queue's heartbeatSeconds (30s).
const HEARTBEAT_REFRESH_SECONDS = 10;

const logger = new Logger('WorkflowService');

export type WorkflowServiceOptions = {
  // Per-job overrides of the queue's heartbeat, expiry and retries, and the worker's timers. For tests.
  heartbeatSeconds?: number;
  expireInSeconds?: number;
  retryLimit?: number;
  retryDelay?: number;
  heartbeatRefreshSeconds?: number;
  pollingIntervalSeconds?: number;
  // Called when a step's worker is gone and the step is picked up again or given up on; defaults to
  // marking its ai_call rows
  markPossiblyBilled?: (stepId: string) => Promise<void>;
};

// A step's failure message as pg-boss stored it in a failed job's output
function failureMessage(output: unknown): string {
  const record = (value: unknown): Record<string, unknown> =>
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const { message, value } = record(output);
  const text = typeof message === 'string' ? message : record(value).message;
  return typeof text === 'string' ? text : 'the job failed';
}

// What went wrong, without the statement and values that drizzle puts in its message
function describeDatabaseError(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  const { code, constraint } = cause as { code?: unknown; constraint?: unknown };
  if (typeof code === 'string') {
    return `Postgres error ${code}${typeof constraint === 'string' ? ` (${constraint})` : ''}`;
  }
  return cause instanceof Error ? cause.name : 'unknown error';
}

// The step while it still belongs to this claim
const heldBy = (stepId: string, attempt: number) =>
  and(eq(jobStep.id, stepId), eq(jobStep.status, 'running'), eq(jobStep.attempt, attempt));

// Durable multi-step runs. `workflow_run` and `job_step` hold the checkpoints; pg-boss runs one
// `workflow.advance` job per step. A step's result is saved in the same transaction that marks it
// done and enqueues the next job, so a retried or recovered job never saves a result twice.
export class WorkflowService {
  private readonly jobOptions: SendOptions;
  // The advance handlers running right now, so a shutdown can wait for their last writes
  private readonly inFlight = new Set<Promise<void>>();

  constructor(
    private readonly boss: PgBoss,
    private readonly db: Db,
    private readonly registry: WorkflowRegistry,
    private readonly options: WorkflowServiceOptions = {},
  ) {
    this.jobOptions = {
      ...(options.heartbeatSeconds !== undefined && { heartbeatSeconds: options.heartbeatSeconds }),
      ...(options.expireInSeconds !== undefined && { expireInSeconds: options.expireInSeconds }),
      ...(options.retryLimit !== undefined && { retryLimit: options.retryLimit }),
      ...(options.retryDelay !== undefined && { retryDelay: options.retryDelay }),
    };
  }

  // Starts the workers. The boss must already be started.
  async start(): Promise<void> {
    await this.boss.work<AdvanceData>(
      QUEUES.workflowAdvance,
      {
        heartbeatRefreshSeconds: this.options.heartbeatRefreshSeconds ?? HEARTBEAT_REFRESH_SECONDS,
        ...(this.options.pollingIntervalSeconds !== undefined && {
          pollingIntervalSeconds: this.options.pollingIntervalSeconds,
        }),
      },
      async ([job]) => {
        if (job) {
          const running = this.advance(job);
          this.inFlight.add(running);
          try {
            await running;
          } finally {
            this.inFlight.delete(running);
          }
        }
      },
    );
    // a job that used up its retries (or whose worker kept dying) lands in the dead letter queue
    await this.boss.work<
      AdvanceData,
      void,
      { includeMetadata: true; pollingIntervalSeconds?: number }
    >(
      QUEUES.workflowFailed,
      {
        includeMetadata: true,
        ...(this.options.pollingIntervalSeconds !== undefined && {
          pollingIntervalSeconds: this.options.pollingIntervalSeconds,
        }),
      },
      async ([job]) => {
        if (job) {
          await this.failExhausted(job);
        }
      },
    );
  }

  // Waits for the handlers that are still running (pg-boss's own stop gives up on a handler that
  // ignores its signal), for at most `timeoutMs`. Call it after the boss stopped and before the pool
  // closes, so a handler's last write (closing its ai_call, saving its step) still has a connection.
  async drain(timeoutMs: number): Promise<void> {
    if (this.inFlight.size === 0) {
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
    });
    try {
      await Promise.race([Promise.allSettled([...this.inFlight]), limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  // With `outer`, the run starts only if that transaction commits. `parts` are what a repeated step of the
  // workflow is run for.
  async startRun(
    kind: string,
    subjectId: string | null,
    outer?: Tx,
    parts: readonly string[] = [],
  ): Promise<string> {
    const names = this.registry.stepNames(kind, parts);
    return (outer ?? this.db).transaction(async (tx) => {
      const [run] = await tx
        .insert(workflowRun)
        .values({ kind, subjectId, status: 'queued' })
        .returning({ id: workflowRun.id });
      if (!run) {
        throw new Error('The workflow run was not saved');
      }
      await tx.insert(jobStep).values(
        names.map((name, idx) => ({
          workflowRunId: run.id,
          idx,
          name,
          status: 'pending' as const,
        })),
      );
      await this.enqueue(tx, run.id, 0);
      return run.id;
    });
  }

  async cancelRun(runId: string): Promise<void> {
    const bossJobIds = await this.db.transaction(async (tx) => {
      const cancelled = await tx
        .update(workflowRun)
        .set({ status: 'cancelled', awaiting: null, updatedAt: sql`now()` })
        .where(
          and(
            eq(workflowRun.id, runId),
            inArray(workflowRun.status, ['queued', 'running', 'awaiting_user']),
          ),
        )
        .returning({ id: workflowRun.id });
      if (cancelled.length === 0) {
        return [];
      }
      const steps = await tx
        .update(jobStep)
        .set({ status: 'cancelled', finishedAt: sql`now()` })
        .where(
          and(
            eq(jobStep.workflowRunId, runId),
            inArray(jobStep.status, ['pending', 'running', 'awaiting_user']),
          ),
        )
        .returning({ id: jobStep.id, bossJobId: jobStep.bossJobId });
      // Nothing runs a cancelled step again, so if its worker died this is the last chance to close its
      // call. A live worker's call is about to be aborted, which costs the same: its reservation.
      for (const step of steps) {
        await markPossiblyBilled(tx, step.id);
      }
      return steps.flatMap((step) => (step.bossJobId ? [step.bossJobId] : []));
    });
    // Cancelling the active job ends its claim, which fires job.signal in the handler. A job still
    // waiting in the queue is not known here: it finds the run cancelled and does nothing.
    if (bossJobIds.length > 0) {
      await this.boss.cancel(QUEUES.workflowAdvance, bossJobIds);
    }
  }

  async resumeRun(runId: string, opts: { approveExternalRevisionId?: string } = {}): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [run] = await tx
        .update(workflowRun)
        .set({ status: 'queued', awaiting: null, updatedAt: sql`now()` })
        .where(and(eq(workflowRun.id, runId), eq(workflowRun.status, 'awaiting_user')))
        .returning({ id: workflowRun.id });
      if (!run) {
        return;
      }
      const [step] = await tx
        .update(jobStep)
        .set({
          status: 'pending',
          startedAt: null,
          finishedAt: null,
          error: null,
          ...(opts.approveExternalRevisionId !== undefined && {
            // added to the earlier approvals: a chain may hold several external models
            approvedExternalRevisionIds: sql`array_append(array_remove(${jobStep.approvedExternalRevisionIds}, ${opts.approveExternalRevisionId}::uuid), ${opts.approveExternalRevisionId}::uuid)`,
          }),
        })
        .where(and(eq(jobStep.workflowRunId, runId), eq(jobStep.status, 'awaiting_user')))
        .returning({ idx: jobStep.idx });
      if (!step) {
        throw new Error(`Run ${runId} is awaiting the user but has no parked step`);
      }
      await this.enqueue(tx, runId, step.idx);
    });
  }

  private async enqueue(tx: Tx, runId: string, idx: number): Promise<void> {
    const id = await this.boss.send(QUEUES.workflowAdvance, { runId, idx } satisfies AdvanceData, {
      ...this.jobOptions,
      db: fromDrizzle(tx, sql),
      singletonKey: `${runId}:${idx}`,
    });
    if (id === null) {
      throw new Error(`The advance job for run ${runId} step ${idx} was not enqueued`);
    }
  }

  private async advance(job: Job<AdvanceData>): Promise<void> {
    const { runId, idx } = AdvanceData.parse(job.data);
    const loaded = await this.load(runId, idx);
    if (!loaded) {
      return;
    }
    const { kind, subjectId, step, previous } = loaded;
    const found = this.registry.step(kind, idx, step.name);
    if (!found) {
      throw new Error(`Workflow "${kind}" no longer has step "${step.name}" at index ${idx}`);
    }
    const { definition, part } = found;

    // A step still `running` belongs to an earlier attempt. The same job coming back (pg-boss keeps a
    // job's id across retries) means that attempt ended. A different job holding it is only an
    // earlier attempt if pg-boss no longer has it active; an active one is still working on the step.
    if (
      step.status === 'running' &&
      step.bossJobId !== null &&
      step.bossJobId !== job.id &&
      (await this.isActive(step.bossJobId))
    ) {
      return;
    }
    const attempt = await this.claim(runId, step.id, job.id, step.status, step.bossJobId);
    if (attempt === null) {
      return;
    }
    // the earlier attempt may have sent a model call it never closed. Nothing of this attempt has
    // started yet, so every call still open on the step is the old one's.
    if (step.status === 'running' && step.startedAt !== null) {
      await this.closeOpenCalls(step.id);
    }

    const ctx: StepContext = {
      runId,
      subjectId,
      stepId: step.id,
      stepIdx: idx,
      part,
      signal: job.signal,
      previous,
      approvedExternalRevisionIds: step.approvedExternalRevisionIds,
      db: this.db,
    };
    let output: unknown;
    try {
      output = await definition.handler(ctx);
    } catch (error) {
      if (error instanceof AwaitingUserError) {
        await this.park(runId, step.id, attempt, error.reason);
      } else if (job.signal.aborted) {
        // The job's claim ended: a shutdown, an expiry or a lost heartbeat (a user's cancel is the one
        // case that settles the step). Whatever the handler threw, including a "cancelled" error from the
        // call it aborted, it did not finish: fail the job so pg-boss retries it, leave the step runnable.
        if (!(await this.isCancelled(runId))) {
          logger.warn(`Step ${step.id} was stopped: ${String(error)}`);
          // eslint-disable-next-line preserve-caught-error -- pg-boss would store the cause too
          throw new Error('The job stopped before its step finished');
        }
      } else if (error instanceof PermanentTaskError) {
        await this.fail(runId, step.id, error.message, 'permanent', attempt);
      } else if (!(await this.isCancelled(runId))) {
        // Anything else: pg-boss retries the job, and the dead letter worker fails the run after the last.
        // pg-boss stores what is thrown as jsonb, so it gets only the message: a provider's error can carry
        // a reply with characters that the database refuses.
        logger.warn(
          `Step ${step.id} failed: ${error instanceof Error ? error.stack : String(error)}`,
        );
        // eslint-disable-next-line preserve-caught-error -- pg-boss would store the cause too
        throw new Error(storableText(error instanceof Error ? error.message : String(error)));
      }
      return;
    }
    try {
      await this.complete(
        ctx,
        definition,
        attempt,
        output === undefined ? null : storableJson(output),
      );
    } catch (error) {
      if (error instanceof PermanentTaskError) {
        await this.fail(runId, step.id, error.message, 'permanent', attempt);
        return;
      }
      // a database error quotes its statement and the values in it, which belong in no job or step row
      logger.warn(`Saving step ${step.id} failed: ${describeDatabaseError(error)}`);
      // eslint-disable-next-line preserve-caught-error -- pg-boss would store the cause too
      throw new Error(`The result of step "${step.name}" could not be saved`);
    }
  }

  // The run and its next undone step, if this job is the one that may run it
  private async load(runId: string, idx: number) {
    const [run] = await this.db.select().from(workflowRun).where(eq(workflowRun.id, runId));
    if (!run || !LIVE_RUN.some((status) => status === run.status)) {
      return null;
    }
    const steps = await this.db
      .select()
      .from(jobStep)
      .where(eq(jobStep.workflowRunId, runId))
      .orderBy(asc(jobStep.idx));
    const step = steps.find((candidate) => candidate.status !== 'done');
    // A duplicate job (its step is already saved) or a step that is parked, failed or cancelled
    if (!step || step.idx !== idx || (step.status !== 'pending' && step.status !== 'running')) {
      return null;
    }
    const previous = Object.fromEntries(
      steps.filter((done) => done.status === 'done').map((done) => [done.name, done.output]),
    );
    return { kind: run.kind, subjectId: run.subjectId, step, previous };
  }

  // Whether pg-boss still has the job running under some worker
  private async isActive(bossJobId: string): Promise<boolean> {
    const [other] = await this.boss.findJobs(QUEUES.workflowAdvance, { id: bossJobId });
    return other?.state === 'active';
  }

  // Takes the step for `bossJobId`: a pending step, or a running one still held by the job that was
  // seen holding it (so two jobs recovering the same step cannot both win). Returns the number of this
  // claim, or null when the step was not taken.
  private async claim(
    runId: string,
    stepId: string,
    bossJobId: string,
    seenStatus: string,
    seenBossJobId: string | null,
  ): Promise<number | null> {
    return this.db.transaction(async (tx) => {
      const run = await tx
        .update(workflowRun)
        .set({ status: 'running', updatedAt: sql`now()` })
        .where(and(eq(workflowRun.id, runId), inArray(workflowRun.status, [...LIVE_RUN])))
        .returning({ id: workflowRun.id });
      if (run.length === 0) {
        return null;
      }
      const [step] = await tx
        .update(jobStep)
        .set({
          status: 'running',
          bossJobId,
          attempt: sql`${jobStep.attempt} + 1`,
          startedAt: sql`coalesce(${jobStep.startedAt}, now())`,
        })
        .where(
          and(
            eq(jobStep.id, stepId),
            seenStatus === 'running'
              ? and(
                  eq(jobStep.status, 'running'),
                  seenBossJobId === null
                    ? isNull(jobStep.bossJobId)
                    : eq(jobStep.bossJobId, seenBossJobId),
                )
              : eq(jobStep.status, 'pending'),
          ),
        )
        .returning({ attempt: jobStep.attempt });
      return step?.attempt ?? null;
    });
  }

  // Every transaction here locks the run before its steps: one that took them the other way round could
  // deadlock with a cancel
  private async lockRun(tx: Tx, runId: string): Promise<void> {
    await tx
      .select({ id: workflowRun.id })
      .from(workflowRun)
      .where(eq(workflowRun.id, runId))
      .for('update');
  }

  // Saves the output and moves on, in one transaction. The `status = 'running'` guard means that if
  // another attempt (or a cancel) already settled the step, nothing is saved and nothing is enqueued. The
  // same goes for a worker that lost the step to a later attempt, which may still be running.
  private async complete(
    ctx: StepContext,
    definition: StepDefinition,
    attempt: number,
    output: unknown,
  ): Promise<void> {
    const { runId, stepId, stepIdx: idx } = ctx;
    await this.db.transaction(async (tx) => {
      await this.lockRun(tx, runId);
      const saved = await tx
        .update(jobStep)
        .set({ status: 'done', output, error: null, finishedAt: sql`now()` })
        .where(heldBy(stepId, attempt))
        .returning({ id: jobStep.id });
      if (saved.length === 0) {
        return;
      }
      await definition.onDone?.(tx, output, ctx);
      const remaining = await tx
        .select({ id: jobStep.id })
        .from(jobStep)
        .where(and(eq(jobStep.workflowRunId, runId), sql`${jobStep.idx} > ${idx}`))
        .limit(1);
      if (remaining.length > 0) {
        await this.enqueue(tx, runId, idx + 1);
      } else {
        await tx
          .update(workflowRun)
          .set({ status: 'succeeded', updatedAt: sql`now()` })
          .where(and(eq(workflowRun.id, runId), inArray(workflowRun.status, [...LIVE_RUN])));
      }
    });
  }

  private async park(
    runId: string,
    stepId: string,
    attempt: number,
    reason: AwaitingUserReason,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.lockRun(tx, runId);
      const parked = await tx
        .update(jobStep)
        .set({ status: 'awaiting_user' })
        .where(heldBy(stepId, attempt))
        .returning({ id: jobStep.id });
      if (parked.length === 0) {
        return;
      }
      await tx
        .update(workflowRun)
        .set({ status: 'awaiting_user', awaiting: reason, updatedAt: sql`now()` })
        .where(and(eq(workflowRun.id, runId), inArray(workflowRun.status, [...LIVE_RUN])));
    });
  }

  private async fail(
    runId: string,
    stepId: string,
    message: string,
    kind: 'transient' | 'permanent',
    // the claim that failed; without it, the job as a whole gave up
    attempt?: number,
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.lockRun(tx, runId);
      const failed = await tx
        .update(jobStep)
        .set({
          status: 'failed',
          error: { message: storableText(message), kind },
          finishedAt: sql`now()`,
        })
        .where(
          attempt === undefined
            ? and(eq(jobStep.id, stepId), inArray(jobStep.status, ['pending', 'running']))
            : heldBy(stepId, attempt),
        )
        .returning({ id: jobStep.id });
      if (failed.length === 0) {
        return;
      }
      await tx
        .update(workflowRun)
        .set({ status: 'failed', updatedAt: sql`now()` })
        .where(and(eq(workflowRun.id, runId), inArray(workflowRun.status, [...LIVE_RUN])));
    });
  }

  // Marks the calls that a worker which is gone left open on the step
  private async closeOpenCalls(stepId: string): Promise<void> {
    await (this.options.markPossiblyBilled ?? ((id) => markPossiblyBilled(this.db, id)))(stepId);
  }

  private async isCancelled(runId: string): Promise<boolean> {
    const [run] = await this.db
      .select({ status: workflowRun.status })
      .from(workflowRun)
      .where(eq(workflowRun.id, runId));
    return run?.status === 'cancelled';
  }

  // The advance job for a step ran out of retries (the handler kept throwing, or its worker kept dying)
  private async failExhausted(job: JobWithMetadata<AdvanceData>): Promise<void> {
    const { runId, idx } = AdvanceData.parse(job.data);
    const [step] = await this.db
      .select({ id: jobStep.id })
      .from(jobStep)
      .where(and(eq(jobStep.workflowRunId, runId), eq(jobStep.idx, idx)));
    if (step) {
      await this.fail(runId, step.id, failureMessage(job.sourceOutput), 'transient');
      // the last attempt may have died during a model call, and no later one will close it
      await this.closeOpenCalls(step.id);
    }
  }
}
