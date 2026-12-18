import { MockLanguageModelV4 } from 'ai/test';
import { eq } from 'drizzle-orm';
import { Pool } from 'pg';

import { createDb, type Db } from '../db/client.js';
import { aiCall, aiCallCache } from '../db/schema/llm.js';
import { seedModel, textReply } from '../../test/support/llm.js';
import { testEnv } from '../../test/support/app.js';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { cacheKey } from './cache.js';
import { runTask } from './run-task.js';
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

const taskName = () => `cache_test_${(n += 1)}`;
const withName = (
  name: string,
  versions: { promptVersion?: number; schemaVersion?: number } = {},
) =>
  defineTask<{ echo: string }, typeof connectionTestTask.schema>({
    ...connectionTestTask,
    name,
    ...versions,
  });

describe('cacheKey', () => {
  const parts = {
    task: 't',
    promptVersion: 1,
    schemaVersion: 1,
    input: { a: 1, b: { c: 2, d: 3 } },
    modelConfigRevisionId: 'rev',
    settings: { temperature: 0.2 },
  };

  it('is a sha256 hex that does not depend on key order', () => {
    const reordered = { ...parts, input: { b: { d: 3, c: 2 }, a: 1 } };
    expect(cacheKey(parts)).toMatch(/^[0-9a-f]{64}$/);
    expect(cacheKey(reordered)).toBe(cacheKey(parts));
  });

  it.each([
    ['task', { task: 'u' }],
    ['promptVersion', { promptVersion: 2 }],
    ['schemaVersion', { schemaVersion: 2 }],
    ['input', { input: { a: 2 } }],
    ['revision', { modelConfigRevisionId: 'other' }],
    ['settings', { settings: { temperature: 0.3 } }],
  ])('changes when the %s changes', (_name, change) => {
    expect(cacheKey({ ...parts, ...change })).not.toBe(cacheKey(parts));
  });
});

describe('the cache in runTask', () => {
  const setup = async (replies = [textReply('{"ok":true,"echo":"hi"}')]) => {
    const name = taskName();
    await seedModel(db, name);
    const model = new MockLanguageModelV4({ doGenerate: replies });
    return { name, model, deps: { db, env, createModel: () => model } };
  };

  it('same inputs hit the cache and log outcome=cached without calling the model', async () => {
    const { name, model, deps } = await setup();
    const task = withName(name);

    const first = await runTask(deps, task, { echo: 'hi' });
    const second = await runTask(deps, task, { echo: 'hi' });

    expect(first.cached).toBe(false);
    expect(second).toMatchObject({ cached: true, output: { ok: true, echo: 'hi' } });
    expect(model.doGenerateCalls).toHaveLength(1);
    const [cachedRow] = await db.select().from(aiCall).where(eq(aiCall.id, second.aiCallIds[0]!));
    expect(cachedRow).toMatchObject({ outcome: 'cached', costMicros: null });
  });

  it('a different input misses the cache', async () => {
    const { name, model, deps } = await setup([
      textReply('{"ok":true,"echo":"a"}'),
      textReply('{"ok":true,"echo":"b"}'),
    ]);
    const task = withName(name);

    await runTask(deps, task, { echo: 'a' });
    const second = await runTask(deps, task, { echo: 'b' });

    expect(second.cached).toBe(false);
    expect(model.doGenerateCalls).toHaveLength(2);
  });

  it('changing promptVersion or schemaVersion misses the cache', async () => {
    const { name, model, deps } = await setup([
      textReply('{"ok":true,"echo":"hi"}'),
      textReply('{"ok":true,"echo":"hi"}'),
      textReply('{"ok":true,"echo":"hi"}'),
    ]);

    await runTask(deps, withName(name), { echo: 'hi' });
    const promptBumped = await runTask(deps, withName(name, { promptVersion: 2 }), { echo: 'hi' });
    const schemaBumped = await runTask(deps, withName(name, { schemaVersion: 2 }), { echo: 'hi' });

    expect(promptBumped.cached).toBe(false);
    expect(schemaBumped.cached).toBe(false);
    expect(model.doGenerateCalls).toHaveLength(3);
  });

  it('bypassCache calls the model and overwrites the entry', async () => {
    const { name, model, deps } = await setup([
      textReply('{"ok":true,"echo":"old"}'),
      textReply('{"ok":true,"echo":"new"}'),
    ]);
    const task = withName(name);

    await runTask(deps, task, { echo: 'x' });
    const bypassed = await runTask(deps, task, { echo: 'x' }, { bypassCache: true });
    const afterwards = await runTask(deps, task, { echo: 'x' });

    expect(bypassed).toMatchObject({ cached: false, output: { echo: 'new' } });
    expect(afterwards).toMatchObject({ cached: true, output: { echo: 'new' } });
    expect(model.doGenerateCalls).toHaveLength(2);
    expect((await db.select().from(aiCallCache).where(eq(aiCallCache.taskName, name))).length).toBe(
      1,
    );
  });

  it('an entry that no longer fits the schema is a miss', async () => {
    const { name, model, deps } = await setup([
      textReply('{"ok":true,"echo":"hi"}'),
      textReply('{"ok":true,"echo":"hi"}'),
    ]);
    const task = withName(name);
    await runTask(deps, task, { echo: 'hi' });
    await db
      .update(aiCallCache)
      .set({ output: { unexpected: true } })
      .where(eq(aiCallCache.taskName, name));

    const again = await runTask(deps, task, { echo: 'hi' });

    expect(again.cached).toBe(false);
    expect(model.doGenerateCalls).toHaveLength(2);
  });
});
