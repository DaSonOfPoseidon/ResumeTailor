import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { seedModel } from '../../test/support/llm.js';
import { startTestDb, type TestDb } from '../../test/support/pg.js';
import { createDb } from './client.js';

const MIGRATIONS = fileURLToPath(new URL('../../drizzle', import.meta.url));
// the last migration before requirements were sorted
const BEFORE = '0015_wild_hellfire_club';

let folder: string;

// Migrates the database as it was then: a copy of the migrations whose journal stops at BEFORE
async function migrateToBefore(testDb: TestDb): Promise<void> {
  folder = await mkdtemp(join(tmpdir(), 'rt-migrations-'));
  await cp(MIGRATIONS, folder, { recursive: true });
  const path = join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(path, 'utf8')) as { entries: { tag: string }[] };
  const last = journal.entries.findIndex((entry) => entry.tag === BEFORE);
  expect(last).toBeGreaterThan(-1);
  journal.entries = journal.entries.slice(0, last + 1);
  await writeFile(path, JSON.stringify(journal));
  const pool = new Pool({ connectionString: testDb.urls.rt_migrate, max: 1 });
  try {
    await migrate(drizzle({ client: pool }), { migrationsFolder: folder });
    // the app writes the rows of such a database as rt_app
    await pool.query('GRANT ALL ON ALL TABLES IN SCHEMA public TO rt_app');
  } finally {
    await pool.end();
    await rm(folder, { recursive: true, force: true });
  }
}

const taskModels = async (pool: Pool) =>
  (
    await pool.query<Record<string, unknown>>(
      'SELECT task_name, model_config_id, fallback_model_config_ids FROM task_model ORDER BY 1',
    )
  ).rows;
const versions = async (pool: Pool) =>
  (
    await pool.query<{ number: number; weights: object }>(
      'SELECT number, weights FROM scoring_version ORDER BY number',
    )
  ).rows;

async function check(run: (testDb: TestDb, pg: ReturnType<typeof createDb>) => Promise<void>) {
  const testDb = await startTestDb();
  const pg = createDb(testDb.urls.rt_app);
  try {
    await run(testDb, pg);
  } finally {
    await pg.pool.end();
    await testDb.stop();
  }
}

it('gives the sorting the model that reads postings, and scoring a version of its own', async () => {
  await check(async (testDb, pg) => {
    await migrateToBefore(testDb);
    const reader = await seedModel(pg.db, 'posting_analysis');
    const other = await seedModel(pg.db, 'fit_assessment');
    await pg.pool.query(
      `UPDATE task_model SET fallback_model_config_ids = ARRAY[$1]::uuid[]
       WHERE task_name = 'posting_analysis'`,
      [other.configId],
    );

    await testDb.migrate();

    expect(await taskModels(pg.pool)).toContainEqual({
      task_name: 'requirement_sorting',
      model_config_id: reader.configId,
      fallback_model_config_ids: [other.configId],
    });
    const [first, second] = await versions(pg.pool);
    expect(second).toEqual({
      number: 2,
      weights: { ...first!.weights, formula: 'resume_fit*completeness' },
    });
  });
}, 240_000);

it('sets no model where none is set to read postings', async () => {
  await check(async (testDb, pg) => {
    await testDb.migrate();

    expect(await taskModels(pg.pool)).toEqual([]);
    expect(await versions(pg.pool)).toHaveLength(2);
  });
}, 240_000);
