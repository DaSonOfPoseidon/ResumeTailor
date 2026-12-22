import { randomUUID } from 'node:crypto';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { and, eq } from 'drizzle-orm';
import { Pool } from 'pg';

import { createDb, type Db } from '../db/client.js';
import { aiCall } from '../db/schema/llm.js';
import { modelBudget } from '../db/schema/models.js';
import { seedModel, textReply } from '../../test/support/llm.js';
import { testEnv } from '../../test/support/app.js';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import {
  currentPeriod,
  estimateCostMicros,
  estimateTokens,
  preflight,
  reserve,
  settle,
} from './budget.js';
import { AwaitingUserError } from './errors.js';
import type { ModelConfigRevisionRow } from './providers.js';
import { markPossiblyBilled, runTask, type RunTaskDeps } from './run-task.js';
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

function uniqueTask() {
  n += 1;
  return defineTask<{ echo: string }, typeof connectionTestTask.schema>({
    ...connectionTestTask,
    name: `budget_test_${n}`,
  });
}

function deps(model: MockLanguageModelV4): RunTaskDeps {
  return { db, env, createModel: () => model };
}

async function budgetRows(modelConfigId: string) {
  return db.select().from(modelBudget).where(eq(modelBudget.modelConfigId, modelConfigId));
}

async function onlyBudget(modelConfigId: string) {
  const rows = await budgetRows(modelConfigId);
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

// The cost does not depend on the input: no input price, 1 micro per output token, 1000 output tokens
const FLAT_PRICES = {
  inputPriceMicrosPerMtok: 0n,
  outputPriceMicrosPerMtok: 1_000_000n,
  maxOutputTokens: 1000,
};

describe('estimates', () => {
  it('estimateTokens is a deliberately high guess of one token per three ASCII characters', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abc')).toBe(1);
    expect(estimateTokens('abcd')).toBe(2);
  });

  it('estimateTokens counts every non-ASCII code point as at least one token', () => {
    // Japanese text runs about one token per character, so chars / 3 would be a third of the truth
    expect(estimateTokens('こんにちは')).toBe(5);
    expect(estimateTokens('履歴書を作成する')).toBe(8);
    // an emoji is one code point (two UTF-16 units)
    expect(estimateTokens('😀')).toBe(1);
    // ASCII still counts chars / 3, rounded up, alongside the non-ASCII part
    expect(estimateTokens('abcd こんにちは')).toBe(Math.ceil(5 / 3) + 5);
  });

  it('estimateCostMicros rounds each side up, in bigint', () => {
    const rev = {
      inputPriceMicrosPerMtok: 3_000_000n,
      outputPriceMicrosPerMtok: 15_000_000n,
      maxOutputTokens: 4000,
    } as ModelConfigRevisionRow;
    // 1000 * 3 USD/Mtok = 3000 micros, 4000 * 15 USD/Mtok = 60000 micros
    expect(estimateCostMicros(rev, 1000)).toBe(63_000n);
    // one token at one micro per Mtok still costs a whole micro
    const tiny = {
      inputPriceMicrosPerMtok: 1n,
      outputPriceMicrosPerMtok: 0n,
      maxOutputTokens: 10,
    } as ModelConfigRevisionRow;
    expect(estimateCostMicros(tiny, 1)).toBe(1n);
    expect(estimateCostMicros(tiny, 0)).toBe(0n);
  });

  it('currentPeriod is the UTC month', () => {
    expect(currentPeriod(new Date('2026-12-31T23:59:59Z'))).toBe('2026-12');
    expect(currentPeriod(new Date('2027-01-01T00:00:00Z'))).toBe('2027-01');
    // 23:30 at UTC-5 on Dec 31 is already January in UTC
    expect(currentPeriod(new Date('2026-12-31T23:30:00-05:00'))).toBe('2027-01');
  });
});

describe('reserve, settle and release', () => {
  const now = new Date('2026-12-10T12:00:00Z');

  it('10 concurrent reservations against a budget that fits 3 -> exactly 3 succeed; spent+reserved never exceeds limit', async () => {
    const { configId } = await seedModel(db, uniqueTask().name);

    const results = await Promise.all(
      Array.from({ length: 10 }, () => reserve(db, configId, 300n, 100n, now)),
    );

    expect(results.filter((result) => result !== null)).toHaveLength(3);
    const row = await onlyBudget(configId);
    expect(row).toMatchObject({ period: '2026-12', limitMicros: 300n, reservedMicros: 300n });
    expect(row.spentMicros + row.reservedMicros).toBeLessThanOrEqual(row.limitMicros);
    // every success names the same period row
    expect(new Set(results.filter(Boolean).map((result) => result!.budgetId))).toEqual(
      new Set([row.id]),
    );
  });

  it('refuses a reservation that would pass the limit, counting what was already spent', async () => {
    const { configId } = await seedModel(db, uniqueTask().name);
    const first = await reserve(db, configId, 1000n, 400n, now);
    await settle(db, first!.budgetId, 400n, 300n);

    // 300 spent + 0 reserved: 700 fits exactly, 701 does not
    expect(await reserve(db, configId, 1000n, 701n, now)).toBeNull();
    expect(await reserve(db, configId, 1000n, 700n, now)).not.toBeNull();
  });

  it('a raised limit applies to the rest of the month', async () => {
    const { configId } = await seedModel(db, uniqueTask().name);
    expect(await reserve(db, configId, 100n, 100n, now)).not.toBeNull();
    expect(await reserve(db, configId, 100n, 100n, now)).toBeNull();
    expect(await reserve(db, configId, 300n, 100n, now)).not.toBeNull();
    expect(await onlyBudget(configId)).toMatchObject({ limitMicros: 300n, reservedMicros: 200n });
  });

  it('a lowered limit applies to the rest of the month', async () => {
    const { configId } = await seedModel(db, uniqueTask().name);
    expect(await reserve(db, configId, 300n, 100n, now)).not.toBeNull();
    expect(await reserve(db, configId, 150n, 100n, now)).toBeNull();
    expect((await onlyBudget(configId)).reservedMicros).toBe(100n);
  });

  it('a reservation made in December settles against December even when settled in January', async () => {
    const { configId } = await seedModel(db, uniqueTask().name);
    const december = await reserve(db, configId, 1000n, 250n, new Date('2026-12-31T23:59:59Z'));
    expect(december).not.toBeNull();

    // January has its own row, created by a January reservation
    const january = await reserve(db, configId, 1000n, 100n, new Date('2027-01-01T00:00:01Z'));
    expect(january!.budgetId).not.toBe(december!.budgetId);

    // the settle happens in January but names December's row
    await settle(db, december!.budgetId, 250n, 180n);

    const rows = new Map((await budgetRows(configId)).map((row) => [row.period, row]));
    expect(rows.get('2026-12')).toMatchObject({ reservedMicros: 0n, spentMicros: 180n });
    expect(rows.get('2027-01')).toMatchObject({ reservedMicros: 100n, spentMicros: 0n });
  });

  it('settling at nothing returns the reservation without spending it', async () => {
    const { configId } = await seedModel(db, uniqueTask().name);
    const held = await reserve(db, configId, 1000n, 600n, now);

    await settle(db, held!.budgetId, 600n, 0n);

    expect(await onlyBudget(configId)).toMatchObject({ reservedMicros: 0n, spentMicros: 0n });
  });
});

describe('a crash before the call is logged', () => {
  it('leaves no reservation: it becomes visible only together with the ai_call row', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name, {
      revision: {
        inputPriceMicrosPerMtok: 1_000_000n,
        outputPriceMicrosPerMtok: 1_000_000n,
        maxCostPerCallMicros: 1_000_000n,
        monthlyBudgetMicros: 10_000_000n,
      },
    });
    const admin = new Pool({ connectionString: testDb.urls.superuser });
    const blocker = await admin.connect();
    try {
      // holds the insert back, at the point where a crash would come
      await blocker.query('BEGIN; LOCK TABLE ai_call IN ACCESS EXCLUSIVE MODE');
      const running = runTask(
        deps(new MockLanguageModelV4({ doGenerate: textReply(VALID) })),
        task,
        {
          echo: 'hi',
        },
      );
      await vi.waitFor(
        async () => {
          const { rows } = await admin.query(
            `SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE 'insert into "ai_call"%'`,
          );
          expect(rows).toHaveLength(1);
        },
        { timeout: 10_000 },
      );

      expect((await budgetRows(configId)).every((row) => row.reservedMicros === 0n)).toBe(true);

      await blocker.query('ROLLBACK');
      await running;
    } finally {
      blocker.release(true);
      await admin.end();
    }
  });
});

describe('preflight', () => {
  it('context_too_large is raised before any reservation', async () => {
    const { revision, configId } = await seedModel(db, uniqueTask().name, {
      revision: { contextTokens: 1000, maxOutputTokens: 400, monthlyBudgetMicros: 10_000_000n },
    });

    // 600 tokens of room: 1800 characters fit, 1803 do not
    await expect(preflight(db, revision, 'x'.repeat(1800))).resolves.toBeDefined();
    const error = await preflight(db, revision, 'x'.repeat(1803)).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AwaitingUserError);
    expect((error as AwaitingUserError).reason).toEqual({
      kind: 'context_too_large',
      modelConfigId: configId,
      estimatedTokens: 601,
      availableTokens: 600,
    });
    // the first, successful, call reserved; the failed one did not add to it
    const [row] = await budgetRows(configId);
    expect(row?.reservedMicros).toBe(estimateCostMicros(revision, 600));
  });

  it('call_cost_limit is raised before the budget is touched', async () => {
    const { revision, configId } = await seedModel(db, uniqueTask().name, {
      revision: { ...FLAT_PRICES, maxCostPerCallMicros: 999n, monthlyBudgetMicros: 10_000n },
    });

    const error = await preflight(db, revision, 'hello').catch((e: unknown) => e);

    expect((error as AwaitingUserError).reason).toEqual({
      kind: 'call_cost_limit',
      modelConfigId: configId,
      estimateMicros: 1000,
      limitMicros: 999,
    });
    expect(await budgetRows(configId)).toHaveLength(0);
  });

  it('budget_exceeded reports what is left', async () => {
    const { revision, configId } = await seedModel(db, uniqueTask().name, {
      revision: { ...FLAT_PRICES, monthlyBudgetMicros: 2500n },
    });
    await preflight(db, revision, 'a');
    await preflight(db, revision, 'b');

    const error = await preflight(db, revision, 'c').catch((e: unknown) => e);

    expect((error as AwaitingUserError).reason).toEqual({
      kind: 'budget_exceeded',
      modelConfigId: configId,
      estimateMicros: 1000,
      remainingMicros: 500,
    });
    expect((await onlyBudget(configId)).reservedMicros).toBe(2000n);

    // a newer revision with a lower budget reports what is left of that budget
    const lowered = { ...revision, monthlyBudgetMicros: 2200n };
    await expect(preflight(db, lowered, 'd')).rejects.toMatchObject({
      reason: { kind: 'budget_exceeded', remainingMicros: 200 },
    });
  });

  it('a free model with no monthly budget runs without reserving anything', async () => {
    const free = await seedModel(db, uniqueTask().name, {
      revision: {
        inputPriceMicrosPerMtok: 0n,
        outputPriceMicrosPerMtok: 0n,
        monthlyBudgetMicros: null,
      },
    });

    const result = await preflight(db, free.revision, 'hello');

    expect(result).toMatchObject({ estimate: 0n, budgetId: null });
    expect(await budgetRows(free.configId)).toHaveLength(0);
  });

  it('a priced model with no monthly budget is refused: budget_missing', async () => {
    const { revision, configId } = await seedModel(db, uniqueTask().name, {
      revision: { ...FLAT_PRICES, monthlyBudgetMicros: null },
    });

    const error = await preflight(db, revision, 'hello').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AwaitingUserError);
    expect((error as AwaitingUserError).reason).toEqual({
      kind: 'budget_missing',
      modelConfigId: configId,
    });
    expect(await budgetRows(configId)).toHaveLength(0);
  });
});

describe('runTask and the budget', () => {
  it('10 parallel calls, budget fits 3 -> 3 model calls, 7 AwaitingUserError(budget_exceeded)', async () => {
    const task = uniqueTask();
    // an estimate is exactly 1000 micros whatever the input, and the budget holds three of them
    const { configId } = await seedModel(db, task.name, {
      revision: { ...FLAT_PRICES, monthlyBudgetMicros: 3500n, maxConcurrency: 10 },
    });
    // held open so no call settles (and frees budget) before every call has tried to reserve
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        await gate;
        return textReply(VALID, { input: 10, output: 200 });
      },
    });
    let refused = 0;

    // each call settles to its result or its error, so no rejection is left unhandled while the gate is shut
    const calls = Array.from({ length: 10 }, (_, i) =>
      runTask(deps(model), task, { echo: `call-${i}` }).then(
        (value) => ({ value }),
        (error: unknown) => {
          refused += 1;
          return { error };
        },
      ),
    );
    await vi.waitFor(() => expect(refused).toBe(7), { timeout: 20_000 });
    expect(model.doGenerateCalls).toHaveLength(3);
    open();
    const results = await Promise.all(calls);

    expect(results.filter((result) => 'value' in result)).toHaveLength(3);
    const failures = results.filter((result) => 'error' in result);
    expect(failures).toHaveLength(7);
    for (const failure of failures) {
      expect(failure.error).toBeInstanceOf(AwaitingUserError);
      expect((failure.error as AwaitingUserError).reason).toMatchObject({
        kind: 'budget_exceeded',
        modelConfigId: configId,
      });
    }
    expect(model.doGenerateCalls).toHaveLength(3);
    // the three calls cost 200 micros each; nothing is left reserved
    expect(await onlyBudget(configId)).toMatchObject({
      reservedMicros: 0n,
      spentMicros: 600n,
    });
    const rows = await db.select().from(aiCall).where(eq(aiCall.taskName, task.name));
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).toMatchObject({ outcome: 'succeeded', reservedMicros: 1000n, costMicros: 200n });
      expect(row.budgetId).not.toBeNull();
    }
  });

  it('context_too_large is raised before any model call or ai_call row', async () => {
    const task = uniqueTask();
    await seedModel(db, task.name, { revision: { contextTokens: 1000, maxOutputTokens: 400 } });
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });

    const error = await runTask(deps(model), task, { echo: 'x'.repeat(5000) }).catch(
      (e: unknown) => e,
    );

    expect((error as AwaitingUserError).reason.kind).toBe('context_too_large');
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await db.select().from(aiCall).where(eq(aiCall.taskName, task.name))).toHaveLength(0);
  });

  it('call_cost_limit is raised before any model call', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name, {
      revision: { ...FLAT_PRICES, maxCostPerCallMicros: 500n, monthlyBudgetMicros: 100_000n },
    });
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });

    const error = await runTask(deps(model), task, { echo: 'hi' }).catch((e: unknown) => e);

    expect((error as AwaitingUserError).reason.kind).toBe('call_cost_limit');
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await db.select().from(aiCall).where(eq(aiCall.taskName, task.name))).toHaveLength(0);
    expect(await budgetRows(configId)).toHaveLength(0);
  });

  it('a failure before the call is sent releases the reservation', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name, {
      revision: { ...FLAT_PRICES, monthlyBudgetMicros: 5000n },
    });
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });
    // writing the ai_call row fails after the budget was reserved
    const withFailingInsert = <T extends object>(real: T): T =>
      new Proxy(real, {
        get(target, prop) {
          const value: unknown = Reflect.get(target, prop);
          if (typeof value !== 'function') {
            return value;
          }
          if (prop === 'transaction') {
            return (run: (tx: object) => unknown) =>
              value.call(target, (tx: object) => run(withFailingInsert(tx)));
          }
          return (...args: unknown[]) => {
            if (prop === 'insert' && args[0] === aiCall) {
              throw new Error('ai_call insert failed');
            }
            return value.apply(target, args);
          };
        },
      });
    const failing = withFailingInsert(db);

    await expect(
      runTask({ db: failing, env, createModel: () => model }, task, { echo: 'hi' }),
    ).rejects.toThrow('ai_call insert failed');

    expect(model.doGenerateCalls).toHaveLength(0);
    // the reservation was rolled back, and with it the month's row
    expect(await budgetRows(configId)).toHaveLength(0);
  });

  it('malformed attempts are billed at their usage and the final one too; nothing stays reserved', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name, {
      revision: { ...FLAT_PRICES, monthlyBudgetMicros: 10_000n },
    });
    const model = new MockLanguageModelV4({
      doGenerate: [
        textReply('{"nope":1}', { input: 10, output: 50 }),
        textReply(VALID, { input: 10, output: 70 }),
      ],
    });

    await runTask(deps(model), task, { echo: 'hi' });

    // 50 + 70 output tokens at 1 micro each
    expect(await onlyBudget(configId)).toMatchObject({ reservedMicros: 0n, spentMicros: 120n });
  });

  it('a priced model with no monthly budget makes no model call', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name, {
      revision: { ...FLAT_PRICES, monthlyBudgetMicros: null },
    });
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });

    const error = await runTask(deps(model), task, { echo: 'hi' }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AwaitingUserError);
    expect((error as AwaitingUserError).reason).toMatchObject({ kind: 'budget_missing' });
    expect(model.doGenerateCalls).toHaveLength(0);
    expect(await db.select().from(aiCall).where(eq(aiCall.taskName, task.name))).toHaveLength(0);
    expect(await budgetRows(configId)).toHaveLength(0);
  });

  it.each([503, 429, 400])(
    'an HTTP %i reply is not billed: the reservation is released',
    async (statusCode) => {
      const task = uniqueTask();
      const { configId } = await seedModel(db, task.name, {
        revision: { ...FLAT_PRICES, monthlyBudgetMicros: 10_000n },
      });
      const model = new MockLanguageModelV4({
        doGenerate: async () => {
          throw new APICallError({
            message: 'refused',
            url: 'http://x',
            requestBodyValues: {},
            statusCode,
          });
        },
      });

      await expect(runTask(deps(model), task, { echo: 'hi' })).rejects.toThrow();

      expect(await onlyBudget(configId)).toMatchObject({ reservedMicros: 0n, spentMicros: 0n });
      const rows = await db.select().from(aiCall).where(eq(aiCall.taskName, task.name));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ outcome: 'failed', reservedMicros: 1000n });
    },
  );

  it('a timeout is unknown: the call is settled at its reservation', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name, {
      revision: { ...FLAT_PRICES, monthlyBudgetMicros: 10_000n, timeoutMs: 50 },
    });
    const model = new MockLanguageModelV4({
      doGenerate: (options) =>
        new Promise((_resolve, reject) => {
          options.abortSignal?.addEventListener('abort', () => reject(options.abortSignal?.reason));
        }),
    });

    const error = await runTask(deps(model), task, { echo: 'hi' }).catch((e: unknown) => e);

    expect((error as Error).name).toBe('TimeoutError');
    expect(await onlyBudget(configId)).toMatchObject({ reservedMicros: 0n, spentMicros: 1000n });
  });

  it('a dropped connection is unknown: the call is settled at its reservation', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name, {
      revision: { ...FLAT_PRICES, monthlyBudgetMicros: 10_000n },
    });
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new TypeError('fetch failed');
      },
    });

    await expect(runTask(deps(model), task, { echo: 'hi' })).rejects.toThrow('fetch failed');

    expect(await onlyBudget(configId)).toMatchObject({ reservedMicros: 0n, spentMicros: 1000n });
  });

  it('an APICallError with no status is unknown: the call is settled at its reservation', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name, {
      revision: { ...FLAT_PRICES, monthlyBudgetMicros: 10_000n },
    });
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        throw new APICallError({ message: 'reset', url: 'http://x', requestBodyValues: {} });
      },
    });

    await expect(runTask(deps(model), task, { echo: 'hi' })).rejects.toThrow('reset');

    expect(await onlyBudget(configId)).toMatchObject({ reservedMicros: 0n, spentMicros: 1000n });
  });

  it('a cancel after the request went out is unknown: the call is settled at its reservation', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name, {
      revision: { ...FLAT_PRICES, monthlyBudgetMicros: 10_000n },
    });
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
    ).rejects.toThrow();

    expect(await onlyBudget(configId)).toMatchObject({ reservedMicros: 0n, spentMicros: 1000n });
  });

  it('a cached answer reserves nothing', async () => {
    const task = uniqueTask();
    const { configId } = await seedModel(db, task.name, {
      revision: { ...FLAT_PRICES, monthlyBudgetMicros: 10_000n },
    });
    const model = new MockLanguageModelV4({ doGenerate: textReply(VALID) });
    await runTask(deps(model), task, { echo: 'hi' });
    const before = await onlyBudget(configId);

    const second = await runTask(deps(model), task, { echo: 'hi' });

    expect(second.cached).toBe(true);
    expect(await onlyBudget(configId)).toEqual(before);
  });
});

describe('markPossiblyBilled and the budget', () => {
  it('settles a started call at its reserved amount (reserved -> spent)', async () => {
    const task = uniqueTask();
    const { configId, revision } = await seedModel(db, task.name);
    const held = await reserve(db, configId, 10_000n, 4200n, new Date());
    const stepId = randomUUID();
    await db.insert(aiCall).values({
      jobStepId: stepId,
      taskName: task.name,
      modelConfigRevisionId: revision.id,
      budgetId: held!.budgetId,
      attempt: 1,
      outcome: 'started',
      reservedMicros: 4200n,
    });

    await markPossiblyBilled(db, stepId);
    // a second recovery must not settle the same call again
    await markPossiblyBilled(db, stepId);

    expect(await onlyBudget(configId)).toMatchObject({ reservedMicros: 0n, spentMicros: 4200n });
    const [row] = await db
      .select()
      .from(aiCall)
      .where(and(eq(aiCall.jobStepId, stepId)));
    expect(row).toMatchObject({ outcome: 'possibly_billed', reservedMicros: 4200n });
  });

  it('settles December reservations against December when recovered in January', async () => {
    const task = uniqueTask();
    const { configId, revision } = await seedModel(db, task.name);
    const december = await reserve(db, configId, 10_000n, 700n, new Date('2026-12-31T23:59:00Z'));
    const january = await reserve(db, configId, 10_000n, 50n, new Date('2027-01-01T00:01:00Z'));
    const stepId = randomUUID();
    await db.insert(aiCall).values({
      jobStepId: stepId,
      taskName: task.name,
      modelConfigRevisionId: revision.id,
      budgetId: december!.budgetId,
      attempt: 1,
      outcome: 'started',
      reservedMicros: 700n,
    });

    await markPossiblyBilled(db, stepId);

    const rows = new Map((await budgetRows(configId)).map((row) => [row.period, row]));
    expect(rows.get('2026-12')).toMatchObject({ reservedMicros: 0n, spentMicros: 700n });
    expect(rows.get('2027-01')).toMatchObject({ reservedMicros: 50n, spentMicros: 0n });
    expect(january).not.toBeNull();
  });
});
