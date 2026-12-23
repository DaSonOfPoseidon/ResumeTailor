import { Logger } from '@nestjs/common';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { asc, eq, sql } from 'drizzle-orm';
import { Pool } from 'pg';

import { createDb, type Db } from '../db/client.js';
import { aiCall } from '../db/schema/llm.js';
import {
  modelBudget,
  modelConfig,
  modelConfigRevision,
  modelProvider,
  taskModel,
} from '../db/schema/models.js';
import { jobStep, workflowRun } from '../db/schema/workflow.js';
import { createBoss } from '../jobs/boss.js';
import { WorkflowRegistry } from '../jobs/step-registry.js';
import { WorkflowService } from '../jobs/workflow.service.js';
import { seedModel, textReply } from '../../test/support/llm.js';
import { testEnv } from '../../test/support/app.js';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { resolveChain } from './chain.js';
import { AwaitingUserError, MalformedOutputError, PermanentTaskError } from './errors.js';
import { runTask, type RunTaskDeps } from './run-task.js';
import { defineTask } from './tasks.js';
import { connectionTestTask } from './tasks/connection-test.js';

let testDb: TestDb;
let db: Db;
let pool: Pool;
let n = 0;

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  ({ db, pool } = createDb(testDb.urls.rt_app));
}, 240_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.stop();
});

const env = testEnv();
const VALID = '{"ok":true,"echo":"hi"}';

// A task of its own per test, so tests never share a task_model row or cache entries
function uniqueTask() {
  n += 1;
  return defineTask<{ echo: string }, typeof connectionTestTask.schema>({
    ...connectionTestTask,
    name: `chain_test_${n}`,
  });
}

function http(statusCode: number) {
  return new APICallError({
    message: `status ${statusCode}`,
    url: 'http://x',
    requestBodyValues: {},
    statusCode,
    isRetryable: statusCode >= 500,
  });
}

// A mock that fails with the given status on every call
function failing(statusCode: number) {
  return new MockLanguageModelV4({
    doGenerate: async () => {
      throw http(statusCode);
    },
  });
}

function working() {
  return new MockLanguageModelV4({ doGenerate: textReply(VALID) });
}

type Locality = 'local' | 'external';
type Seeded = { configId: string; revisionId: string; model: MockLanguageModelV4 };

// Seeds a chain: the first entry is the task's primary, the rest its fallbacks in order. Each entry has
// its own provider (local ones on localhost, external ones on the anthropic kind), config and mock model.
async function seedChain(
  taskName: string,
  entries: { locality: Locality; model: MockLanguageModelV4; retired?: boolean }[],
): Promise<{ seeded: Seeded[]; deps: RunTaskDeps }> {
  const seeded: Seeded[] = [];
  const [primary, ...fallbacks] = entries;
  // fallbacks are seeded under throwaway task names, then the primary last so its task_model row wins
  for (const entry of [...fallbacks, primary!]) {
    const isPrimary = entry === primary;
    const { configId, revision } = await seedModel(
      db,
      isPrimary ? taskName : `${taskName}__fallback_${seeded.length}`,
      {
        provider:
          entry.locality === 'local'
            ? {}
            : { kind: 'anthropic', locality: 'external', baseUrl: null, apiKeyEnv: 'KEY' },
        revision: { malformedRetries: 1 },
      },
    );
    if (entry.retired) {
      await db.update(modelConfig).set({ status: 'retired' }).where(eq(modelConfig.id, configId));
    }
    seeded.push({ configId, revisionId: revision.id, model: entry.model });
  }
  // `seeded` holds the fallbacks first and the primary last; put the primary first
  const ordered = [seeded[seeded.length - 1]!, ...seeded.slice(0, -1)];
  await db
    .update(taskModel)
    .set({ fallbackModelConfigIds: ordered.slice(1).map((entry) => entry.configId) })
    .where(eq(taskModel.taskName, taskName));
  const byRevision = new Map(ordered.map((entry) => [entry.revisionId, entry.model]));
  return {
    seeded: ordered,
    deps: { db, env, createModel: (_provider, rev) => byRevision.get(rev.id)! },
  };
}

// A revision is never edited, so an edit to a model adds a new one and makes it current
async function editModel(
  seeded: Seeded,
  changes: Partial<typeof modelConfigRevision.$inferInsert> = {},
) {
  const [current] = await db
    .select()
    .from(modelConfigRevision)
    .where(eq(modelConfigRevision.id, seeded.revisionId));
  const [edited] = await db
    .insert(modelConfigRevision)
    .values({ ...current!, id: undefined, createdAt: undefined, ...changes })
    .returning();
  await db
    .update(modelConfig)
    .set({ currentRevisionId: edited!.id })
    .where(eq(modelConfig.id, seeded.configId));
  return edited!;
}

async function callsFor(taskName: string) {
  return db
    .select()
    .from(aiCall)
    .where(eq(aiCall.taskName, taskName))
    .orderBy(asc(aiCall.startedAt));
}

describe('resolveChain', () => {
  it('orders the primary first, then the fallbacks as configured, and skips retired ones', async () => {
    const task = uniqueTask();
    const { seeded } = await seedChain(task.name, [
      { locality: 'local', model: working() },
      { locality: 'external', model: working(), retired: true },
      { locality: 'local', model: working() },
      { locality: 'external', model: working() },
    ]);

    const chain = await resolveChain(db, task.name);

    expect(chain.map((entry) => entry.config.id)).toEqual([
      seeded[0]!.configId,
      seeded[2]!.configId,
      seeded[3]!.configId,
    ]);
    expect(chain.map((entry) => entry.provider.locality)).toEqual(['local', 'local', 'external']);
    expect(chain[0]?.revision.id).toBe(seeded[0]!.revisionId);
  });

  it('fails permanently when the task has no model, or its primary is retired', async () => {
    await expect(resolveChain(db, 'no_such_task')).rejects.toBeInstanceOf(PermanentTaskError);

    // a retired primary is never replaced by its fallback: that could be a silent local->external switch
    const task = uniqueTask();
    await seedChain(task.name, [
      { locality: 'local', model: working(), retired: true },
      { locality: 'external', model: working() },
    ]);
    await expect(resolveChain(db, task.name)).rejects.toThrow(/retired/);
  });
});

describe('runTask fallback chain', () => {
  it('local primary fails transiently -> local fallback is called automatically, and logged', async () => {
    const task = uniqueTask();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const primary = failing(503);
    const fallback = working();
    const { seeded, deps } = await seedChain(task.name, [
      { locality: 'local', model: primary },
      { locality: 'local', model: fallback },
    ]);

    const result = await runTask(deps, task, { echo: 'hi' });

    expect(result).toMatchObject({ output: { ok: true, echo: 'hi' }, cached: false });
    expect(primary.doGenerateCalls).toHaveLength(1);
    expect(fallback.doGenerateCalls).toHaveLength(1);
    const rows = await callsFor(task.name);
    expect(rows.map((row) => [row.modelConfigRevisionId, row.outcome])).toEqual([
      [seeded[0]!.revisionId, 'failed'],
      [seeded[1]!.revisionId, 'succeeded'],
    ]);
    const logged = warn.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).toContain(task.name);
    expect(logged).toContain(seeded[0]!.configId);
    expect(logged).toContain(seeded[1]!.configId);
    warn.mockRestore();
  });

  it('malformed output beyond the retries also moves to the fallback', async () => {
    const task = uniqueTask();
    const primary = new MockLanguageModelV4({ doGenerate: textReply('{"ok":false}') });
    const fallback = working();
    const { deps } = await seedChain(task.name, [
      { locality: 'local', model: primary },
      { locality: 'local', model: fallback },
    ]);

    const result = await runTask(deps, task, { echo: 'hi' });

    expect(result.output).toEqual({ ok: true, echo: 'hi' });
    // malformedRetries is 1: two attempts on the primary, then the fallback
    expect(primary.doGenerateCalls).toHaveLength(2);
    expect(fallback.doGenerateCalls).toHaveLength(1);
  });

  it.each([
    ['no longer fits the model', { contextTokens: 5_000, maxOutputTokens: 4_000 }],
    ['would cost too much for one call', { maxCostPerCallMicros: 70_000n }],
  ])('a retry that %s after a long bad reply moves to the fallback', async (_name, limits) => {
    const task = uniqueTask();
    const rambling = new MockLanguageModelV4({ doGenerate: textReply('x'.repeat(20_000)) });
    const fallback = working();
    const { seeded, deps } = await seedChain(task.name, [
      { locality: 'local', model: rambling },
      { locality: 'local', model: fallback },
    ]);
    const limited = await editModel(seeded[0]!, limits);
    const createModel: RunTaskDeps['createModel'] = (_provider, rev) =>
      rev.id === limited.id ? rambling : fallback;

    const result = await runTask({ ...deps, createModel }, task, { echo: 'hi' });

    expect(result.output).toEqual({ ok: true, echo: 'hi' });
    expect(rambling.doGenerateCalls).toHaveLength(1);
    expect(fallback.doGenerateCalls).toHaveLength(1);
  });

  it('the last entry failing is rethrown for the job retry', async () => {
    const task = uniqueTask();
    const { deps } = await seedChain(task.name, [
      { locality: 'local', model: failing(503) },
      { locality: 'local', model: new MockLanguageModelV4({ doGenerate: textReply('{"x":1}') }) },
    ]);

    await expect(runTask(deps, task, { echo: 'hi' })).rejects.toBeInstanceOf(MalformedOutputError);
  });

  it('a primary that succeeds never touches a fallback, external or not', async () => {
    const task = uniqueTask();
    const external = working();
    const { deps } = await seedChain(task.name, [
      { locality: 'local', model: working() },
      { locality: 'external', model: external },
    ]);

    await runTask(deps, task, { echo: 'hi' });

    expect(external.doGenerateCalls).toHaveLength(0);
  });

  it('local primary fails -> external fallback is NEVER called without approval', async () => {
    const task = uniqueTask();
    const doGenerate = vi.fn(textReply(VALID) as never);
    const external = new MockLanguageModelV4({ doGenerate });
    const { seeded, deps } = await seedChain(task.name, [
      { locality: 'local', model: failing(503) },
      { locality: 'external', model: external },
    ]);

    const error = await runTask(deps, task, { echo: 'hi' }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AwaitingUserError);
    expect((error as AwaitingUserError).reason).toMatchObject({
      kind: 'external_fallback_approval',
      fromModelConfigId: seeded[0]!.configId,
      toModelConfigId: seeded[1]!.configId,
      toModelConfigRevisionId: seeded[1]!.revisionId,
    });
    expect(doGenerate).not.toHaveBeenCalled();
    expect(external.doGenerateCalls).toHaveLength(0);
    // nothing was logged or reserved for the external model either
    const rows = await callsFor(task.name);
    expect(rows.every((row) => row.modelConfigRevisionId === seeded[0]!.revisionId)).toBe(true);
    const budgets = await db
      .select()
      .from(modelBudget)
      .where(eq(modelBudget.modelConfigId, seeded[1]!.configId));
    expect(budgets.every((budget) => budget.reservedMicros === 0n)).toBe(true);
  });

  it('an input with characters the database refuses can still wait for approval', async () => {
    const task = uniqueTask();
    const { deps } = await seedChain(task.name, [
      { locality: 'local', model: failing(503) },
      { locality: 'external', model: working() },
    ]);

    const error = await runTask(deps, task, { echo: 'a\0b\ud800c' }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AwaitingUserError);
    const { reason } = error as AwaitingUserError;
    expect(JSON.stringify(reason)).toContain('a\ufffdb\ufffdc');
    const { rows } = await db.execute<{ stored: unknown }>(
      sql`SELECT ${JSON.stringify(reason)}::jsonb AS stored`,
    );
    expect(rows[0]!.stored).toEqual(reason);
  });

  it('the awaiting reason carries the exact system and prompt that would be sent', async () => {
    const task = uniqueTask();
    const { deps } = await seedChain(task.name, [
      { locality: 'local', model: failing(503) },
      { locality: 'external', model: working() },
    ]);

    const error = (await runTask(deps, task, { echo: 'hi' }).catch(
      (e: unknown) => e,
    )) as AwaitingUserError;

    expect(error.reason).toMatchObject({
      preview: { system: task.system, prompt: task.buildPrompt({ echo: 'hi' }) },
    });
  });

  it('with its revision approved, the external fallback runs, and again on a retry', async () => {
    const task = uniqueTask();
    const external = working();
    const { seeded, deps } = await seedChain(task.name, [
      { locality: 'local', model: failing(503) },
      { locality: 'external', model: external },
    ]);

    const approved = { approvedExternalRevisionIds: [seeded[1]!.revisionId], bypassCache: true };

    const result = await runTask(deps, task, { echo: 'hi' }, approved);
    await runTask(deps, task, { echo: 'hi' }, approved);

    expect(result.output).toEqual({ ok: true, echo: 'hi' });
    expect(external.doGenerateCalls).toHaveLength(2);
  });

  it('an approval does not cover the model that an edit puts in its place, nor the edit back', async () => {
    const task = uniqueTask();
    const external = working();
    const { seeded, deps } = await seedChain(task.name, [
      { locality: 'local', model: failing(503) },
      { locality: 'external', model: external },
    ]);
    const primary = deps.createModel!;
    const createModel: RunTaskDeps['createModel'] = (provider, rev) =>
      provider.locality === 'local' ? primary(provider, rev) : external;
    const approved = { approvedExternalRevisionIds: [seeded[1]!.revisionId] };
    const run = () =>
      runTask({ ...deps, createModel }, task, { echo: 'hi' }, approved).catch((e: unknown) => e);

    const edited = await editModel(seeded[1]!, { modelId: 'another-model' });
    const asked = await run();
    // back to the settings the user approved: it is still a model they were not asked about
    const restored = await editModel(seeded[1]!);
    const askedAgain = await run();

    for (const [error, revision] of [
      [asked, edited],
      [askedAgain, restored],
    ] as const) {
      expect(error).toBeInstanceOf(AwaitingUserError);
      expect((error as AwaitingUserError).reason).toMatchObject({
        kind: 'external_fallback_approval',
        toModelConfigId: seeded[1]!.configId,
        toModelConfigRevisionId: revision.id,
        preview: { system: task.system, prompt: task.buildPrompt({ echo: 'hi' }) },
      });
    }
    expect(external.doGenerateCalls).toHaveLength(0);
  });

  it('approval for one model does not approve another', async () => {
    const task = uniqueTask();
    const second = working();
    const { seeded, deps } = await seedChain(task.name, [
      { locality: 'local', model: failing(503) },
      { locality: 'external', model: failing(503) },
      { locality: 'external', model: second },
    ]);

    // the first external model is approved and fails; the second external one is a different config
    const error = await runTask(
      deps,
      task,
      { echo: 'hi' },
      { approvedExternalRevisionIds: [seeded[1]!.revisionId] },
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AwaitingUserError);
    expect((error as AwaitingUserError).reason).toMatchObject({
      kind: 'external_fallback_approval',
      toModelConfigId: seeded[2]!.configId,
    });
    expect(second.doGenerateCalls).toHaveLength(0);

    // an approval for some unrelated config approves nothing
    const stranger = await runTask(
      deps,
      task,
      { echo: 'hi' },
      { approvedExternalRevisionIds: [seeded[0]!.revisionId] },
    ).catch((e: unknown) => e);
    expect(stranger).toBeInstanceOf(AwaitingUserError);
    expect(second.doGenerateCalls).toHaveLength(0);
  });

  it('two approved external models are tried in turn, without asking again', async () => {
    const task = uniqueTask();
    const second = working();
    const { seeded, deps } = await seedChain(task.name, [
      { locality: 'local', model: failing(503) },
      { locality: 'external', model: failing(503) },
      { locality: 'external', model: second },
    ]);

    const result = await runTask(
      deps,
      task,
      { echo: 'hi' },
      { approvedExternalRevisionIds: [seeded[1]!.revisionId, seeded[2]!.revisionId] },
    );

    expect(result.output).toEqual({ ok: true, echo: 'hi' });
    expect(second.doGenerateCalls).toHaveLength(1);
  });

  it("a fallback's saved result is used again while the primary is still down", async () => {
    const task = uniqueTask();
    const fallback = working();
    const { seeded, deps } = await seedChain(task.name, [
      { locality: 'local', model: failing(503) },
      { locality: 'external', model: fallback },
    ]);
    const approved = { approvedExternalRevisionIds: [seeded[1]!.revisionId] };
    await runTask(deps, task, { echo: 'hi' }, approved);

    const again = await runTask(deps, task, { echo: 'hi' }, approved);

    expect(again).toMatchObject({ output: { ok: true, echo: 'hi' }, cached: true });
    expect(fallback.doGenerateCalls).toHaveLength(1);
    // the user still decides whether a step may use an external model's result
    await expect(runTask(deps, task, { echo: 'hi' })).rejects.toBeInstanceOf(AwaitingUserError);
    await runTask(deps, task, { echo: 'hi' }, { ...approved, bypassCache: true });
    expect(fallback.doGenerateCalls).toHaveLength(2);
  });

  it('a local host that no longer resolves moves on to the local fallback', async () => {
    const task = uniqueTask();
    const primary = working();
    const fallback = working();
    const { deps, seeded } = await seedChain(task.name, [
      { locality: 'local', model: primary },
      { locality: 'local', model: fallback },
    ]);
    const providerOf = db
      .select({ id: modelConfig.providerId })
      .from(modelConfig)
      .where(eq(modelConfig.id, seeded[0]!.configId));
    await db
      .update(modelProvider)
      .set({ baseUrl: 'http://gone.lan:11434/v1' })
      .where(eq(modelProvider.id, providerOf));
    const resolveHost = async (host: string) => {
      if (host === 'gone.lan') {
        throw Object.assign(new Error('getaddrinfo ENOTFOUND gone.lan'), { code: 'ENOTFOUND' });
      }
      return ['127.0.0.1'];
    };

    const result = await runTask({ ...deps, resolveHost }, task, { echo: 'hi' });

    expect(result.output).toEqual({ ok: true, echo: 'hi' });
    expect(primary.doGenerateCalls).toHaveLength(0);
    expect(fallback.doGenerateCalls).toHaveLength(1);
  });

  it('external primary -> external fallback is automatic', async () => {
    const task = uniqueTask();
    const fallback = working();
    const { deps } = await seedChain(task.name, [
      { locality: 'external', model: failing(503) },
      { locality: 'external', model: fallback },
    ]);

    const result = await runTask(deps, task, { echo: 'hi' });

    expect(result.output).toEqual({ ok: true, echo: 'hi' });
    expect(fallback.doGenerateCalls).toHaveLength(1);
  });

  it('a permanent error on the primary does not fall back', async () => {
    const task = uniqueTask();
    const fallback = working();
    const { deps } = await seedChain(task.name, [
      { locality: 'local', model: failing(401) },
      { locality: 'local', model: fallback },
    ]);

    await expect(runTask(deps, task, { echo: 'hi' })).rejects.toBeInstanceOf(PermanentTaskError);

    expect(fallback.doGenerateCalls).toHaveLength(0);
  });
});

describe('the approval through the workflow', { timeout: 60_000 }, () => {
  it('park -> resumeRun(approve) -> succeeds, and the external model got no call before approval', async () => {
    const task = uniqueTask();
    const external = working();
    const { seeded, deps } = await seedChain(task.name, [
      { locality: 'local', model: failing(503) },
      { locality: 'external', model: external },
    ]);
    const kind = `chain.test.${n}`;
    const registry = new WorkflowRegistry();
    registry.register(kind, [
      {
        name: 'ask',
        handler: async (ctx) =>
          (
            await runTask(
              deps,
              task,
              { echo: 'hi' },
              {
                stepId: ctx.stepId,
                signal: ctx.signal,
                approvedExternalRevisionIds: ctx.approvedExternalRevisionIds,
              },
            )
          ).output,
      },
    ]);
    const boss = createBoss(testDb.urls.rt_app, {
      superviseIntervalSeconds: 1,
      monitorIntervalSeconds: 1,
    });
    boss.on('error', () => undefined);
    const service = new WorkflowService(boss, db, registry, { pollingIntervalSeconds: 0.5 });
    await boss.start();
    await service.start();
    try {
      const runId = await service.startRun(kind, null);
      const parked = await waitForRun(runId, 'awaiting_user');

      expect(parked.awaiting).toMatchObject({
        kind: 'external_fallback_approval',
        fromModelConfigId: seeded[0]!.configId,
        toModelConfigId: seeded[1]!.configId,
        toModelConfigRevisionId: seeded[1]!.revisionId,
      });
      expect(external.doGenerateCalls).toHaveLength(0);
      // the approval is stored on the step, per step
      let [step] = await db.select().from(jobStep).where(eq(jobStep.workflowRunId, runId));
      expect(step?.approvedExternalRevisionIds).toEqual([]);

      await service.resumeRun(runId, { approveExternalRevisionId: seeded[1]!.revisionId });
      await waitForRun(runId, 'succeeded');

      expect(external.doGenerateCalls).toHaveLength(1);
      [step] = await db.select().from(jobStep).where(eq(jobStep.workflowRunId, runId));
      expect(step).toMatchObject({
        status: 'done',
        output: { ok: true, echo: 'hi' },
        approvedExternalRevisionIds: [seeded[1]!.revisionId],
      });
    } finally {
      await boss.stop({ graceful: false });
    }
  });
});

async function waitForRun(runId: string, status: string) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const [run] = await db.select().from(workflowRun).where(eq(workflowRun.id, runId));
    if (run?.status === status) {
      return run;
    }
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for run ${runId} to be ${status} (is ${run?.status})`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
