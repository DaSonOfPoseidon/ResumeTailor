import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { asc, eq, sql } from 'drizzle-orm';
import { Pool } from 'pg';
import type { PgBoss } from 'pg-boss';
import { ENV } from '../config/env.js';
import { createDb, type Db, type Tx } from '../db/client.js';
import { storedFile } from '../db/schema/files.js';
import { aiCall } from '../db/schema/llm.js';
import { modelBudget } from '../db/schema/models.js';
import { jobStep, workflowRun } from '../db/schema/workflow.js';
import { preflight } from '../llm/budget.js';
import { AwaitingUserError, PermanentTaskError } from '../llm/errors.js';
import { seedModel } from '../../test/support/llm.js';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { createBoss, QUEUES } from './boss.js';
import { JobsModule, JobsRuntime } from './jobs.module.js';
import { WorkflowRegistry, type StepContext } from './step-registry.js';
import { WorkflowService, type WorkflowServiceOptions } from './workflow.service.js';

const registry = new WorkflowRegistry();
const registerWorkflow = registry.register.bind(registry);

let testDb: TestDb;
let admin: Pool;

type Engine = { boss: PgBoss; db: Db; service: WorkflowService; stop(): Promise<void> };
const engines: Engine[] = [];

// Short heartbeats and supervision keep the recovery tests under a few seconds each
const FAST: WorkflowServiceOptions = {
  heartbeatSeconds: 10,
  heartbeatRefreshSeconds: 1,
  pollingIntervalSeconds: 0.5,
};

async function startEngine(options: WorkflowServiceOptions = FAST): Promise<Engine> {
  const boss = createBoss(testDb.urls.rt_app, {
    superviseIntervalSeconds: 1,
    monitorIntervalSeconds: 1,
  });
  boss.on('error', () => undefined);
  const { db, pool } = createDb(testDb.urls.rt_app);
  const service = new WorkflowService(boss, db, registry, options);
  await boss.start();
  await service.start();
  const engine: Engine = {
    boss,
    db,
    service,
    async stop() {
      await boss.stop({ graceful: false });
      await pool.end();
    },
  };
  engines.push(engine);
  return engine;
}

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  admin = new Pool({ connectionString: testDb.urls.superuser });
}, 240_000);

// Each test gets its own workers: a worker left over from an earlier test would pick up its jobs
afterEach(async () => {
  await Promise.allSettled(engines.splice(0).map((engine) => engine.stop()));
});

afterAll(async () => {
  await admin?.end();
  await testDb?.stop();
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function waitFor<T>(
  probe: () => Promise<T | undefined | false> | T | undefined | false,
  what: string,
  timeoutMs = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) {
      return value;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function runOf(db: Db, runId: string) {
  const [run] = await db.select().from(workflowRun).where(eq(workflowRun.id, runId));
  return run;
}

async function stepsOf(db: Db, runId: string) {
  return db
    .select()
    .from(jobStep)
    .where(eq(jobStep.workflowRunId, runId))
    .orderBy(asc(jobStep.idx));
}

async function waitForRun(db: Db, runId: string, status: string) {
  return waitFor(async () => {
    const run = await runOf(db, runId);
    return run?.status === status ? run : undefined;
  }, `run ${runId} to be ${status}`);
}

// One attempt row per pg-boss job, so retry_count shows how often a job was picked up again
async function bossJobs(runId: string) {
  const { rows } = await admin.query<{ state: string; retry_count: number }>(
    `SELECT state, retry_count FROM pgboss.job WHERE name = $1 AND data->>'runId' = $2`,
    [QUEUES.workflowAdvance, runId],
  );
  return rows;
}

let counter = 0;
const kind = () => `test.three.${(counter += 1)}`;

type Handler = (ctx: StepContext) => Promise<unknown>;

function register(handlers: { a?: Handler; b?: Handler; c?: Handler } = {}): string {
  const name = kind();
  const answer =
    (step: string): Handler =>
    async () =>
      `out-${step}`;
  registerWorkflow(name, [
    { name: 'a', handler: handlers.a ?? answer('a') },
    { name: 'b', handler: handlers.b ?? answer('b') },
    { name: 'c', handler: handlers.c ?? answer('c') },
  ]);
  return name;
}

describe('WorkflowService', { timeout: 60_000 }, () => {
  it('saves an output with characters that Postgres refuses, replaced', async () => {
    const name = register({ b: async () => ({ 'k\0': ['a\0b', { c: 'd\ud800' }], n: 1 }) });
    const { service, db } = await startEngine();
    const runId = await service.startRun(name, null);

    await waitForRun(db, runId, 'succeeded');
    const steps = await stepsOf(db, runId);
    expect(steps[1]?.output).toEqual({ 'k\ufffd': ['a\ufffdb', { c: 'd\ufffd' }], n: 1 });
  }, 60_000);

  it('runs steps in order and saves each output once', async () => {
    const order: string[] = [];
    const seen: Record<string, unknown>[] = [];
    const record =
      (step: string): Handler =>
      async (ctx) => {
        order.push(step);
        seen.push(ctx.previous);
        return { step };
      };
    const name = register({ a: record('a'), b: record('b'), c: record('c') });
    const { service, db } = await startEngine();

    const runId = await service.startRun(name, null);
    const run = await waitForRun(db, runId, 'succeeded');

    expect(run.kind).toBe(name);
    expect(order).toEqual(['a', 'b', 'c']);
    expect(seen[2]).toEqual({ a: { step: 'a' }, b: { step: 'b' } });
    const steps = await stepsOf(db, runId);
    expect(steps.map((step) => [step.name, step.status, step.output])).toEqual([
      ['a', 'done', { step: 'a' }],
      ['b', 'done', { step: 'b' }],
      ['c', 'done', { step: 'c' }],
    ]);
    expect(steps.every((step) => step.bossJobId && step.startedAt && step.finishedAt)).toBe(true);
  });

  it('runs a repeated step once for each part that the run was started with', async () => {
    const name = kind();
    registerWorkflow(name, [
      { name: 'each', repeated: true, handler: async (ctx) => `did ${ctx.part}` },
      { name: 'sum', handler: async (ctx) => ({ part: ctx.part, ...ctx.previous }) },
    ]);
    const { service, db } = await startEngine();

    const runId = await service.startRun(name, null, undefined, ['x', 'y']);
    await waitForRun(db, runId, 'succeeded');
    const none = await service.startRun(name, null);
    await waitForRun(db, none, 'succeeded');

    expect((await stepsOf(db, runId)).map((step) => [step.name, step.output])).toEqual([
      ['each:x', 'did x'],
      ['each:y', 'did y'],
      ['sum', { part: null, 'each:x': 'did x', 'each:y': 'did y' }],
    ]);
    expect((await stepsOf(db, none)).map((step) => [step.name, step.output])).toEqual([
      ['sum', { part: null }],
    ]);
  });

  it('does not re-run a done step after a crash and a restart', async () => {
    const calls = { a: 0, b: 0 };
    const entered = deferred<void>();
    const crash = deferred<void>();
    const name = register({
      a: async () => {
        calls.a += 1;
        return 'out-a';
      },
      b: async () => {
        calls.b += 1;
        if (calls.b === 1) {
          entered.resolve();
          await crash.promise;
          throw new Error('crash');
        }
        return 'out-b';
      },
    });
    const first = await startEngine();
    const runId = await first.service.startRun(name, null);
    await entered.promise;

    // the first worker goes down gracefully while step b throws: pg-boss keeps the job for a retry
    const stopping = first.boss.stop({ graceful: true, timeout: 20_000 });
    crash.resolve();
    await stopping.catch(() => undefined);

    const second = await startEngine();
    await waitForRun(second.db, runId, 'succeeded');

    expect(calls).toEqual({ a: 1, b: 2 });
    const steps = await stepsOf(second.db, runId);
    expect(steps.map((step) => step.output)).toEqual(['out-a', 'out-b', 'out-c']);
  }, 60_000);

  it('does not run a step again for a duplicate advance of a finished step', async () => {
    const calls = { a: 0, b: 0 };
    const release = deferred<void>();
    const entered = deferred<void>();
    const name = register({
      a: async () => {
        calls.a += 1;
        return 'out-a';
      },
      b: async () => {
        calls.b += 1;
        entered.resolve();
        await release.promise;
        return 'out-b';
      },
    });
    const { service, boss, db } = await startEngine();
    const runId = await service.startRun(name, null);
    await entered.promise;

    // what pg-boss does when a worker died after saving step a but before completing its job
    await boss.send(QUEUES.workflowAdvance, { runId, idx: 0 });
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    release.resolve();
    await waitForRun(db, runId, 'succeeded');

    expect(calls).toEqual({ a: 1, b: 1 });
  }, 60_000);

  it('recovers a job whose worker died (heartbeat) and saves exactly one result', async () => {
    const markPossiblyBilled = vi.fn(async () => undefined);
    const calls = { b: 0 };
    const hung = deferred<void>();
    const name = register({
      b: async () => {
        calls.b += 1;
        if (calls.b === 1) {
          // a dead worker never answers: ignore the abort signal and never return
          hung.resolve();
          await new Promise(() => undefined);
        }
        return 'out-b';
      },
    });
    const first = await startEngine({ ...FAST, markPossiblyBilled });
    const runId = await first.service.startRun(name, null);
    await hung.promise;
    await first.boss.stop({ graceful: false });

    const second = await startEngine({ ...FAST, markPossiblyBilled });
    await waitForRun(second.db, runId, 'succeeded');

    expect(calls.b).toBe(2);
    const steps = await stepsOf(second.db, runId);
    expect(steps.map((step) => step.output)).toEqual(['out-a', 'out-b', 'out-c']);
    expect(markPossiblyBilled).toHaveBeenCalledTimes(1);
    expect(markPossiblyBilled).toHaveBeenCalledWith(steps[1]?.id);
    const jobs = await bossJobs(runId);
    expect(jobs.some((job) => job.retry_count >= 1)).toBe(true);
  }, 90_000);

  it('retries a job whose claim was lost without a cancel, and does not fail the run', async () => {
    const calls = { b: 0 };
    const entered = deferred<void>();
    const name = register({
      b: async (ctx) => {
        calls.b += 1;
        if (calls.b === 1) {
          entered.resolve();
          // what run-task throws when the signal fires mid-call
          await new Promise<never>((_resolve, reject) =>
            ctx.signal.addEventListener('abort', () =>
              reject(new PermanentTaskError('The call was cancelled')),
            ),
          );
        }
        return 'out-b';
      },
    });
    const { service, boss, db } = await startEngine({ ...FAST, retryLimit: 2, retryDelay: 1 });
    const runId = await service.startRun(name, null);
    await entered.promise;

    // the job stops being this worker's (a shutdown, an expiry or a lost heartbeat): its signal fires
    const [, stepB] = await stepsOf(db, runId);
    await boss.fail(QUEUES.workflowAdvance, stepB!.bossJobId!);

    await waitForRun(db, runId, 'succeeded');
    expect(calls.b).toBe(2);
    const steps = await stepsOf(db, runId);
    expect(steps.map((step) => [step.status, step.output])).toEqual([
      ['done', 'out-a'],
      ['done', 'out-b'],
      ['done', 'out-c'],
    ]);
  }, 90_000);

  it.each([
    ['returns', async () => 'late'],
    [
      'asks for the user',
      async () => {
        throw new AwaitingUserError({ kind: 'permanent_error', message: 'late' });
      },
    ],
  ])(
    'a superseded worker that still %s changes nothing',
    async (_name, late) => {
      const calls = { b: 0 };
      const entered = [deferred<void>(), deferred<void>()];
      const release = [deferred<void>(), deferred<void>()];
      const name = register({
        b: async () => {
          const call = calls.b;
          calls.b += 1;
          entered[call]!.resolve();
          // the first one ignores its abort signal
          await release[call]!.promise;
          return call === 0 ? late() : 'out-b';
        },
      });
      const options = { ...FAST, retryLimit: 2, retryDelay: 1 };
      const { service, boss, db } = await startEngine(options);
      await startEngine(options);
      const runId = await service.startRun(name, null);
      await entered[0]!.promise;
      const [, stepB] = await stepsOf(db, runId);
      await boss.fail(QUEUES.workflowAdvance, stepB!.bossJobId!);
      await entered[1]!.promise;

      release[0]!.resolve();
      await new Promise((resolve) => setTimeout(resolve, 1_500));

      expect((await runOf(db, runId))?.status).toBe('running');
      expect((await stepsOf(db, runId))[1]).toMatchObject({ status: 'running', output: null });
      release[1]!.resolve();
      await waitForRun(db, runId, 'succeeded');
      expect((await stepsOf(db, runId))[1]?.output).toBe('out-b');
    },
    60_000,
  );

  it('does not take over a step that another live job is running', async () => {
    const markPossiblyBilled = vi.fn(async () => undefined);
    const calls = { b: 0 };
    const entered = deferred<void>();
    const release = deferred<void>();
    const name = register({
      b: async () => {
        calls.b += 1;
        entered.resolve();
        await release.promise;
        return 'out-b';
      },
    });
    const first = await startEngine({ ...FAST, markPossiblyBilled });
    await startEngine({ ...FAST, markPossiblyBilled });
    const runId = await first.service.startRun(name, null);
    await entered.promise;

    // a second advance job for the step that is running right now, picked up by the idle worker
    await first.boss.send(QUEUES.workflowAdvance, { runId, idx: 1 });
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(calls.b).toBe(1);
    expect(markPossiblyBilled).not.toHaveBeenCalled();

    release.resolve();
    await waitForRun(first.db, runId, 'succeeded');
    expect(calls.b).toBe(1);
  }, 60_000);

  it('drain waits for a running handler to save its step, up to its limit', async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const name = register({
      b: async () => {
        entered.resolve();
        await release.promise;
        return 'out-b';
      },
    });
    const { service, db } = await startEngine();
    const runId = await service.startRun(name, null);
    await entered.promise;

    // the limit passes while the handler is still running: drain gives up
    const started = Date.now();
    await service.drain(300);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect((await stepsOf(db, runId))[1]?.status).toBe('running');

    let drained = false;
    const draining = service.drain(20_000).then(() => {
      drained = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(drained).toBe(false);
    release.resolve();
    await draining;
    // the handler's own write is in by the time drain returns
    expect((await stepsOf(db, runId))[1]).toMatchObject({ status: 'done', output: 'out-b' });
  }, 60_000);

  it('saves nothing when another attempt already saved the step', async () => {
    const release = deferred<void>();
    const entered = deferred<void>();
    const name = register({
      b: async (ctx) => {
        entered.resolve();
        await release.promise;
        return `late-${ctx.stepId}`;
      },
    });
    const { service, db } = await startEngine();
    const runId = await service.startRun(name, null);
    await entered.promise;

    // another attempt saved the step's result first
    const [stepB] = (await stepsOf(db, runId)).slice(1);
    await db
      .update(jobStep)
      .set({ status: 'done', output: 'first-result' })
      .where(eq(jobStep.id, stepB!.id));
    release.resolve();
    await new Promise((resolve) => setTimeout(resolve, 2_000));

    const [, savedB] = await stepsOf(db, runId);
    expect(savedB?.output).toBe('first-result');
  }, 60_000);

  it('cancelRun aborts the in-flight handler via ctx.signal', async () => {
    const entered = deferred<AbortSignal>();
    const aborted = deferred<void>();
    const name = register({
      b: async (ctx) => {
        ctx.signal.addEventListener('abort', () => aborted.resolve());
        entered.resolve(ctx.signal);
        await aborted.promise;
        throw new Error('aborted');
      },
    });
    const { service, db } = await startEngine();
    const runId = await service.startRun(name, null);
    const signal = await entered.promise;
    expect(signal.aborted).toBe(false);

    await service.cancelRun(runId);
    await aborted.promise;
    expect(signal.aborted).toBe(true);

    const run = await runOf(db, runId);
    expect(run?.status).toBe('cancelled');
    const steps = await stepsOf(db, runId);
    expect(steps.map((step) => step.status)).toEqual(['done', 'cancelled', 'cancelled']);
    // the aborted handler's error must not retry or fail the run
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect((await runOf(db, runId))?.status).toBe('cancelled');
    expect((await stepsOf(db, runId)).map((step) => step.status)).toEqual([
      'done',
      'cancelled',
      'cancelled',
    ]);
  }, 60_000);

  it('cancelRun on a queued run stops the first step from ever running', async () => {
    const a = vi.fn(async () => 'out-a');
    const name = register({ a });
    // no worker runs yet, so the advance job stays queued
    const boss = createBoss(testDb.urls.rt_app);
    boss.on('error', () => undefined);
    const { db, pool } = createDb(testDb.urls.rt_app);
    const idle = new WorkflowService(boss, db, registry, FAST);
    await boss.start();
    const runId = await idle.startRun(name, null);
    await idle.cancelRun(runId);
    await boss.stop({ graceful: false });
    await pool.end();

    const { db: db2 } = await startEngine();
    await new Promise((resolve) => setTimeout(resolve, 3_000));

    expect(a).not.toHaveBeenCalled();
    expect((await runOf(db2, runId))?.status).toBe('cancelled');
  }, 60_000);

  it('AwaitingUserError parks the run without pg-boss retries', async () => {
    const calls = { b: 0 };
    const reason = { kind: 'permanent_error', message: 'needs you' } as const;
    const name = register({
      b: async () => {
        calls.b += 1;
        throw new AwaitingUserError(reason);
      },
    });
    const { service, db } = await startEngine();
    const runId = await service.startRun(name, null);

    const run = await waitForRun(db, runId, 'awaiting_user');
    expect(run.awaiting).toEqual(reason);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(calls.b).toBe(1);
    const steps = await stepsOf(db, runId);
    expect(steps.map((step) => step.status)).toEqual(['done', 'awaiting_user', 'pending']);
    const jobs = await bossJobs(runId);
    expect(jobs.every((job) => job.retry_count === 0)).toBe(true);
  }, 60_000);

  it('resumeRun continues from the parked step', async () => {
    const [first, second] = [randomUUID(), randomUUID()];
    const seen: string[][] = [];
    const a = vi.fn(async () => 'out-a');
    const name = register({
      a,
      b: async (ctx) => {
        seen.push(ctx.approvedExternalRevisionIds);
        if (ctx.approvedExternalRevisionIds.length < 2) {
          throw new AwaitingUserError({ kind: 'permanent_error', message: 'approve me' });
        }
        return 'out-b';
      },
    });
    const { service, db } = await startEngine();
    const runId = await service.startRun(name, null);
    await waitForRun(db, runId, 'awaiting_user');

    await service.resumeRun(runId, { approveExternalRevisionId: first });
    await waitFor(() => seen.length === 2, 'the second attempt');
    await waitForRun(db, runId, 'awaiting_user');
    // approving the same model again adds nothing
    await service.resumeRun(runId, { approveExternalRevisionId: first });
    await waitFor(() => seen.length === 3, 'the third attempt');
    await waitForRun(db, runId, 'awaiting_user');
    // a second approval adds to the first instead of replacing it
    await service.resumeRun(runId, { approveExternalRevisionId: second });
    await waitForRun(db, runId, 'succeeded');

    expect(seen).toEqual([[], [first], [first], [first, second]]);
    expect(a).toHaveBeenCalledTimes(1);
    const run = await runOf(db, runId);
    expect(run?.awaiting).toBeNull();
    const steps = await stepsOf(db, runId);
    expect(steps.map((step) => step.output)).toEqual(['out-a', 'out-b', 'out-c']);
  }, 60_000);

  it('gives a parked step what it had the error keep, when it runs again', async () => {
    const kept: unknown[] = [];
    const reason = { kind: 'permanent_error', message: 'approve me' } as const;
    const name = register({
      b: async (ctx) => {
        kept.push(ctx.kept);
        if (kept.length === 1) {
          throw new AwaitingUserError(reason, { shown: ['one'] });
        }
        // a park that keeps nothing leaves what an earlier one kept
        if (kept.length === 2) {
          throw new AwaitingUserError(reason);
        }
        return 'out-b';
      },
    });
    const { service, db } = await startEngine();
    const runId = await service.startRun(name, null);
    await waitForRun(db, runId, 'awaiting_user');

    await service.resumeRun(runId);
    await waitFor(() => kept.length === 2, 'the second attempt');
    await waitForRun(db, runId, 'awaiting_user');
    await service.resumeRun(runId);
    await waitForRun(db, runId, 'succeeded');

    expect(kept).toEqual([null, { shown: ['one'] }, { shown: ['one'] }]);
    const steps = await stepsOf(db, runId);
    expect(steps.map((step) => step.output)).toEqual(['out-a', 'out-b', 'out-c']);
  }, 60_000);

  it('resumeRun does nothing unless the run is awaiting the user', async () => {
    const name = register();
    const { service, db } = await startEngine();
    const runId = await service.startRun(name, null);
    await waitForRun(db, runId, 'succeeded');

    await service.resumeRun(runId, { approveExternalRevisionId: randomUUID() });

    expect((await runOf(db, runId))?.status).toBe('succeeded');
    const steps = await stepsOf(db, runId);
    expect(steps.every((step) => step.approvedExternalRevisionIds.length === 0)).toBe(true);
  });

  it('PermanentTaskError fails the step and the run without retries', async () => {
    const calls = { b: 0 };
    const name = register({
      b: async () => {
        calls.b += 1;
        throw new PermanentTaskError('bad \0key');
      },
    });
    const { service, db } = await startEngine();
    const runId = await service.startRun(name, null);

    await waitForRun(db, runId, 'failed');
    const steps = await stepsOf(db, runId);
    expect(steps.map((step) => step.status)).toEqual(['done', 'failed', 'pending']);
    expect(steps[1]?.error).toEqual({ message: 'bad \ufffdkey', kind: 'permanent' });
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    expect(calls.b).toBe(1);
  }, 60_000);

  it('marks the step and run failed once pg-boss has used up its retries', async () => {
    const calls = { b: 0 };
    const name = register({
      b: async () => {
        calls.b += 1;
        // a provider's reply can hold characters that Postgres refuses
        throw Object.assign(new Error('model \0unreachable'), { body: '\0' });
      },
    });
    // one retry, soon: the queue's production spacing (retryDelay 5 with backoff) would take minutes
    const { service, db } = await startEngine({ ...FAST, retryLimit: 1, retryDelay: 1 });
    const runId = await service.startRun(name, null);

    await waitForRun(db, runId, 'failed');
    // the first attempt plus its one retry
    expect(calls.b).toBe(2);
    const steps = await stepsOf(db, runId);
    expect(steps.map((step) => step.status)).toEqual(['done', 'failed', 'pending']);
    expect(steps[1]?.error).toMatchObject({ kind: 'transient' });
    expect(steps[1]?.error?.message).toContain('model \ufffdunreachable');
  }, 90_000);

  it('logs and keeps no values of a query that failed in a step', async () => {
    const warnings = vi.spyOn(Logger.prototype, 'warn');
    const name = register({
      b: async ({ db }) => {
        await db.execute(sql`SELECT ${'secret line'}::int`);
      },
    });
    const { service, db } = await startEngine({ ...FAST, retryLimit: 0 });
    const runId = await service.startRun(name, null);

    await waitForRun(db, runId, 'failed');
    const [, step] = await stepsOf(db, runId);
    const logged = JSON.stringify(warnings.mock.calls);
    warnings.mockRestore();
    expect(logged).toContain(
      `Step ${step!.id} failed: Error: A query failed: Postgres error 22P02`,
    );
    expect(logged).not.toContain('secret line');
    expect(step?.error?.message).toBe('A query failed: Postgres error 22P02');
  }, 90_000);

  it('settles a call left open by the last attempt, and one left open when the run is cancelled', async () => {
    const { db, pool } = createDb(testDb.urls.rt_app);
    try {
      const { revision, configId } = await seedModel(db, `workflow_calls_${randomUUID()}`);
      // what a worker that died mid-call leaves behind: a started call and its reservation
      const leaveOpen = async (stepId: string) => {
        const { budgetId, estimate } = await preflight(db, revision, 'hello');
        await db.insert(aiCall).values({
          jobStepId: stepId,
          taskName: 'workflow_calls',
          modelConfigRevisionId: revision.id,
          attempt: 1,
          outcome: 'started',
          budgetId,
          reservedMicros: estimate,
        });
        return estimate;
      };
      const outcomes = async (stepId: string) =>
        (await db.select().from(aiCall).where(eq(aiCall.jobStepId, stepId))).map((r) => r.outcome);
      let spent = 0n;
      const failing = register({
        b: async (ctx) => {
          spent += await leaveOpen(ctx.stepId);
          throw new Error('worker lost');
        },
      });
      const entered = deferred<void>();
      const hanging = register({
        b: async (ctx) => {
          spent += await leaveOpen(ctx.stepId);
          entered.resolve();
          await new Promise((resolve) => ctx.signal.addEventListener('abort', resolve));
          throw new Error('aborted');
        },
      });
      const { service } = await startEngine({ ...FAST, retryLimit: 0 });

      const failedRun = await service.startRun(failing, null);
      await waitForRun(db, failedRun, 'failed');
      const failedStep = (await stepsOf(db, failedRun))[1]!;
      await waitFor(
        async () => (await outcomes(failedStep.id))[0] === 'possibly_billed',
        'the call of the failed run to be settled',
        5_000,
      );

      const cancelledRun = await service.startRun(hanging, null);
      await entered.promise;
      await service.cancelRun(cancelledRun);
      const cancelledStep = (await stepsOf(db, cancelledRun))[1]!;
      expect(await outcomes(cancelledStep.id)).toEqual(['possibly_billed']);

      const [budget] = await db
        .select()
        .from(modelBudget)
        .where(eq(modelBudget.modelConfigId, configId));
      expect(budget).toMatchObject({ reservedMicros: 0n, spentMicros: spent });
    } finally {
      await pool.end();
    }
  }, 60_000);

  // a cancel locks the run and then its steps; the other order here could deadlock with it
  it.each([
    ['its result is saved', 'succeeded', async () => 'out'],
    [
      'it is parked',
      'awaiting_user',
      async () => {
        throw new AwaitingUserError({ kind: 'permanent_error', message: 'x' });
      },
    ],
    [
      'it fails',
      'failed',
      async () => {
        throw new PermanentTaskError('x');
      },
    ],
  ])('a step waits for its run before it locks itself when %s', async (_name, status, end) => {
    const entered = deferred<void>();
    const go = deferred<void>();
    const kind = `workflow.locks.${randomUUID()}`;
    registerWorkflow(kind, [
      {
        name: 'only',
        handler: async () => {
          entered.resolve();
          await go.promise;
          return end();
        },
      },
    ]);
    const { service, db } = await startEngine();
    const runId = await service.startRun(kind, null);
    await entered.promise;
    const other = await admin.connect();
    try {
      await other.query('BEGIN');
      await other.query('SELECT 1 FROM workflow_run WHERE id = $1 FOR UPDATE', [runId]);
      go.resolve();
      await waitFor(async () => {
        const { rows } = await admin.query(
          "SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%workflow_run%'",
        );
        return rows.length > 0;
      }, 'the step to wait for the run');
      // fails at once if the waiting transaction holds the step
      await other.query('SELECT 1 FROM job_step WHERE workflow_run_id = $1 FOR UPDATE NOWAIT', [
        runId,
      ]);
      await other.query('COMMIT');
    } finally {
      other.release(true);
    }
    await waitForRun(db, runId, status);
  });

  it('startRun rolls back the job if the transaction fails', async () => {
    const name = register();
    const { service, boss } = await startEngine();
    const realSend = boss.send.bind(boss) as (...args: unknown[]) => Promise<string | null>;
    let jobId: string | null = null;
    const spy = vi.spyOn(boss, 'send').mockImplementationOnce(async (...args: unknown[]) => {
      jobId = await realSend(...args);
      throw new Error('boom after send');
    });

    await expect(service.startRun(name, null)).rejects.toThrow('boom after send');
    spy.mockRestore();

    expect(jobId).toBeTruthy();
    const job = await admin.query(`SELECT 1 FROM pgboss.job WHERE id = $1`, [jobId]);
    expect(job.rowCount).toBe(0);
    const run = await admin.query(`SELECT 1 FROM workflow_run WHERE kind = $1`, [name]);
    expect(run.rowCount).toBe(0);
  });

  it('startRun rejects an unregistered workflow without writing anything', async () => {
    const { service, db } = await startEngine();
    const before = (await db.select({ id: workflowRun.id }).from(workflowRun)).length;

    await expect(service.startRun('not.registered', null)).rejects.toThrow(/not registered/);

    expect((await db.select({ id: workflowRun.id }).from(workflowRun)).length).toBe(before);
  });
});

describe('JobsRuntime shutdown', () => {
  it('stops pg-boss, then waits for running handlers, then closes the pool', async () => {
    const order: string[] = [];
    const boss = { stop: async () => void order.push('boss.stop') } as unknown as PgBoss;
    const pg = { pool: { end: async () => void order.push('pool.end') } } as never;
    const workflows = {
      drain: async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        order.push('drain');
      },
    } as unknown as WorkflowService;

    await new JobsRuntime(boss, pg, workflows).onApplicationShutdown();

    expect(order).toEqual(['boss.stop', 'drain', 'pool.end']);
  });
});

describe('JobsModule', () => {
  it('starts the worker with the app and runs a workflow', async () => {
    const name = register();
    const moduleRef = await Test.createTestingModule({ imports: [JobsModule] })
      .overrideProvider(ENV)
      .useValue({ DATABASE_URL: testDb.urls.rt_app })
      .overrideProvider(WorkflowRegistry)
      .useValue(registry)
      .compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    try {
      const service = app.get(WorkflowService);
      const runId = await service.startRun(name, null);
      const { db, pool } = createDb(testDb.urls.rt_app);
      try {
        await waitForRun(db, runId, 'succeeded');
      } finally {
        await pool.end();
      }
    } finally {
      await app.close();
    }
  }, 60_000);
});

describe('onDone', () => {
  const OnDoneError = 'the rows were refused';
  const files = (db: Db) =>
    db.select({ sha256: storedFile.sha256 }).from(storedFile).where(eq(storedFile.mime, 'on-done'));
  const save = (tx: Tx, runId: string) =>
    tx.insert(storedFile).values({
      kind: 'import_source',
      mime: 'on-done',
      bytes: Buffer.from('x'),
      sha256: runId,
      size: 1,
    });

  it('saves its rows with the step, once, also when the first try fails', async () => {
    let tries = 0;
    let handled = 0;
    registerWorkflow('on-done-retry', [
      {
        name: 'only',
        handler: async () => {
          handled += 1;
          return { answer: 42 };
        },
        onDone: async (tx, output, ctx) => {
          expect(output).toEqual({ answer: 42 });
          await save(tx, ctx.runId);
          tries += 1;
          if (tries === 1) {
            const [step] = await admin
              .query<{ status: string }>('SELECT status FROM job_step WHERE id = $1', [ctx.stepId])
              .then(({ rows }) => rows);
            expect(step?.status).toBe('running');
            throw new Error(OnDoneError);
          }
        },
      },
      { name: 'next', handler: async (ctx) => ctx.previous },
    ]);
    const { db, service } = await startEngine({ ...FAST, retryLimit: 2, retryDelay: 1 });
    const runId = await service.startRun('on-done-retry', null);
    await waitFor(async () => (await runOf(db, runId))?.status === 'succeeded', 'the run to end');

    expect([tries, handled]).toEqual([2, 2]);
    expect(await files(db)).toEqual([{ sha256: runId }]);
    expect((await stepsOf(db, runId))[1]?.output).toEqual({ only: { answer: 42 } });
  });

  it('leaves the step not done and no rows when it keeps failing, and hides the statement', async () => {
    registerWorkflow('on-done-fails', [
      {
        name: 'only',
        handler: async () => 'secret text',
        onDone: async (tx, _output, ctx) => {
          await save(tx, ctx.runId);
          await tx.execute(sql`SELECT 'secret text'::int`);
        },
      },
    ]);
    const { db, service } = await startEngine({ ...FAST, retryLimit: 0 });
    const runId = await service.startRun('on-done-fails', null);
    await waitFor(async () => (await runOf(db, runId))?.status === 'failed', 'the run to fail');

    const [step] = await stepsOf(db, runId);
    expect(step).toMatchObject({
      status: 'failed',
      output: null,
      error: { message: 'The result of step "only" could not be saved', kind: 'transient' },
    });
    expect((await files(db)).filter((file) => file.sha256 === runId)).toEqual([]);
  });

  it('fails the run at once when it throws a permanent error', async () => {
    registerWorkflow('on-done-permanent', [
      {
        name: 'only',
        handler: async () => 1,
        onDone: async () => {
          throw new PermanentTaskError('Nothing to save');
        },
      },
    ]);
    const { db, service } = await startEngine();
    const runId = await service.startRun('on-done-permanent', null);
    await waitFor(async () => (await runOf(db, runId))?.status === 'failed', 'the run to fail');
    expect((await stepsOf(db, runId))[0]?.error).toEqual({
      message: 'Nothing to save',
      kind: 'permanent',
    });
  });
});

it('starts a run inside the transaction it is given', async () => {
  registerWorkflow('in-transaction', [{ name: 'only', handler: async (ctx) => ctx.subjectId }]);
  const { db, service } = await startEngine();
  const subject = randomUUID();
  await expect(
    db.transaction(async (tx) => {
      await service.startRun('in-transaction', subject, tx);
      throw new Error('undo');
    }),
  ).rejects.toThrow('undo');
  expect(await db.select().from(workflowRun).where(eq(workflowRun.subjectId, subject))).toEqual([]);

  const runId = await db.transaction((tx) => service.startRun('in-transaction', subject, tx));
  await waitFor(async () => (await runOf(db, runId))?.status === 'succeeded', 'the run to end');
  expect((await stepsOf(db, runId))[0]?.output).toBe(subject);
});
