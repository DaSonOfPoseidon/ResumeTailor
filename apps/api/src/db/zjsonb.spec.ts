import type pg from 'pg';
import { ZodError } from 'zod';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { createDb, type Db } from './client.js';
import { modelConfig, modelConfigRevision, modelProvider } from './schema/models.js';
import { jobStep, workflowRun } from './schema/workflow.js';

let testDb: TestDb;
let db: Db;
let pool: pg.Pool;
let validRev: typeof modelConfigRevision.$inferInsert;

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  // the superuser URL: the raw UPDATE below has to bypass the append-only trigger
  ({ db, pool } = createDb(testDb.urls.superuser));
  const [provider] = await db
    .insert(modelProvider)
    .values({ name: 'local-ollama', kind: 'ollama', locality: 'local' })
    .returning();
  const [config] = await db
    .insert(modelConfig)
    .values({ providerId: provider.id, label: 'test-model' })
    .returning();
  validRev = {
    modelConfigId: config.id,
    modelId: 'llama3',
    structuredOutputMode: 'prompted',
    supportsSystemPrompt: true,
    contextTokens: 8192,
    maxOutputTokens: 1024,
    timeoutMs: 60_000,
    maxConcurrency: 1,
    inputPriceMicrosPerMtok: 0n,
    outputPriceMicrosPerMtok: 0n,
    maxCostPerCallMicros: 0n,
    settings: {},
  };
}, 180_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.stop();
});

describe('zjsonb', () => {
  it('rejects an invalid value on write', async () => {
    await expect(
      db.insert(modelConfigRevision).values({ ...validRev, settings: { temperature: 9 } }),
    ).rejects.toThrow(ZodError);
  });

  it('rejects an invalid stored value on read', async () => {
    await db.insert(modelConfigRevision).values(validRev);
    // the row is append-only: only a superuser in replica mode can corrupt and remove it
    await pool.query(`BEGIN; SET LOCAL session_replication_role = replica;
      UPDATE model_config_revision SET settings = '{"temperature":"hot"}'; COMMIT`);
    await expect(db.select().from(modelConfigRevision)).rejects.toThrow(ZodError);
    await pool.query(`BEGIN; SET LOCAL session_replication_role = replica;
      DELETE FROM model_config_revision; COMMIT`);
  });

  it('round-trips a valid value', async () => {
    const [row] = await db
      .insert(modelConfigRevision)
      .values({ ...validRev, settings: { temperature: 0.2 } })
      .returning();
    expect(row.settings).toEqual({ temperature: 0.2 });
  });

  it('keeps a nullable column null and validates it when set', async () => {
    const [empty] = await db
      .insert(workflowRun)
      .values({ kind: 'test', status: 'queued' })
      .returning();
    expect(empty.awaiting).toBeNull();

    const awaiting = { kind: 'permanent_error', message: 'boom' } as const;
    const [set] = await db
      .insert(workflowRun)
      .values({ kind: 'test', status: 'awaiting_user', awaiting })
      .returning();
    expect(set.awaiting).toEqual(awaiting);

    await expect(
      db.insert(workflowRun).values({
        kind: 'test',
        status: 'awaiting_user',
        awaiting: { kind: 'nope' } as never,
      }),
    ).rejects.toThrow(ZodError);
  });

  it('round-trips a JSON scalar, which node-postgres returns as a plain string', async () => {
    const [run] = await db
      .insert(workflowRun)
      .values({ kind: 'test', status: 'queued' })
      .returning();
    const [step] = await db
      .insert(jobStep)
      .values({ workflowRunId: run.id, idx: 0, name: 's', status: 'done', output: 'out-a' })
      .returning();
    expect(step.output).toBe('out-a');
    const [read] = await db.select().from(jobStep);
    expect(read.output).toBe('out-a');
  });
});
