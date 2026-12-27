import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { asc, eq } from 'drizzle-orm';
import { Pool } from 'pg';
import { z } from 'zod';

import { createDb, type Db } from '../db/client.js';
import { aiCall } from '../db/schema/llm.js';
import { modelBudget, taskModel } from '../db/schema/models.js';
import { seedModel, textReply } from '../../test/support/llm.js';
import { testEnv } from '../../test/support/app.js';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { currentPeriod, estimateTokens, preflight } from './budget.js';
import { putCached } from './cache.js';
import {
  classifyError,
  MalformedOutputError,
  ModelBusyError,
  PermanentTaskError,
} from './errors.js';
import {
  finishAiCall,
  markOrphanedCalls,
  markPossiblyBilled,
  runTask,
  type RunTaskDeps,
} from './run-task.js';
import { Slots } from './slots.js';
import { defineTask } from './tasks.js';
import { connectionTestTask } from './tasks/connection-test.js';

// putCached is the real function unless a test makes it fail
vi.mock('./cache.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./cache.js')>();
  return { ...actual, putCached: vi.fn(actual.putCached) };
});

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

// A task of its own per test, so tests never share a task_model row or cache entries
function uniqueTask(overrides: Partial<{ promptVersion: number; schemaVersion: number }> = {}) {
  n += 1;
  return defineTask<{ echo: string }, typeof connectionTestTask.schema>({
    ...connectionTestTask,
    name: `connection_test_${n}`,
    ...overrides,
  });
}

function deps(model: MockLanguageModelV4): RunTaskDeps {
  return { db, env, createModel: () => model };
}

const VALID = '{"ok":true,"echo":"hi"}';

async function callsFor(ids: string[]) {
  const rows = await db.select().from(aiCall).orderBy(asc(aiCall.attempt));
  return rows.filter((row) => ids.includes(row.id));
}

describe('runTask', () => {
  it('native_schema: valid output on first try -> one ai_call succeeded with tokens and cost', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name);
    const model = new MockLanguageModelV4({
      doGenerate: textReply(VALID, { input: 1000, output: 200 }),
    });
    const stepId = randomUUID();

    const result = await runTask(deps(model), task, { echo: 'hi' }, { stepId });

    expect(result).toMatchObject({ output: { ok: true, echo: 'hi' }, cached: false });
    expect(model.doGenerateCalls).toHaveLength(1);
    // the schema reaches the provider through the response format, not through the prompt
    expect(model.doGenerateCalls[0]?.responseFormat).toMatchObject({ type: 'json' });
    const [row, ...rest] = await callsFor(result.aiCallIds);
    expect(rest).toHaveLength(0);
    expect(row).toMatchObject({
      outcome: 'succeeded',
      attempt: 1,
      jobStepId: stepId,
      inputTokens: 1000,
      outputTokens: 200,
      // 1000 * 3 USD/Mtok + 200 * 15 USD/Mtok = 6000 micros
      costMicros: 6000n,
    });
    expect(row?.latencyMs).toBeGreaterThanOrEqual(0);
    expect(row?.finishedAt).not.toBeNull();
  });

  it('prompted: unknown keys are stripped and fenced output counts as first-try success', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name, { revision: { structuredOutputMode: 'prompted' } });
    const model = new MockLanguageModelV4({
      doGenerate: textReply('Sure!\n```json\n{"ok":true,"echo":"hi","extra":1}\n```'),
    });

    const result = await runTask(deps(model), task, { echo: 'hi' });

    expect(result.output).toEqual({ ok: true, echo: 'hi' });
    expect(model.doGenerateCalls).toHaveLength(1);
    expect(model.doGenerateCalls[0]?.responseFormat).toBeUndefined();
    // the JSON Schema is part of the prompt
    expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).toContain('matches this JSON Schema');
    const rows = await callsFor(result.aiCallIds);
    expect(rows.map((row) => row.outcome)).toEqual(['succeeded']);
  });

  it('a model without system-prompt support gets the system text in the user message', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name, { revision: { supportsSystemPrompt: false } });
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });

    await runTask(deps(model), task, { echo: 'hi' });

    const prompt = model.doGenerateCalls[0]?.prompt ?? [];
    expect(prompt.some((message) => message.role === 'system')).toBe(false);
    expect(JSON.stringify(prompt)).toContain(task.system);
  });

  it('malformed then valid -> two ai_call rows (malformed, succeeded); second prompt includes the validation error', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name);
    const model = new MockLanguageModelV4({
      doGenerate: [textReply('{"ok":false,"echo":1}'), textReply(VALID)],
    });

    const result = await runTask(deps(model), task, { echo: 'hi' });

    expect(result.output).toEqual({ ok: true, echo: 'hi' });
    const rows = await callsFor(result.aiCallIds);
    expect(rows.map((row) => [row.attempt, row.outcome])).toEqual([
      [1, 'malformed'],
      [2, 'succeeded'],
    ]);
    expect(rows[0]?.error?.message).toBeTruthy();
    const secondPrompt = JSON.stringify(model.doGenerateCalls[1]?.prompt);
    expect(secondPrompt).toContain('Your previous reply was not valid');
    expect(secondPrompt).toContain('{\\"ok\\":false,\\"echo\\":1}');
  });

  it('prompted: unparseable text is malformed and retried with the error', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name, { revision: { structuredOutputMode: 'prompted' } });
    const model = new MockLanguageModelV4({
      doGenerate: [textReply('I cannot do that'), textReply(VALID)],
    });

    const result = await runTask(deps(model), task, { echo: 'hi' });

    const rows = await callsFor(result.aiCallIds);
    expect(rows.map((row) => row.outcome)).toEqual(['malformed', 'succeeded']);
    expect(JSON.stringify(model.doGenerateCalls[1]?.prompt)).toContain('I cannot do that');
  });

  it('malformed beyond malformed_retries -> transient error rethrown; every attempt logged', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name, { revision: { malformedRetries: 1 } });
    const model = new MockLanguageModelV4({ doGenerate: textReply('{"nope":1}') });
    const before = (await db.select().from(aiCall)).length;

    await expect(runTask(deps(model), task, { echo: 'hi' })).rejects.toBeInstanceOf(
      MalformedOutputError,
    );

    expect(model.doGenerateCalls).toHaveLength(2);
    const rows = (await db.select().from(aiCall).where(eq(aiCall.taskName, task.name))).sort(
      (a, b) => a.attempt - b.attempt,
    );
    expect(rows.map((row) => row.outcome)).toEqual(['malformed', 'malformed']);
    expect((await db.select().from(aiCall)).length).toBe(before + 2);
  });

  it('401 -> PermanentTaskError, not retried', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name);
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new APICallError({
          message: 'bad key',
          url: 'http://x',
          requestBodyValues: {},
          statusCode: 401,
        });
      },
    });

    const failure = await runTask(deps(model), task, { echo: 'hi' }).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(PermanentTaskError);
    // the original error stays attached, so a caller can tell a bad key from a bad request
    expect((failure as PermanentTaskError).cause).toMatchObject({ statusCode: 401 });

    expect(model.doGenerateCalls).toHaveLength(1);
    const [row] = await db.select().from(aiCall).where(eq(aiCall.taskName, task.name));
    expect(row).toMatchObject({
      outcome: 'failed',
      error: { message: 'bad key', statusCode: 401 },
    });
  });

  it('503 -> the error is rethrown unchanged for the job retry, and the call is logged failed', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name);
    const failure = new APICallError({
      message: 'overloaded',
      url: 'http://x',
      requestBodyValues: {},
      statusCode: 503,
      isRetryable: true,
    });
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw failure;
      },
    });

    await expect(runTask(deps(model), task, { echo: 'hi' })).rejects.toBe(failure);

    // maxRetries is 0: the SDK does not retry behind our back
    expect(model.doGenerateCalls).toHaveLength(1);
    const rows = await db.select().from(aiCall).where(eq(aiCall.taskName, task.name));
    expect(rows.map((row) => row.outcome)).toEqual(['failed']);
  });

  it('a started ai_call left by a crash becomes possibly_billed and keeps its reserved cost', async () => {
    const task = uniqueTask();
    const { revision } = await seedModel(db, task.name);
    const stepId = randomUUID();
    const [started] = await db
      .insert(aiCall)
      .values({
        jobStepId: stepId,
        taskName: task.name,
        modelConfigRevisionId: revision.id,
        attempt: 1,
        outcome: 'started',
        reservedMicros: 4200n,
      })
      .returning();
    const [finished] = await db
      .insert(aiCall)
      .values({
        jobStepId: stepId,
        taskName: task.name,
        modelConfigRevisionId: revision.id,
        attempt: 2,
        outcome: 'succeeded',
      })
      .returning();

    await markPossiblyBilled(db, stepId);

    const rows = await db.select().from(aiCall).where(eq(aiCall.jobStepId, stepId));
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(started!.id)).toMatchObject({
      outcome: 'possibly_billed',
      reservedMicros: 4200n,
    });
    expect(byId.get(started!.id)?.finishedAt).not.toBeNull();
    expect(byId.get(finished!.id)?.outcome).toBe('succeeded');
  });

  it('passes the abort signal to the model call', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name);
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });
    const controller = new AbortController();

    await runTask(deps(model), task, { echo: 'hi' }, { signal: controller.signal });

    const passed = model.doGenerateCalls[0]?.abortSignal;
    expect(passed).toBeDefined();
    expect(passed?.aborted).toBe(false);
    controller.abort();
    expect(passed?.aborted).toBe(true);
  });

  it('a cancel is permanent and logged failed', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name);
    const controller = new AbortController();
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        controller.abort();
        options.abortSignal?.throwIfAborted();
        return textReply(VALID);
      },
    });

    await expect(
      runTask(deps(model), task, { echo: 'hi' }, { signal: controller.signal }),
    ).rejects.toThrow(PermanentTaskError);
    const rows = await db.select().from(aiCall).where(eq(aiCall.taskName, task.name));
    expect(rows.map((row) => row.outcome)).toEqual(['failed']);
  });

  it('times out after timeout_ms, as a transient error', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name, { revision: { timeoutMs: 50 } });
    const model = new MockLanguageModelV4({
      doGenerate: (options) =>
        new Promise((_resolve, reject) => {
          options.abortSignal?.addEventListener('abort', () => reject(options.abortSignal?.reason));
        }),
    });

    const error = await runTask(deps(model), task, { echo: 'hi' }).catch((e: unknown) => e);

    expect(error).not.toBeInstanceOf(PermanentTaskError);
    expect((error as Error).name).toBe('TimeoutError');
  });

  it('fails permanently when the task has no model, or its provider key is not set', async () => {
    const orphan = uniqueTask();
    await expect(runTask(deps(new MockLanguageModelV4()), orphan, { echo: 'hi' })).rejects.toThrow(
      /No model is configured/,
    );

    const task = uniqueTask();
    await seedModel(db, task.name, {
      provider: {
        kind: 'anthropic',
        locality: 'external',
        baseUrl: null,
        apiKeyEnv: 'ANTHROPIC_API_KEY',
      },
    });
    await expect(runTask({ db, env }, task, { echo: 'hi' })).rejects.toThrow(
      /ANTHROPIC_API_KEY.*not set/,
    );
  });
});

async function budgetOf(modelConfigId: string) {
  const [row] = await db
    .select()
    .from(modelBudget)
    .where(eq(modelBudget.modelConfigId, modelConfigId));
  return row;
}

describe('what happens after the model answered', () => {
  it('a failing cache write does not turn the call into a failure or settle the budget twice', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name);
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });
    const cacheDown = new Error('cache write failed');
    vi.mocked(putCached).mockRejectedValueOnce(cacheDown);

    // a database error after the call is transient: the error itself reaches the job's retry
    await expect(runTask(deps(model), task, { echo: 'hi' })).rejects.toBe(cacheDown);

    expect(model.doGenerateCalls).toHaveLength(1);
    const rows = await db.select().from(aiCall).where(eq(aiCall.taskName, task.name));
    expect(rows.map((row) => row.outcome)).toEqual(['succeeded']);
    // 1000 * 3 USD/Mtok + 200 * 15 USD/Mtok = 6000 micros, spent once, nothing left reserved
    expect(await budgetOf(configId)).toMatchObject({ spentMicros: 6000n, reservedMicros: 0n });
  });

  // Starts a call the way runEntry does: reserves, inserts a 'started' row
  async function startCall(taskName: string) {
    const { revision, configId } = await seedModel(db, taskName);
    const held = await preflight(db, revision, 'hello');
    const [row] = await db
      .insert(aiCall)
      .values({
        jobStepId: null,
        taskName,
        modelConfigRevisionId: revision.id,
        attempt: 1,
        outcome: 'started',
        budgetId: held.budgetId,
        reservedMicros: held.estimate,
      })
      .returning({ id: aiCall.id });
    return {
      revision,
      configId,
      call: {
        id: row!.id,
        budgetId: held.budgetId,
        reserved: held.estimate,
        startedAt: Date.now(),
      },
    };
  }

  const USAGE = { inputTokens: 1000, outputTokens: 200 };

  it('closing a call twice settles its reservation once', async () => {
    const { revision, configId, call } = await startCall(uniqueTask().name);
    expect((await budgetOf(configId))?.reservedMicros).toBe(call.reserved);

    expect(await finishAiCall(db, revision, call, { outcome: 'succeeded', usage: USAGE })).toBe(
      true,
    );
    // the second close finds the call already closed: it changes nothing
    expect(
      await finishAiCall(db, revision, call, {
        outcome: 'failed',
        usage: { inputTokens: undefined, outputTokens: undefined },
        error: { message: 'late' },
      }),
    ).toBe(false);

    const [row] = await db.select().from(aiCall).where(eq(aiCall.id, call.id));
    expect(row).toMatchObject({ outcome: 'succeeded', costMicros: 6000n });
    expect(await budgetOf(configId)).toMatchObject({ spentMicros: 6000n, reservedMicros: 0n });
  });

  it('a call already marked possibly_billed is not settled again when it finishes late', async () => {
    const { revision, configId, call } = await startCall(uniqueTask().name);
    const stepId = randomUUID();
    await db.update(aiCall).set({ jobStepId: stepId }).where(eq(aiCall.id, call.id));

    await markPossiblyBilled(db, stepId);
    // recovering the same step again settles nothing more
    await markPossiblyBilled(db, stepId);
    expect(await finishAiCall(db, revision, call, { outcome: 'succeeded', usage: USAGE })).toBe(
      false,
    );

    const [row] = await db.select().from(aiCall).where(eq(aiCall.id, call.id));
    expect(row?.outcome).toBe('possibly_billed');
    expect(await budgetOf(configId)).toMatchObject({
      spentMicros: call.reserved,
      reservedMicros: 0n,
    });
  });
});

describe('locality at call time', () => {
  const localProvider = (host: string) => ({
    provider: { kind: 'openai_compatible' as const, locality: 'local' as const, baseUrl: host },
  });

  it('sends nothing to a local provider whose host now resolves to a public address', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name, localProvider('http://rebound.example/v1'));
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });

    const failure = await runTask(
      { ...deps(model), resolveHost: async () => ['93.184.216.34'] },
      task,
      { echo: 'hi' },
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(PermanentTaskError);
    expect((failure as Error).message).toMatch(/rebound\.example.*public address 93\.184\.216\.34/);
    expect(model.doGenerateCalls).toHaveLength(0);
    // nothing was logged as an attempt or reserved
    expect(await db.select().from(aiCall).where(eq(aiCall.taskName, task.name))).toHaveLength(0);
    expect(await budgetOf(configId)).toBeUndefined();
  });

  it('checks a local host again only after a short while', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name, localProvider('http://lan-box.example/v1'));
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });
    const resolveHost = vi.fn(async () => ['192.168.1.20']);

    await runTask({ ...deps(model), resolveHost }, task, { echo: 'hi' }, { bypassCache: true });
    await runTask({ ...deps(model), resolveHost }, task, { echo: 'hi' }, { bypassCache: true });

    expect(model.doGenerateCalls).toHaveLength(2);
    expect(resolveHost).toHaveBeenCalledTimes(1);
  });
});

describe('a task that runs only on local models', () => {
  const external = {
    name: `outside-${randomUUID()}`,
    kind: 'anthropic' as const,
    locality: 'external' as const,
    baseUrl: null,
  };
  const localOnly = () => ({ ...uniqueTask(), localOnly: true });

  async function refused(task: ReturnType<typeof localOnly>) {
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });
    const failure = await runTask(deps(model), task, { echo: 'hi' }).catch(
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(PermanentTaskError);
    expect((failure as Error).message).toMatch(/only on a model on your network/);
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await db.select().from(aiCall).where(eq(aiCall.taskName, task.name))).toHaveLength(0);
  }

  it('sends nothing to an external model', async () => {
    const task = localOnly();
    await seedModel(db, task.name, { provider: external });

    await refused(task);
  });

  it('is refused before the local model is asked, when a fallback is external', async () => {
    const task = localOnly();
    const fallback = await seedModel(db, 'an_outside_task', {
      provider: { ...external, name: `outside-${randomUUID()}` },
    });
    const { configId } = await seedModel(db, task.name);
    await db
      .update(taskModel)
      .set({ fallbackModelConfigIds: [fallback.configId] })
      .where(eq(taskModel.taskName, task.name));
    expect(configId).not.toBe(fallback.configId);

    await refused(task);
  });

  it('runs on a local one', async () => {
    const task = localOnly();
    await seedModel(db, task.name);
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });

    await expect(runTask(deps(model), task, { echo: 'hi' })).resolves.toMatchObject({
      output: { ok: true },
    });
  });
});

describe('opts.modelConfigId', () => {
  it('runs on exactly that model config, whatever the task is assigned to', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name);
    const other = await seedModel(db, 'some_other_task');
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });

    const result = await runTask(
      deps(model),
      task,
      { echo: 'hi' },
      { modelConfigId: other.configId },
    );

    const [row] = await callsFor(result.aiCallIds);
    expect(row?.modelConfigRevisionId).toBe(other.revision.id);
  });

  it('is refused for a config that does not exist', async () => {
    const task = uniqueTask();
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });

    await expect(
      runTask(deps(model), task, { echo: 'hi' }, { modelConfigId: randomUUID() }),
    ).rejects.toBeInstanceOf(PermanentTaskError);
    expect(model.doGenerateCalls).toHaveLength(0);
  });
});

describe('the task schema', () => {
  it('Zod strips unknown keys from native output too', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name);
    const model = new MockLanguageModelV4({
      doGenerate: textReply('{"ok":true,"echo":"hi","x":1}'),
    });

    const result = await runTask(deps(model), task, { echo: 'hi' });

    expect(result.output).toEqual({ ok: true, echo: 'hi' });
    expect(z.object({}).safeParse(result.output).success).toBe(true);
  });
});

describe('what a failed call costs', () => {
  const connectError = (code: string) =>
    new APICallError({
      message: 'Cannot connect to API',
      url: 'http://x',
      requestBodyValues: {},
      cause: Object.assign(new Error(code), { code }),
      isRetryable: true,
    });

  it('prompted: a reply that fails validation is charged for the tokens it used', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name, {
      revision: { structuredOutputMode: 'prompted', malformedRetries: 0 },
    });
    const model = new MockLanguageModelV4({
      doGenerate: textReply('not json', { input: 10, output: 50 }),
    });

    await expect(runTask(deps(model), task, { echo: 'hi' })).rejects.toThrow(MalformedOutputError);

    const [row] = await db.select().from(aiCall).where(eq(aiCall.taskName, task.name));
    // 10 * 3 + 50 * 15 USD micros
    expect(row).toMatchObject({
      outcome: 'malformed',
      inputTokens: 10,
      outputTokens: 50,
      costMicros: 780n,
    });
    expect(await budgetOf(configId)).toMatchObject({ reservedMicros: 0n, spentMicros: 780n });
  });

  it('an empty reply cut off at the token limit is malformed: charged for its tokens and retried', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name);
    const model = new MockLanguageModelV4({
      doGenerate: [
        {
          ...textReply('', { input: 10, output: 4000 }),
          content: [],
          finishReason: { unified: 'length' as const, raw: undefined },
        },
        textReply(VALID, { input: 10, output: 50 }),
      ],
    });

    const result = await runTask(deps(model), task, { echo: 'hi' });

    const rows = await callsFor(result.aiCallIds);
    expect(rows.map((row) => [row.outcome, row.outputTokens])).toEqual([
      ['malformed', 4000],
      ['succeeded', 50],
    ]);
    expect(await budgetOf(configId)).toMatchObject({ reservedMicros: 0n, spentMicros: 60_810n });
  });

  it('a 200 whose body could not be read keeps its reservation as spent, and is transient', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name);
    const failure = new APICallError({
      message: 'Invalid JSON response',
      url: 'http://x',
      requestBodyValues: {},
      statusCode: 200,
    });
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw failure;
      },
    });

    await expect(runTask(deps(model), task, { echo: 'hi' })).rejects.toBe(failure);

    const [row] = await db.select().from(aiCall).where(eq(aiCall.taskName, task.name));
    expect(row!.reservedMicros).toBeGreaterThan(0n);
    expect(await budgetOf(configId)).toMatchObject({
      reservedMicros: 0n,
      spentMicros: row!.reservedMicros,
    });
  });

  it('a refused connection costs nothing', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name);
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw connectError('ECONNREFUSED');
      },
    });

    await expect(runTask(deps(model), task, { echo: 'hi' })).rejects.toThrow(/Cannot connect/);

    expect(await budgetOf(configId)).toMatchObject({ reservedMicros: 0n, spentMicros: 0n });
  });

  it('a call cancelled before it was sent costs nothing and never reaches the model', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name);
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });
    const controller = new AbortController();
    // the cancel comes once the call has its turn, just before its cost is reserved
    const createModel = () => {
      controller.abort();
      return model;
    };

    await expect(
      runTask({ db, env, createModel }, task, { echo: 'hi' }, { signal: controller.signal }),
    ).rejects.toThrow(PermanentTaskError);

    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await budgetOf(configId)).toMatchObject({ reservedMicros: 0n, spentMicros: 0n });
  });

  it('settles the calls that belong to no step and were left open by a crash, and no others', async () => {
    const task = uniqueTask();
    const { revision, configId } = await seedModel(db, task.name);
    const values = [null, randomUUID()].map((jobStepId) => ({ jobStepId }));
    const held = [];
    for (const { jobStepId } of values) {
      const { budgetId, estimate } = await preflight(db, revision, 'hello');
      const [row] = await db
        .insert(aiCall)
        .values({
          jobStepId,
          taskName: task.name,
          modelConfigRevisionId: revision.id,
          attempt: 1,
          outcome: 'started',
          budgetId,
          reservedMicros: estimate,
        })
        .returning();
      held.push(row!);
    }

    await markOrphanedCalls(db);

    const rows = await callsFor(held.map((row) => row.id));
    const outcomes = new Map(rows.map((row) => [row.id, row.outcome]));
    expect(held.map((row) => outcomes.get(row.id))).toEqual(['possibly_billed', 'started']);
    expect(await budgetOf(configId)).toMatchObject({
      reservedMicros: held[1]!.reservedMicros,
      spentMicros: held[0]!.reservedMicros,
    });
  });
});

describe('the output schema', () => {
  const bigTask = () => {
    const task = uniqueTask();
    const schema = task.schema.extend({
      note: z.string().optional().describe('x'.repeat(9_000)),
    });
    return defineTask<{ echo: string }, typeof schema>({ ...task, schema });
  };

  it.each(['native_schema', 'tool_call'] as const)(
    '%s: the schema sent beside the prompt counts towards the estimate',
    async (structuredOutputMode) => {
      const task = bigTask();
      await seedModel(db, task.name, {
        // room for the prompt, but not for the schema
        revision: { structuredOutputMode, contextTokens: 6_000, maxOutputTokens: 4_000 },
      });
      const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });

      await expect(runTask(deps(model), task, { echo: 'hi' })).rejects.toMatchObject({
        reason: { kind: 'context_too_large' },
      });
      expect(model.doGenerateCalls).toHaveLength(0);
    },
  );

  it('prompted: the schema is in the prompt, and is counted once', async () => {
    const task = bigTask();
    await seedModel(db, task.name, { revision: { structuredOutputMode: 'prompted' } });
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });

    const { aiCallIds } = await runTask(deps(model), task, { echo: 'hi' });

    const [row] = await callsFor(aiCallIds);
    const sent = JSON.stringify(model.doGenerateCalls[0]?.prompt);
    // 3 USD per million input tokens, 4000 output tokens at 15 USD per million
    expect(Number(row!.reservedMicros)).toBeLessThan(estimateTokens(sent) * 3 * 1.1 + 60_000);
  });

  // that provider package drops the schema outside native_schema and asks only for "a JSON object"
  it('an OpenAI-compatible model in tool_call mode gets the schema in the prompt', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name, { revision: { structuredOutputMode: 'tool_call' } });
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });

    await runTask(deps(model), task, { echo: 'hi' });

    expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).toContain('matches this JSON Schema');
    expect(model.doGenerateCalls[0]?.responseFormat).toMatchObject({ type: 'json' });
  });

  it('a provider that sends the schema itself does not get it in the prompt too', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name, {
      provider: { kind: 'anthropic', locality: 'external', baseUrl: null, apiKeyEnv: 'KEY' },
      revision: { structuredOutputMode: 'tool_call' },
    });
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });

    await runTask(deps(model), task, { echo: 'hi' });

    expect(JSON.stringify(model.doGenerateCalls[0]?.prompt)).not.toContain('JSON Schema');
  });
});

describe('an ollama model', () => {
  // Answers as Ollama's /api/chat does, and keeps what it was sent
  async function fakeOllama() {
    const requests: { path: string; body: Record<string, unknown> }[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        requests.push({ path: req.url!, body: JSON.parse(body) as Record<string, unknown> });
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            model: 'test-model',
            created_at: '2026-01-01T00:00:00Z',
            message: { role: 'assistant', content: VALID },
            done: true,
            done_reason: 'stop',
            prompt_eval_count: 10,
            eval_count: 5,
          }),
        );
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    return { requests, baseUrl: `http://127.0.0.1:${port}/api`, close: () => server.close() };
  }

  it('gets its limits and settings where Ollama reads them', async () => {
    const ollama = await fakeOllama();
    try {
      const task = uniqueTask();
      await seedModel(db, task.name, {
        provider: { kind: 'ollama', baseUrl: ollama.baseUrl },
        revision: {
          contextTokens: 32_000,
          maxOutputTokens: 1_234,
          settings: { temperature: 0.2, topP: 0.9, seed: 7 },
        },
      });

      const result = await runTask({ db, env }, task, { echo: 'hi' });

      expect(result.output).toEqual({ ok: true, echo: 'hi' });
      expect(ollama.requests[0]?.path).toBe('/api/chat');
      expect(ollama.requests[0]?.body.options).toEqual({
        num_ctx: 32_000,
        num_predict: 1_234,
        temperature: 0.2,
        top_p: 0.9,
        seed: 7,
      });
    } finally {
      ollama.close();
    }
  });

  // Ollama's own default is 4,096 tokens, and it drops what is beyond without an error. Thinking would
  // spend the output tokens before the answer.
  it('gets a long prompt whole, with room for it in the context and thinking off', async () => {
    const ollama = await fakeOllama();
    try {
      const task = uniqueTask();
      await seedModel(db, task.name, {
        provider: { kind: 'ollama', baseUrl: ollama.baseUrl },
        revision: { contextTokens: 16_384, maxOutputTokens: 7_000 },
      });
      const long = 'word '.repeat(4_000);

      await runTask({ db, env }, task, { echo: long });

      const { messages, options, think } = ollama.requests[0]!.body as {
        messages: { content: string }[];
        options: { num_ctx: number; num_predict: number };
        think: unknown;
      };
      const sent = messages.map((message) => message.content).join('\n');
      expect(sent).toContain(long);
      expect(estimateTokens(sent)).toBeGreaterThan(4_096);
      expect(options.num_ctx).toBeGreaterThanOrEqual(estimateTokens(sent) + options.num_predict);
      expect(think).toBe(false);
    } finally {
      ollama.close();
    }
  });

  it('whose service is not up yet fails as an outage, for the job to try again', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name, {
      provider: { kind: 'ollama', baseUrl: 'http://ollama:11434/api' },
    });
    // what Docker's DNS answers while the service has no container
    const unknown = Object.assign(new Error('getaddrinfo ENOTFOUND ollama'), {
      code: 'ENOTFOUND',
    });
    const before = await db.select().from(aiCall);

    const error = await runTask(
      {
        db,
        env,
        resolveHost: async () => {
          throw unknown;
        },
      },
      task,
      { echo: 'hi' },
    ).catch((e: unknown) => e);

    expect(error).toBe(unknown);
    expect(classifyError(error)).toBe('transient');
    // nothing was sent, so nothing was logged or reserved
    expect(await db.select().from(aiCall)).toHaveLength(before.length);
  });
});

describe('output the database cannot store', () => {
  // Postgres refuses NUL characters and unpaired surrogates in jsonb
  it.each([
    ['native_schema', '{"ok":true,"echo":"a\\u0000"}'],
    ['native_schema', '{"ok":true,"echo":"a\\ud800"}'],
    ['prompted', '{"ok":true,"echo":"a\\u0000"}'],
    ['prompted', '{"ok":tru\u0000'],
  ] as const)('%s: %j is malformed and retried', async (structuredOutputMode, reply) => {
    const task = uniqueTask();
    await seedModel(db, task.name, { revision: { structuredOutputMode } });
    const model = new MockLanguageModelV4({ doGenerate: [textReply(reply), textReply(VALID)] });

    const result = await runTask(deps(model), task, { echo: 'hi' });

    expect(result.output).toEqual({ ok: true, echo: 'hi' });
    const rows = await callsFor(result.aiCallIds);
    expect(rows.map((row) => row.outcome)).toEqual(['malformed', 'succeeded']);
  });
});

describe('a model that became free', () => {
  it('runs even when the month has already gone over its new budget', async () => {
    const task = uniqueTask();
    const { configId, revision } = await seedModel(db, task.name, {
      revision: {
        inputPriceMicrosPerMtok: 0n,
        outputPriceMicrosPerMtok: 0n,
        monthlyBudgetMicros: 0n,
      },
    });
    await db.insert(modelBudget).values({
      modelConfigId: configId,
      period: currentPeriod(new Date()),
      limitMicros: 1000n,
      spentMicros: 100n,
    });

    await expect(preflight(db, revision, 'hello')).resolves.toMatchObject({ estimate: 0n });
  });
});

describe('maxConcurrency', () => {
  // A model that counts the calls it is answering at once
  function countingModel() {
    const seen = { now: 0, most: 0, total: 0 };
    const reply = textReply(VALID);
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        seen.now += 1;
        seen.total += 1;
        seen.most = Math.max(seen.most, seen.now);
        await new Promise((resolve) => setTimeout(resolve, 100));
        seen.now -= 1;
        return reply;
      },
    });
    return { model, seen };
  }

  it.each([1, 2])('at most %i calls to one model run at the same time', async (maxConcurrency) => {
    const task = uniqueTask();
    await seedModel(db, task.name, { revision: { maxConcurrency } });
    const { model, seen } = countingModel();

    await Promise.all(
      ['a', 'b', 'c', 'd'].map((echo) =>
        runTask(deps(model), task, { echo }, { bypassCache: true }),
      ),
    );

    expect(seen).toMatchObject({ total: 4, most: maxConcurrency });
  });

  it('a failed call frees its slot', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name, { revision: { maxConcurrency: 1 } });
    const broken = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new Error('broken');
      },
    });
    await expect(runTask(deps(broken), task, { echo: 'hi' })).rejects.toThrow('broken');

    const { model } = countingModel();
    await expect(runTask(deps(model), task, { echo: 'hi' })).resolves.toMatchObject({
      cached: false,
    });
  });

  it('waits no longer than maxWaitMs for its turn', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name, { revision: { maxConcurrency: 1 } });
    const { model, seen } = countingModel();
    const first = runTask(deps(model), task, { echo: 'a' });
    await vi.waitFor(() => expect(seen.now).toBe(1));

    await expect(
      runTask(deps(model), task, { echo: 'b' }, { maxWaitMs: 10 }),
    ).rejects.toBeInstanceOf(ModelBusyError);

    await first;
    expect(seen.total).toBe(1);
    // a free model is asked at once, and the limit does not touch the call itself
    await expect(
      runTask(deps(model), task, { echo: 'c' }, { maxWaitMs: 10 }),
    ).resolves.toMatchObject({ cached: false });
  });

  it('a call cancelled while it waits is never sent or logged', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name, { revision: { maxConcurrency: 1 } });
    const { model, seen } = countingModel();
    const controller = new AbortController();
    const first = runTask(deps(model), task, { echo: 'a' });
    await vi.waitFor(() => expect(seen.now).toBe(1));

    const acquire = vi.spyOn(Slots.prototype, 'acquire');
    const waiting = runTask(deps(model), task, { echo: 'b' }, { signal: controller.signal });
    // it is in the queue, behind the first
    await vi.waitFor(() => expect(acquire).toHaveBeenCalledTimes(1), { interval: 1 });
    acquire.mockRestore();
    expect(seen.now).toBe(1);
    controller.abort();

    await expect(waiting).rejects.toBeInstanceOf(PermanentTaskError);
    await first;
    expect(seen.total).toBe(1);
    expect(await db.select().from(aiCall).where(eq(aiCall.taskName, task.name))).toHaveLength(1);
  });
});
