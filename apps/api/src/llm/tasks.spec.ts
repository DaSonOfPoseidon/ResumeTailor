import { z } from 'zod';
import { Pool } from 'pg';
import { createDb, type Db } from '../db/client.js';
import { promptVersion } from '../db/schema/models.js';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { defineTask, syncPromptVersions } from './tasks.js';
import { connectionTestTask } from './tasks/connection-test.js';

let testDb: TestDb;
let db: Db;
let pool: Pool;

beforeAll(async () => {
  testDb = await startTestDb();
  await testDb.migrate();
  ({ db, pool } = createDb(testDb.urls.rt_app));
}, 240_000);

afterAll(async () => {
  await pool?.end();
  await testDb?.stop();
});

const schema = z.object({ answer: z.string() });
const taskWith = (name: string, version: number, system: string) =>
  defineTask<{ q: string }, typeof schema>({
    name,
    promptVersion: version,
    schemaVersion: 1,
    schema,
    system,
    buildPrompt: (input) => `${input.q}?`,
  });

describe('syncPromptVersions', () => {
  it('inserts the missing (task, version) row with the template and its sha', async () => {
    await syncPromptVersions(db, [connectionTestTask]);
    const rows = await db.select().from(promptVersion);
    const row = rows.find((r) => r.taskName === 'connection_test');
    expect(row).toMatchObject({ version: 1, schemaVersion: 1 });
    expect(row?.template).toContain(connectionTestTask.system);
    expect(row?.templateSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is idempotent for an unchanged prompt', async () => {
    await syncPromptVersions(db, [connectionTestTask]);
    await expect(syncPromptVersions(db, [connectionTestTask])).resolves.toBeUndefined();
  });

  it('throws when a prompt changes without a version bump', async () => {
    await syncPromptVersions(db, [taskWith('sync_demo', 1, 'be brief')]);
    await expect(syncPromptVersions(db, [taskWith('sync_demo', 1, 'be verbose')])).rejects.toThrow(
      'Prompt for sync_demo changed without bumping promptVersion',
    );
    const otherBuilder = defineTask<{ q: string }, typeof schema>({
      ...taskWith('sync_demo', 1, 'be brief'),
      buildPrompt: (input) => `${input.q}!`,
    });
    await expect(syncPromptVersions(db, [otherBuilder])).rejects.toThrow(
      /changed without bumping promptVersion/,
    );
  });

  it('throws when the schema version changes without a prompt version bump', async () => {
    await syncPromptVersions(db, [taskWith('schema_demo', 1, 'be brief')]);
    await expect(
      syncPromptVersions(db, [{ ...taskWith('schema_demo', 1, 'be brief'), schemaVersion: 2 }]),
    ).rejects.toThrow('Output schema for schema_demo changed without bumping promptVersion');
  });

  it('accepts a changed prompt under a new version', async () => {
    await syncPromptVersions(db, [taskWith('sync_demo', 2, 'be verbose')]);
    const rows = await db.select().from(promptVersion);
    expect(
      rows
        .filter((r) => r.taskName === 'sync_demo')
        .map((r) => r.version)
        .sort(),
    ).toEqual([1, 2]);
  });
});
